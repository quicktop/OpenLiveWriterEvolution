//! Bounded on-disk cache of article images (α37 #3). 文章圖片的磁碟快取。
//!
//! * Lives under `<data directory>/image-cache/v1/<scope>/<source>/` where the data
//!   directory is the configured (portable-aware) `crate::Directory`. `<scope>` is a hash of
//!   the account id, or `web` when no account matched; `<source>` is `web` (HTTPS download)
//!   or `original` (read over the account's FTP/FTPS/SFTP route). File names are SHA-256
//!   hashes of the URL, which is stored beside the bytes and must match on every read.
//! * Bytes are stored only after the image signature check of `advanced::image_uri`, at
//!   most [`ENTRY_MAX`] each. Total size and entry count are bounded; the least recently
//!   used entries are evicted first. Writes are atomic (temp file + rename).
//! * The network is used only by [`Mode::Prefer`] / [`Mode::Refresh`] with `consent: true`
//!   for `web` entries, through `advanced::article_bytes` + `seo::thumbnail_client`
//!   (HTTPS only, public pinned address, no credentials or cookies, every redirect
//!   re-checked). [`Mode::Offline`] never connects.
//! * Originals are never downloaded here: `article_original` (explicit confirmation, URL
//!   under the saved public prefix, TLS / pinned host key) stores them after a read.
//!
//! * α41 #3: metadata records format, pixel dimensions and the owning account; entries can
//!   be listed page by page (`article_image_cache_list`), read one at a time for thumbnails
//!   (`article_image_cache_entry`) and removed individually (`article_image_cache_remove`).
//!   Dimensions come from the file header only: nothing is decoded here.
//!
//! Errors: `consent`, `url`, `account`, `source`, `miss`, `media`, `size`, `disk`, `busy`
//! and the network codes of `article_bytes`.
use super::{advanced, seo};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    sync::Mutex,
    time::{Duration, SystemTime, UNIX_EPOCH},
};

type Result<T> = std::result::Result<T, &'static str>;

/// Largest cached picture (same as the article preview download limit).
pub const ENTRY_MAX: u64 = 12 * 1024 * 1024;
pub const DEFAULT_LIMIT: u64 = 256 * 1024 * 1024;
const MIN_LIMIT: u64 = 16 * 1024 * 1024;
const MAX_LIMIT: u64 = 4 * 1024 * 1024 * 1024;
pub const MAX_ENTRIES: usize = 4000;
/// Entries older than this are "stale": reused offline, refreshed when allowed.
pub const DEFAULT_AGE: u64 = 7 * 24 * 3600;
const MAX_AGE: u64 = 365 * 24 * 3600;
const META_MAX: u64 = 8 * 1024;
const PART_AGE: Duration = Duration::from_secs(3600);
const VERSION: &str = "v1";
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Source {
    #[default]
    Web,
    Original,
}
impl Source {
    fn dir(self) -> &'static str {
        match self {
            Source::Web => "web",
            Source::Original => "original",
        }
    }
}

/// `offline`: cache only. `prefer`: a fresh entry, else download (consent) and fall back to
/// a stale entry. `refresh`: download (consent) and fall back to any entry.
#[derive(Clone, Copy, Debug, Default, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Mode {
    #[default]
    Offline,
    Prefer,
    Refresh,
}

pub struct Key<'a> {
    pub account: Option<&'a str>,
    pub source: Source,
    pub url: &'a str,
}

pub struct Hit {
    pub uri: String,
    pub fetched: u64,
    pub stale: bool,
    pub info: Info,
}

/// Header facts of a stored picture. `width`/`height` are 0 when the header has none.
#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Info {
    pub format: String,
    pub width: u32,
    pub height: u32,
    pub bytes: u64,
}

#[derive(Serialize, Deserialize)]
struct Meta {
    url: String,
    fetched: u64,
    bytes: u64,
    #[serde(default)]
    format: String,
    #[serde(default)]
    width: u32,
    #[serde(default)]
    height: u32,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    account: Option<String>,
}

fn be32(b: &[u8], at: usize) -> Option<u32> {
    Some(u32::from_be_bytes(b.get(at..at + 4)?.try_into().ok()?))
}
fn be16(b: &[u8], at: usize) -> Option<u32> {
    Some(u16::from_be_bytes(b.get(at..at + 2)?.try_into().ok()?) as u32)
}
fn le16(b: &[u8], at: usize) -> Option<u32> {
    Some(u16::from_le_bytes(b.get(at..at + 2)?.try_into().ok()?) as u32)
}
fn le24(b: &[u8], at: usize) -> Option<u32> {
    let x = b.get(at..at + 3)?;
    Some(x[0] as u32 | (x[1] as u32) << 8 | (x[2] as u32) << 16)
}
fn jpeg_size(b: &[u8]) -> Option<(u32, u32)> {
    let mut i = 2;
    // Bounded marker walk: segments only, never entropy-coded data.
    for _ in 0..512 {
        while *b.get(i)? != 0xff {
            i += 1;
        }
        while *b.get(i)? == 0xff {
            i += 1;
        }
        let marker = *b.get(i)?;
        i += 1;
        if matches!(marker, 0xd8 | 0x01 | 0xd0..=0xd7) {
            continue;
        }
        if marker == 0xd9 || marker == 0xda {
            return None;
        }
        let len = be16(b, i)? as usize;
        if matches!(marker, 0xc0..=0xcf) && !matches!(marker, 0xc4 | 0xc8 | 0xcc) {
            return Some((be16(b, i + 5)?, be16(b, i + 3)?));
        }
        i += len.max(2);
    }
    None
}
fn avif_size(b: &[u8]) -> Option<(u32, u32)> {
    let head = &b[..b.len().min(64 * 1024)];
    let at = head.windows(4).position(|w| w == b"ispe")?;
    Some((be32(head, at + 8)?, be32(head, at + 12)?))
}
fn webp_size(b: &[u8]) -> Option<(u32, u32)> {
    match b.get(12..16)? {
        b"VP8 " if b.get(23..26)? == &[0x9d_u8, 0x01, 0x2a][..] => Some((le16(b, 26)? & 0x3fff, le16(b, 28)? & 0x3fff)),
        b"VP8L" if *b.get(20)? == 0x2f => {
            let v = u32::from_le_bytes(b.get(21..25)?.try_into().ok()?);
            Some(((v & 0x3fff) + 1, ((v >> 14) & 0x3fff) + 1))
        }
        b"VP8X" => Some((le24(b, 24)? + 1, le24(b, 27)? + 1)),
        _ => None,
    }
}
/// Format and pixel size read from the picture header (PNG, JPEG, GIF, WebP, AVIF).
pub fn probe(b: &[u8]) -> Option<Info> {
    let (format, size) = match b {
        [0x89, b'P', b'N', b'G', ..] => ("png", (b.get(12..16) == Some(&b"IHDR"[..])).then(|| Some((be32(b, 16)?, be32(b, 20)?))).flatten()),
        [0xff, 0xd8, 0xff, ..] => ("jpeg", jpeg_size(b)),
        x if x.starts_with(b"GIF8") => ("gif", le16(b, 6).zip(le16(b, 8))),
        x if x.starts_with(b"RIFF") && x.get(8..12) == Some(&b"WEBP"[..]) => ("webp", webp_size(b)),
        x if x.get(4..12) == Some(&b"ftypavif"[..]) => ("avif", avif_size(b)),
        _ => return None,
    };
    let (width, height) = size.filter(|(w, h)| *w <= 1 << 20 && *h <= 1 << 20).unwrap_or((0, 0));
    Some(Info { format: format.into(), width, height, bytes: b.len() as u64 })
}

pub fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}
/// Maximum age in seconds from the user's preference in hours (0 = always stale).
pub fn age(hours: Option<u64>) -> u64 {
    hours
        .map(|h| h.saturating_mul(3600).min(MAX_AGE))
        .unwrap_or(DEFAULT_AGE)
}
/// Size bound in bytes from the user's preference in MiB, clamped to 16 MiB..=4 GiB.
pub fn limit(mb: Option<u64>) -> u64 {
    mb.map(|m| m.saturating_mul(1024 * 1024).clamp(MIN_LIMIT, MAX_LIMIT))
        .unwrap_or(DEFAULT_LIMIT)
}
pub fn cache_dir(root: &Path) -> PathBuf {
    root.join("image-cache")
}

fn valid_account(id: &str) -> bool {
    !id.is_empty() && id.len() <= 120 && !id.chars().any(char::is_control)
}
fn check_url(raw: &str) -> Result<()> {
    if raw.len() > 4096 || raw.chars().any(char::is_control) {
        return Err("url");
    }
    let url = Url::parse(raw).map_err(|_| "url")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("url");
    }
    Ok(())
}
fn hex(data: &[u8]) -> String {
    Sha256::digest(data)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}
fn scope_dir(dir: &Path, account: Option<&str>) -> Result<PathBuf> {
    let name = match account {
        Some(id) if valid_account(id) => hex(format!("account\0{id}").as_bytes())[..32].to_string(),
        Some(_) => return Err("account"),
        None => "web".into(),
    };
    Ok(dir.join(VERSION).join(name))
}
fn paths(dir: &Path, key: &Key) -> Result<(PathBuf, PathBuf)> {
    check_url(key.url)?;
    let folder = scope_dir(dir, key.account)?.join(key.source.dir());
    let name = hex(key.url.as_bytes());
    Ok((
        folder.join(format!("{name}.img")),
        folder.join(format!("{name}.json")),
    ))
}
fn read_limited(path: &Path, max: u64) -> Option<Vec<u8>> {
    if !fs::symlink_metadata(path).ok()?.is_file() {
        return None;
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .ok()?
        .take(max + 1)
        .read_to_end(&mut bytes)
        .ok()?;
    (bytes.len() as u64 <= max).then_some(bytes)
}
fn decode(uri: &str) -> Result<Vec<u8>> {
    let rest = uri.strip_prefix("data:image/").ok_or("media")?;
    let (_, data) = rest.split_once(";base64,").ok_or("media")?;
    if data.len() as u64 > (ENTRY_MAX + 2) / 3 * 4 {
        return Err("size");
    }
    let bytes = STANDARD.decode(data).map_err(|_| "media")?;
    if bytes.len() as u64 > ENTRY_MAX {
        return Err("size");
    }
    advanced::image_uri(&bytes).ok_or("media")?;
    Ok(bytes)
}
fn write_atomic(folder: &Path, path: &Path, data: &[u8]) -> Result<()> {
    let mut part = tempfile::Builder::new()
        .prefix(".part-")
        .tempfile_in(folder)
        .map_err(|_| "disk")?;
    part.write_all(data).map_err(|_| "disk")?;
    part.persist(path).map_err(|_| "disk")?;
    Ok(())
}

/// A cached entry, or `None` when missing, damaged or stored for another URL.
pub fn get(dir: &Path, key: &Key, max_age: u64, now: u64) -> Result<Option<Hit>> {
    let (img, meta) = paths(dir, key)?;
    let Some(m) = read_limited(&meta, META_MAX).and_then(|b| serde_json::from_slice::<Meta>(&b).ok())
    else {
        return Ok(None);
    };
    if m.url != key.url {
        return Ok(None);
    }
    let Some(bytes) = read_limited(&img, ENTRY_MAX) else {
        return Ok(None);
    };
    if bytes.len() as u64 != m.bytes {
        return Ok(None);
    }
    let Some(uri) = advanced::image_uri(&bytes) else {
        return Ok(None);
    };
    let info = probe(&bytes).unwrap_or_default();
    // Least recently used eviction: a read marks the entry as used.
    if let Ok(f) = fs::OpenOptions::new().write(true).open(&img) {
        let _ = f.set_modified(SystemTime::now());
    }
    let stale = now.saturating_sub(m.fetched) > max_age || m.fetched > now.saturating_add(300);
    Ok(Some(Hit {
        uri,
        fetched: m.fetched,
        stale,
        info,
    }))
}

/// Store a picture data URL, then evict down to `limit` bytes and [`MAX_ENTRIES`].
pub fn put(dir: &Path, key: &Key, uri: &str, now: u64, limit: u64) -> Result<()> {
    let bytes = decode(uri)?;
    let (img, meta) = paths(dir, key)?;
    let folder = img.parent().ok_or("disk")?.to_path_buf();
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    fs::create_dir_all(&folder).map_err(|_| "disk")?;
    let info = probe(&bytes).unwrap_or_default();
    let m = serde_json::to_vec(&Meta {
        url: key.url.into(),
        fetched: now,
        bytes: bytes.len() as u64,
        format: info.format,
        width: info.width,
        height: info.height,
        account: key.account.map(str::to_owned),
    })
    .map_err(|_| "disk")?;
    write_atomic(&folder, &img, &bytes)?;
    write_atomic(&folder, &meta, &m)?;
    prune_locked(dir, limit, Some(img.as_path()));
    Ok(())
}

struct Entry {
    img: PathBuf,
    meta: PathBuf,
    size: u64,
    used: SystemTime,
}

fn dirs(path: &Path) -> Vec<PathBuf> {
    fs::read_dir(path)
        .map(|it| {
            it.flatten()
                .filter(|e| e.file_type().is_ok_and(|t| t.is_dir()))
                .map(|e| e.path())
                .collect()
        })
        .unwrap_or_default()
}

/// Entries below one scope folder, or every scope when `scope` is `None`. Leftover temp
/// files older than an hour and metadata without picture are removed on the way.
fn entries(dir: &Path, scope: Option<&Path>) -> Vec<Entry> {
    let scopes = match scope {
        Some(s) => vec![s.to_path_buf()],
        None => dirs(&dir.join(VERSION)),
    };
    let mut out = Vec::new();
    for scope in scopes {
        for source in [Source::Web, Source::Original] {
            let folder = scope.join(source.dir());
            let Ok(list) = fs::read_dir(&folder) else {
                continue;
            };
            for e in list.flatten() {
                let path = e.path();
                let Ok(info) = fs::symlink_metadata(&path) else {
                    continue;
                };
                if !info.is_file() {
                    continue;
                }
                let name = e.file_name().to_string_lossy().into_owned();
                let used = info.modified().unwrap_or(UNIX_EPOCH);
                if name.starts_with(".part-") {
                    if used.elapsed().is_ok_and(|d| d > PART_AGE) {
                        let _ = fs::remove_file(&path);
                    }
                } else if let Some(stem) = name.strip_suffix(".img") {
                    let meta = folder.join(format!("{stem}.json"));
                    let extra = fs::metadata(&meta).map(|m| m.len()).unwrap_or(0);
                    out.push(Entry {
                        img: path,
                        meta,
                        size: info.len() + extra,
                        used,
                    });
                } else if let Some(stem) = name.strip_suffix(".json") {
                    if !folder.join(format!("{stem}.img")).exists() {
                        let _ = fs::remove_file(&path);
                    }
                }
            }
        }
    }
    out
}

fn remove(e: &Entry) {
    let _ = fs::remove_file(&e.meta);
    let _ = fs::remove_file(&e.img);
}

fn prune_locked(dir: &Path, limit: u64, keep: Option<&Path>) -> usize {
    let mut list = entries(dir, None);
    list.sort_by_key(|e| e.used);
    let mut total: u64 = list.iter().map(|e| e.size).sum();
    let mut count = list.len();
    let mut removed = 0;
    for e in &list {
        if total <= limit && count <= MAX_ENTRIES {
            break;
        }
        if Some(e.img.as_path()) == keep {
            continue;
        }
        remove(e);
        total = total.saturating_sub(e.size);
        count -= 1;
        removed += 1;
    }
    removed
}

/// Evict least recently used entries down to `limit` bytes; returns how many were removed.
pub fn prune(dir: &Path, limit: u64) -> usize {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    prune_locked(dir, limit, None)
}

pub enum Scope<'a> {
    All,
    Web,
    Account(&'a str),
}
fn scope_path(dir: &Path, scope: &Scope) -> Result<Option<PathBuf>> {
    Ok(match scope {
        Scope::All => None,
        Scope::Web => Some(scope_dir(dir, None)?),
        Scope::Account(id) => Some(scope_dir(dir, Some(id))?),
    })
}

/// `(entries, bytes)` of one scope or of the whole cache.
pub fn stats(dir: &Path, scope: &Scope) -> Result<(usize, u64)> {
    let path = scope_path(dir, scope)?;
    let list = entries(dir, path.as_deref());
    Ok((list.len(), list.iter().map(|e| e.size).sum()))
}

/// Remove one scope (or everything); returns the number of entries removed.
pub fn clear(dir: &Path, scope: &Scope) -> Result<usize> {
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let path = scope_path(dir, scope)?;
    let count = entries(dir, path.as_deref()).len();
    let target = path.unwrap_or_else(|| dir.join(VERSION));
    if fs::symlink_metadata(&target).is_ok_and(|m| m.is_dir()) {
        fs::remove_dir_all(&target).map_err(|_| "disk")?;
    }
    Ok(count)
}

fn hit_json(h: Hit, error: Option<&str>) -> Value {
    json!({"src":h.uri,"fetched":h.fetched,"stale":h.stale,"cached":true,"stored":true,"error":error,
        "format":h.info.format,"width":h.info.width,"height":h.info.height,"bytes":h.info.bytes})
}
pub(in crate::network) fn uri_info(uri: &str) -> Info {
    decode(uri).ok().and_then(|b| probe(&b)).unwrap_or_default()
}

/// Resolve one picture from the cache, downloading with `download` only when `mode` and
/// `consent` allow it and only for `web` entries. Returns
/// `{src, fetched, stale, cached, stored, error}`; `error` is set when a download failed and
/// an older entry was returned instead.
#[allow(clippy::too_many_arguments)]
pub fn fetch(
    dir: &Path,
    key: &Key,
    mode: Mode,
    consent: bool,
    max_age: u64,
    limit: u64,
    now: u64,
    download: impl FnOnce(Url) -> Result<String>,
) -> Result<Value> {
    let hit = get(dir, key, max_age, now)?;
    let hit = match (mode, hit) {
        (Mode::Offline, Some(h)) => return Ok(hit_json(h, None)),
        (Mode::Offline, None) => return Err("miss"),
        (Mode::Prefer, Some(h)) if !h.stale => return Ok(hit_json(h, None)),
        (_, h) => h,
    };
    // Originals only ever come from `article_original`; never from a web request.
    if key.source != Source::Web || !consent {
        return match hit {
            Some(h) => Ok(hit_json(h, None)),
            None => Err(if key.source == Source::Web { "consent" } else { "source" }),
        };
    }
    match download(Url::parse(key.url).map_err(|_| "url")?) {
        Ok(uri) => {
            let stored = put(dir, key, &uri, now, limit).is_ok();
            let i = uri_info(&uri);
            Ok(json!({"src":uri,"fetched":now,"stale":false,"cached":false,"stored":stored,"error":null,
                "format":i.format,"width":i.width,"height":i.height,"bytes":i.bytes}))
        }
        Err(e) => match hit {
            Some(h) => Ok(hit_json(h, Some(e))),
            None => Err(e),
        },
    }
}

// ---- Browsing and individual removal (α41 #3) ------------------------------------------

/// Stable entry id `<scope>/<source>/<hash>`; `<scope>` is `web` or 32 hex digits.
fn entry_id(dir: &Path, img: &Path) -> Option<String> {
    let rel = img.strip_prefix(dir.join(VERSION)).ok()?;
    let parts: Vec<_> = rel.iter().map(|p| p.to_str()).collect::<Option<_>>()?;
    match parts.as_slice() {
        [scope, source, file] => Some(format!("{scope}/{source}/{}", file.strip_suffix(".img")?)),
        _ => None,
    }
}
fn is_hex(s: &str, n: usize) -> bool {
    s.len() == n && s.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}
/// Image and metadata paths of an id, refusing anything that is not exactly an entry id.
fn id_paths(dir: &Path, id: &str) -> Result<(PathBuf, PathBuf)> {
    let mut it = id.split('/');
    let (Some(scope), Some(source), Some(hash), None) = (it.next(), it.next(), it.next(), it.next()) else {
        return Err("id");
    };
    if !(scope == "web" || is_hex(scope, 32)) || !matches!(source, "web" | "original") || !is_hex(hash, 64) {
        return Err("id");
    }
    let folder = dir.join(VERSION).join(scope).join(source);
    Ok((folder.join(format!("{hash}.img")), folder.join(format!("{hash}.json"))))
}
fn read_meta(path: &Path) -> Option<Meta> {
    read_limited(path, META_MAX).and_then(|b| serde_json::from_slice(&b).ok())
}

/// Filters of [`list`]. `account` limits to one account scope, `web` to the shared scope.
#[derive(Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Query {
    #[serde(default)]
    pub account_id: Option<String>,
    #[serde(default)]
    pub web_only: bool,
    #[serde(default)]
    pub source: Option<Source>,
    #[serde(default)]
    pub offset: usize,
    #[serde(default)]
    pub limit: Option<usize>,
    #[serde(default)]
    pub max_age_hours: Option<u64>,
}
pub const PAGE_MAX: usize = 200;

/// One page of entries, most recently used first: `{total, bytes, items:[{id,url,source,
/// scope,account,format,width,height,bytes,fetched,used,stale}]}`. No picture data.
pub fn list(dir: &Path, q: &Query, now: u64) -> Result<Value> {
    let scope = match (q.account_id.as_deref(), q.web_only) {
        (Some(id), _) => Some(scope_dir(dir, Some(id))?),
        (None, true) => Some(scope_dir(dir, None)?),
        _ => None,
    };
    let mut all = entries(dir, scope.as_deref());
    if let Some(source) = q.source {
        all.retain(|e| e.img.parent().and_then(|p| p.file_name()).and_then(|n| n.to_str()) == Some(source.dir()));
    }
    all.sort_by(|a, b| b.used.cmp(&a.used));
    let total = all.len();
    let bytes: u64 = all.iter().map(|e| e.size).sum();
    let max_age = age(q.max_age_hours);
    let items: Vec<Value> = all
        .iter()
        .skip(q.offset)
        .take(q.limit.unwrap_or(60).clamp(1, PAGE_MAX))
        .filter_map(|e| {
            let id = entry_id(dir, &e.img)?;
            let m = read_meta(&e.meta)?;
            let mut parts = id.split('/');
            let (scope, source) = (parts.next()?, parts.next()?);
            let used = e.used.duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0);
            let stale = now.saturating_sub(m.fetched) > max_age || m.fetched > now.saturating_add(300);
            let scope = if scope == "web" { "web" } else { "account" };
            Some(json!({"id":id,"url":m.url,"source":source,"scope":scope,
                "account":m.account,"format":m.format,"width":m.width,"height":m.height,"bytes":m.bytes,
                "fetched":m.fetched,"used":used,"stale":stale}))
        })
        .collect();
    Ok(json!({"total":total,"bytes":bytes,"offset":q.offset,"items":items}))
}

/// The picture of one entry as a data URL, checked like [`get`] (does not mark it used).
pub fn read_entry(dir: &Path, id: &str) -> Result<Value> {
    let (img, meta) = id_paths(dir, id)?;
    let m = read_meta(&meta).ok_or("miss")?;
    if check_url(&m.url).is_err() || img.file_stem().and_then(|s| s.to_str()) != Some(hex(m.url.as_bytes()).as_str()) {
        return Err("miss");
    }
    let bytes = read_limited(&img, ENTRY_MAX).ok_or("miss")?;
    if bytes.len() as u64 != m.bytes {
        return Err("miss");
    }
    let uri = advanced::image_uri(&bytes).ok_or("miss")?;
    let i = probe(&bytes).unwrap_or_default();
    Ok(json!({"id":id,"src":uri,"url":m.url,"format":i.format,"width":i.width,"height":i.height,"bytes":i.bytes}))
}

/// Remove individual entries by id (at most [`PAGE_MAX`] per call); returns how many existed.
pub fn remove_ids(dir: &Path, ids: &[String]) -> Result<usize> {
    if ids.len() > PAGE_MAX {
        return Err("size");
    }
    let targets = ids.iter().map(|id| id_paths(dir, id)).collect::<Result<Vec<_>>>()?;
    let _guard = LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut n = 0;
    for (img, meta) in targets {
        if fs::symlink_metadata(&img).is_ok_and(|m| m.is_file()) {
            n += 1;
        }
        let _ = fs::remove_file(&meta);
        let _ = fs::remove_file(&img);
    }
    Ok(n)
}

/// Offline lookup of an original kept by `article_original(s)`, without touching the network.
pub(in crate::network) fn cached_original(root: &Path, account: &str, url: &str) -> Option<Hit> {
    let key = Key { account: Some(account), source: Source::Original, url };
    get(&cache_dir(root), &key, MAX_AGE, now()).ok().flatten()
}

/// Called by `article_original` after a confirmed FTP/FTPS/SFTP read of a matched URL.
pub(in crate::network) fn remember_original(
    root: &Path,
    account: &str,
    url: &str,
    uri: &str,
    limit_mb: Option<u64>,
) -> Result<()> {
    let key = Key {
        account: Some(account),
        source: Source::Original,
        url,
    };
    put(&cache_dir(root), &key, uri, now(), limit(limit_mb))
}

// ---- Tauri commands (parent registers them in main.rs) ---------------------------------

fn root(app: &tauri::AppHandle) -> PathBuf {
    use tauri::Manager;
    app.state::<crate::Directory>().0.clone()
}
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f)
        .await
        .map_err(|_| "busy")?
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Ask {
    url: String,
    #[serde(default)]
    account_id: Option<String>,
    #[serde(default)]
    source: Source,
    #[serde(default)]
    mode: Mode,
    #[serde(default)]
    consent: bool,
    #[serde(default)]
    max_age_hours: Option<u64>,
    #[serde(default)]
    limit_mb: Option<u64>,
}

/// `invoke('article_image_cached',{ask:{url,accountId,source,mode,consent,maxAgeHours,limitMb}})`
/// → `{src,fetched,stale,cached,stored,error}`. `mode` defaults to `offline` (no network).
#[tauri::command]
pub async fn article_image_cached(app: tauri::AppHandle, ask: Ask) -> Result<Value> {
    let root = root(&app);
    blocking(move || {
        if let Some(id) = ask.account_id.as_deref() {
            crate::accounts::settings_for(&root, id).map_err(|_| "account")?;
        }
        let key = Key {
            account: ask.account_id.as_deref(),
            source: ask.source,
            url: &ask.url,
        };
        fetch(
            &cache_dir(&root),
            &key,
            ask.mode,
            ask.consent,
            age(ask.max_age_hours),
            limit(ask.limit_mb),
            now(),
            |u| advanced::article_bytes(u, seo::thumbnail_client),
        )
    })
    .await
}

/// `invoke('article_image_cache_info',{accountId})` → `{entries,bytes,scopeEntries,scopeBytes,
/// defaultLimit,maxEntries,entryMax}`; the scope is the account, or `web` without one.
#[tauri::command]
pub async fn article_image_cache_info(app: tauri::AppHandle, account_id: Option<String>) -> Result<Value> {
    let root = root(&app);
    blocking(move || {
        let dir = cache_dir(&root);
        let (entries, bytes) = stats(&dir, &Scope::All)?;
        let scope = match account_id.as_deref() {
            Some(id) => Scope::Account(id),
            None => Scope::Web,
        };
        let (scope_entries, scope_bytes) = stats(&dir, &scope)?;
        Ok(json!({"entries":entries,"bytes":bytes,"scopeEntries":scope_entries,"scopeBytes":scope_bytes,
            "defaultLimit":DEFAULT_LIMIT,"maxEntries":MAX_ENTRIES,"entryMax":ENTRY_MAX}))
    })
    .await
}

/// `invoke('article_image_cache_clear',{accountId,all})` → number of entries removed.
/// `all: true` clears every scope; otherwise the account (or the `web` scope without one).
#[tauri::command]
pub async fn article_image_cache_clear(
    app: tauri::AppHandle,
    account_id: Option<String>,
    all: Option<bool>,
) -> Result<usize> {
    let root = root(&app);
    blocking(move || {
        let scope = match (all, account_id.as_deref()) {
            (Some(true), _) => Scope::All,
            (_, Some(id)) => Scope::Account(id),
            _ => Scope::Web,
        };
        clear(&cache_dir(&root), &scope)
    })
    .await
}

/// `invoke('article_image_cache_prune',{limitMb})` → number of entries evicted.
#[tauri::command]
pub async fn article_image_cache_prune(app: tauri::AppHandle, limit_mb: Option<u64>) -> Result<usize> {
    let root = root(&app);
    blocking(move || Ok(prune(&cache_dir(&root), limit(limit_mb)))).await
}

/// `invoke('article_image_cache_list',{query:{accountId,webOnly,source,offset,limit,maxAgeHours}})`
/// → see [`list`].
#[tauri::command]
pub async fn article_image_cache_list(app: tauri::AppHandle, query: Query) -> Result<Value> {
    let root = root(&app);
    blocking(move || list(&cache_dir(&root), &query, now())).await
}

/// `invoke('article_image_cache_entry',{id})` → `{id,src,url,format,width,height,bytes}`.
#[tauri::command]
pub async fn article_image_cache_entry(app: tauri::AppHandle, id: String) -> Result<Value> {
    let root = root(&app);
    blocking(move || read_entry(&cache_dir(&root), &id)).await
}

/// `invoke('article_image_cache_remove',{ids})` → number of entries removed.
#[tauri::command]
pub async fn article_image_cache_remove(app: tauri::AppHandle, ids: Vec<String>) -> Result<usize> {
    let root = root(&app);
    blocking(move || remove_ids(&cache_dir(&root), &ids)).await
}

#[cfg(test)]
#[path = "image_cache_tests.rs"]
mod tests;
