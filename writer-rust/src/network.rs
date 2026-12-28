//! WordPress publishing (`publish`), the read-only connection test (`probe`) and
//! the shared REST helpers used by the `sync`, `transfer`, `seo` and `advanced`
//! sub-modules.
//!
//! Publishing is a single, never automatically repeated post write: images are
//! uploaded first (cached per site/route/content, so a retry never uploads the
//! same bytes twice), then `<id>.remote` is marked `pending`, then one POST is
//! sent. A lost response leaves the draft `pending` until the user checks the
//! site; nothing is resent.
//!
//! WordPress 發布：先上傳圖片（依網站／傳輸方式／內容快取），再標記 pending，
//! 最後只送出一次文章寫入；回應遺失時保持 pending，不自動重送。
use crate::store;
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{
    blocking::{Client, RequestBuilder, Response},
    redirect::Policy,
    Method, Url,
};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{
    collections::HashMap,
    fs::File,
    io::{self, Read},
    net::{SocketAddr, TcpStream, ToSocketAddrs},
    path::Path,
    time::Duration,
};
use suppaftp::{native_tls::TlsConnector, NativeTlsConnector, NativeTlsFtpStream};

pub mod staging;
pub mod key;
pub mod manager;
pub mod site;
pub mod theme;
pub mod advanced;
mod proof;
pub mod receipt;
pub mod seo;
pub mod sync;
pub mod center;
pub mod estimate;
pub mod image_cache;
pub mod transfer;

type Result<T> = std::result::Result<T, &'static str>;
/// Tauri event name for [`publish_with`] progress (`{id, stage, done, total}`).
pub const PROGRESS: &str = "publish-progress";

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub struct Settings {
    pub(crate) site: String,
    pub(crate) user: String,
    pub(crate) password: String,
    /// `wp` (WordPress media), `ftp`, `ftps` or `sftp`.
    pub(crate) route: String,
    pub(crate) host: String,
    pub(crate) port: u16,
    pub(crate) login: String,
    pub(crate) secret: String,
    pub(crate) folder: String,
    pub(crate) public: String,
    /// Pinned SFTP host key (`SHA256:...`); required for `sftp`.
    pub(crate) fingerprint: Option<String>,
    /// Re-download each uploaded file from its public URL and compare bytes.
    pub(crate) verify: bool,
}
#[derive(Default, Serialize, Deserialize)]
pub(crate) struct State {
    pub(crate) site: String,
    pub(crate) post: u64,
    pub(crate) version: String,
    pub(crate) pending: bool,
    pub(crate) images: HashMap<String, String>,
    #[serde(default)]
    pub(crate) kind: String,
    #[serde(default)]
    pub(crate) base: String,
    #[serde(default)]
    pub(crate) submitted: String,
    #[serde(default)]
    pub(crate) submitted_fields: Vec<String>,
    /// Evidence for the pending send; absent in records of older versions.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    proof: Option<proof::Proof>,
    #[serde(default)]
    media_ids: HashMap<String, u64>,
    #[serde(default)]
    link: Option<String>,
}
#[derive(Deserialize)]
pub struct Job {
    id: String,
    revision: u64,
    live: bool,
    #[serde(default, rename = "preserveDate")]
    preserve_date: bool,
    /// Status shown in the confirmation; a different outcome stops before any write.
    #[serde(default, rename = "expectedStatus")]
    expected_status: Option<String>,
    #[serde(default)]
    kind: Option<String>,
    #[serde(default, rename = "featuredImage")]
    featured_image: Option<usize>,
    #[serde(default, rename = "featuredSource")]
    featured_source: Option<String>,
    /// Raw connection settings as sent by the UI (keys per [`Settings`]).
    /// Blank secrets may be filled from a saved account via `accountId`.
    settings: Value,
    #[serde(default, rename = "accountId")]
    account_id: Option<String>,
    /// Draft HTML split by `parts.js`: odd indexes are image sources, either a
    /// `data:image/...;base64,` URL or a local `attachments/<sha256>.<ext>` path.
    parts: Vec<String>,
    /// Advanced post fields; absent/`null` keeps the original contract
    /// (title, content and status only).
    #[serde(default)]
    options: Option<advanced::Options>,
    /// SEO panel value, handed to [`seo::apply`]; `{}`/absent is a no-op.
    #[serde(default)]
    seo: Value,
}

pub(crate) fn digest(bytes: &[u8]) -> String {
    format!("{:x}", Sha256::digest(bytes))
}
pub(crate) fn endpoint(raw: &str) -> Result<Url> {
    let mut url = Url::parse(raw.trim()).map_err(|_| "url")?;
    if !(url.scheme() == "https"
        || (cfg!(test) && url.scheme() == "http" && url.host_str() == Some("127.0.0.1")))
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("url");
    }
    if !url.path().ends_with('/') {
        url.path_segments_mut().map_err(|_| "url")?.push("");
    }
    Ok(url)
}
pub(crate) fn version(item: &Value) -> Result<String> {
    if !item["content"]["raw"].is_string()
        || !item["title"]["raw"].is_string()
        || !item["modified_gmt"].is_string()
    {
        return Err("response");
    }
    Ok(digest(
        json!([
            item["modified_gmt"],
            item["title"]["raw"],
            item["content"]["raw"],
            item["status"]
        ])
        .to_string()
        .as_bytes(),
    ))
}
/// Meaning of an HTTP 403. WordPress explains a refusal in JSON with a `code`;
/// anything else comes from the host, a firewall or a CDN, where another
/// password would not help.
pub(crate) fn denied(r: Response, by_wordpress: &'static str) -> &'static str {
    let body: Value = serde_json::from_reader(r.take(64 * 1024)).unwrap_or(Value::Null);
    if body["code"].is_string() { by_wordpress } else { "blocked" }
}
pub(crate) fn response(r: Response) -> Result<Value> {
    match r.status().as_u16() {
        200..=299 => serde_json::from_reader(r.take(32 * 1024 * 1024)).map_err(|_| "response"),
        401 => Err("auth"),
        403 => Err(denied(r, "auth")),
        _ => Err("http"),
    }
}
pub(crate) fn write_state(path: &Path, state: &State) -> Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(path.parent().unwrap()).map_err(|_| "disk")?;
    let mut record = serde_json::to_value(state).map_err(|_| "disk")?;
    if !state.pending {
        // The evidence ends with the pending send, whoever settled it.
        record.as_object_mut().ok_or("disk")?.remove("proof");
    }
    serde_json::to_writer(&mut tmp, &record).map_err(|_| "disk")?;
    tmp.as_file().sync_all().map_err(|_| "disk")?;
    tmp.persist(path).map_err(|_| "disk")?;
    Ok(())
}
fn socket(addr: SocketAddr) -> io::Result<TcpStream> {
    let s = TcpStream::connect_timeout(&addr, Duration::from_secs(12))?;
    s.set_read_timeout(Some(Duration::from_secs(45)))?;
    s.set_write_timeout(Some(Duration::from_secs(45)))?;
    Ok(s)
}
/// Resolve UI settings, optionally filling blank secrets from a saved account
/// (`accounts::resolve`), then parse them. Never touches the network.
pub(crate) fn resolve(root: &Path, account: Option<&str>, raw: Value) -> Result<Settings> {
    let raw = match account.map(str::trim).filter(|a| !a.is_empty()) {
        Some(id) => crate::accounts::resolve(root, id, raw)?,
        None => raw,
    };
    serde_json::from_value(raw).map_err(|_| "settings")
}
/// Validate the WordPress part of the settings and return the site endpoint.
pub(crate) fn validate(c: &Settings) -> Result<Url> {
    if c.user.is_empty()
        || c.user.contains(':')
        || c.password.is_empty()
        || !matches!(c.route.as_str(), "wp" | "ftp" | "ftps" | "sftp")
    {
        return Err("settings");
    }
    endpoint(&c.site)
}
/// Names the program and its version only; nothing about the user or the site.
/// Some hosts refuse requests that carry no User-Agent at all.
pub(crate) const USER_AGENT: &str = concat!("OpenLiveWriterEvolution-Rust/", env!("CARGO_PKG_VERSION"));
pub(crate) fn client() -> Result<Client> {
    Client::builder()
        .user_agent(USER_AGENT)
        .redirect(Policy::none())
        .timeout(Duration::from_secs(60))
        .connect_timeout(Duration::from_secs(12))
        .build()
        .map_err(|_| "network")
}
/// Authenticated WordPress REST access below `<site>/wp-json/wp/v2/`.
pub(crate) struct Wp<'a> {
    client: Client,
    base: Url,
    c: &'a Settings,
}
impl<'a> Wp<'a> {
    pub(crate) fn new(c: &'a Settings, site: &Url) -> Result<Self> {
        Ok(Wp {
            client: client()?,
            base: site.join("wp-json/wp/v2/").map_err(|_| "url")?,
            c,
        })
    }
    /// `route` is a fixed REST path, optionally with a fixed query string.
    pub(crate) fn request(&self, method: Method, route: &str) -> RequestBuilder {
        self.send(method, self.base.join(route).expect("fixed REST route"))
    }
    /// `route` plus escaped query pairs.
    pub(crate) fn url(&self, route: &str, query: &[(&str, &str)]) -> Result<Url> {
        let mut url = self.base.join(route).map_err(|_| "url")?;
        if !query.is_empty() {
            url.query_pairs_mut().extend_pairs(query);
        }
        Ok(url)
    }
    pub(crate) fn send(&self, method: Method, url: Url) -> RequestBuilder {
        self.client
            .request(method, url)
            .basic_auth(&self.c.user, Some(&self.c.password))
    }
}
/// Connect, optionally upgrade to TLS, log in and enter the folder. Read-only.
fn ftp_session(c: &Settings) -> Result<NativeTlsFtpStream> {
    if c.login.is_empty()
        || c.host.is_empty()
        || [&c.login, &c.secret, &c.folder, &c.host]
            .iter()
            .any(|v| v.contains(['\r', '\n', '\0']))
    {
        return Err("ftp");
    }
    let stream = (c.host.as_str(), c.port)
        .to_socket_addrs()
        .map_err(|_| "ftp")?
        .find_map(|a| socket(a).ok())
        .ok_or("ftp")?;
    let mut f = NativeTlsFtpStream::connect_with_stream(stream).map_err(|_| "ftp")?;
    if c.route == "ftps" {
        let tls = TlsConnector::new().map_err(|_| "ftp")?;
        f = f
            .into_secure(NativeTlsConnector::from(tls), &c.host)
            .map_err(|_| "ftp")?;
    }
    f.set_passive_nat_workaround(true);
    f = f.passive_stream_builder(|a| socket(a).map_err(suppaftp::FtpError::ConnectionError));
    f.login(&c.login, &c.secret).map_err(|_| "ftp")?;
    if !c.folder.is_empty() {
        f.cwd(&c.folder).map_err(|_| "ftp")?;
    }
    Ok(f)
}
/// `true` when `bytes` is an ISO-BMFF file whose `ftyp` box names AVIF.
fn is_avif(bytes: &[u8]) -> bool {
    if bytes.get(4..8) != Some(b"ftyp") {
        return false;
    }
    let size = bytes
        .get(0..4)
        .map(|b| u32::from_be_bytes([b[0], b[1], b[2], b[3]]) as usize)
        .unwrap_or(0);
    let end = size.clamp(16, 256).min(bytes.len());
    // Major brand at 8..12, minor version at 12..16, compatible brands after.
    std::iter::once(8)
        .chain((16..end).step_by(4))
        .filter_map(|i| bytes.get(i..i + 4))
        .any(|b| b == b"avif" || b == b"avis")
}
pub(crate) fn image(src: &str) -> Result<(&'static str, &'static str, Vec<u8>)> {
    let (prefix, data) = src.split_once(',').ok_or("image")?;
    if data.len() > 17 * 1024 * 1024 {
        return Err("image");
    }
    let bytes = STANDARD.decode(data).map_err(|_| "image")?;
    if bytes.len() > 12 * 1024 * 1024 {
        return Err("image");
    }
    let (ext, mime) = match prefix.to_ascii_lowercase().as_str() {
        "data:image/png;base64" if bytes.starts_with(b"\x89PNG\r\n\x1a\n") => ("png", "image/png"),
        "data:image/jpeg;base64" if bytes.starts_with(b"\xff\xd8\xff") => ("jpg", "image/jpeg"),
        "data:image/gif;base64" if bytes.starts_with(b"GIF89a") || bytes.starts_with(b"GIF87a") => {
            ("gif", "image/gif")
        }
        "data:image/webp;base64"
            if bytes.starts_with(b"RIFF") && bytes.get(8..12) == Some(b"WEBP") =>
        {
            ("webp", "image/webp")
        }
        "data:image/avif;base64" if is_avif(&bytes) => ("avif", "image/avif"),
        _ => return Err("image"),
    };
    Ok((ext, mime, bytes))
}
/// An image part of the draft: an embedded data URL or a content-addressed
/// local attachment (`attachments/<sha256>.<ext>`, read via `crate::attachments`).
fn part_image(root: &Path, part: &str) -> Result<(&'static str, &'static str, Vec<u8>)> {
    if part.starts_with("attachments/") {
        image(&crate::attachments::read(root, part)?)
    } else {
        image(part)
    }
}
/// Upload file name: `<slug>-<yyyymmdd>-<nn>.<ext>`, ASCII only. The slug
/// comes from the post slug, else the title, else `writer`.
fn file_name(slug: &str, date: &str, index: usize, ext: &str) -> String {
    let mut stem = String::new();
    for ch in slug.chars().flat_map(char::to_lowercase) {
        if ch.is_ascii_alphanumeric() {
            stem.push(ch);
        } else if !stem.is_empty() && !stem.ends_with('-') {
            stem.push('-');
        }
        if stem.len() >= 60 {
            break;
        }
    }
    let stem = stem.trim_matches('-');
    let stem = if stem.is_empty() { "writer" } else { stem };
    format!("{stem}-{date}-{index:02}.{ext}")
}

pub(crate) fn state(root: &Path, id: &str) -> Result<State> {
    if uuid::Uuid::parse_str(id).is_err() {
        return Err("disk");
    }
    match File::open(root.join(format!("{id}.remote"))) {
        Ok(f) => serde_json::from_reader(f).map_err(|_| "disk"),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(State::default()),
        Err(_) => Err("disk"),
    }
}
/// Read-only connection test: authenticates against WordPress
/// (`GET users/me?context=edit`) and, for file routes, logs in and checks the
/// folder (FTP/FTPS: `PWD`; SFTP: `transfer::probe`, pinned host key). Never
/// uploads, creates or changes anything, and never touches local publishing
/// state (`.remote`), so pending posts stay pending.
pub fn probe(root: &Path, account: Option<&str>, raw: Value) -> Result<Value> {
    let c = resolve(root, account, raw)?;
    let site = validate(&c)?;
    if c.route != "wp" {
        endpoint(&c.public)?;
    }
    let me = response(
        client()?
            .get(
                site.join("wp-json/wp/v2/users/me?context=edit")
                    .map_err(|_| "url")?,
            )
            .basic_auth(&c.user, Some(&c.password))
            .send()
            .map_err(|_| "network")?,
    )?;
    if me["id"].as_u64().is_none() {
        return Err("response");
    }
    let caps = &me["capabilities"];
    if caps.is_object()
        && (caps["edit_posts"] == false || (c.route == "wp" && caps["upload_files"] == false))
    {
        return Err("auth");
    }
    if c.route == "sftp" {
        transfer::probe_for(root,account,&c)?;
    } else if c.route != "wp" {
        let mut f = ftp_session(&c)?;
        f.pwd().map_err(|_| "ftp")?;
        let _ = f.quit();
    }
    Ok(json!({"user": me["name"], "route": c.route, "ftp": c.route != "wp"}))
}
/// Tauri command `test_connection` (JS: `invoke('test_connection',{settings,accountId})`).
#[tauri::command]
pub async fn test_connection(
    dir: tauri::State<'_, crate::Directory>,
    settings: Value,
    account_id: Option<String>,
) -> Result<Value> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || probe(&root, account_id.as_deref(), settings))
        .await
        .map_err(|_| "network")?
}
pub fn status(root: &Path, id: &str) -> Result<Value> {
    let s = state(root, id)?;
    Ok(json!({"site":s.site,"post":s.post,"pending":s.pending,"kind":content_kind(&s),"link":s.link}))
}
pub(crate) fn content_kind(s: &State) -> &str {
    if s.kind.is_empty() { "post" } else { &s.kind }
}

pub(crate) fn content_base(c: &Settings, s: &State, kind: &str) -> Result<String> {
    let base = if kind == "post" { "posts".into() } else { site::publish_base(c, kind)? };
    if !s.base.is_empty() && (s.post != 0 || s.pending) && s.base != base {
        return Err("kind");
    }
    Ok(base)
}

pub(crate) fn item_route(base: &str, post: u64) -> String {
    if post == 0 { base.to_owned() } else { format!("{base}/{post}") }
}

pub(crate) fn matches_item(item: &Value, kind: &str, post: u64) -> bool {
    item["id"].as_u64() == Some(post)
        && (item["type"].as_str() == Some(kind) || (kind == "post" && item["type"].is_null()))
}

pub(crate) fn public_link(item: &Value) -> Option<String> {
    let url = Url::parse(item["link"].as_str()?).ok()?;
    (url.scheme() == "https" && url.username().is_empty() && url.password().is_none())
        .then(|| url.to_string())
}

pub(crate) fn submission(body: &Value) -> String {
    digest(body.to_string().as_bytes())
}

pub(crate) fn submitted_matches(s: &State, item: &Value) -> bool {
    if s.submitted_fields.is_empty() || !item["status"].is_string() {
        return false;
    }
    if let Some(proof) = &s.proof {
        return proof.matches(item);
    }
    // Older records only hold the payload digest: every field must be identical.
    let mut fields = serde_json::Map::new();
    for key in &s.submitted_fields {
        let Some(value) = item.get(key) else { return false };
        let value = if matches!(key.as_str(), "title" | "content" | "excerpt") {
            let Some(raw) = value.get("raw") else { return false };
            raw
        } else {
            value
        };
        fields.insert(key.clone(), value.clone());
    }
    submission(&Value::Object(fields)) == s.submitted
}

#[derive(Deserialize)]
pub struct MergeEdit {
    expect: String,
    title: String,
    html: String,
}

/// `{attachment path: uploaded URL}` for the draft's pictures, so the comparison does
/// not report a published picture as a conflict. The file name is its content hash.
fn uploaded_attachments(html: &str, site: &Url, c: &Settings, s: &State) -> serde_json::Map<String, Value> {
    let mut out = serde_json::Map::new();
    for (at, prefix) in html.match_indices("attachments/") {
        let rest = &html.as_bytes()[at + prefix.len()..];
        let Some(hash) = rest.get(..64).filter(|h| h.iter().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))) else { continue };
        let Some(ext) = [".png", ".jpg", ".webp", ".gif", ".avif"].iter().find(|e| rest[64..].starts_with(e.as_bytes())) else { continue };
        let hash = String::from_utf8_lossy(hash);
        if let Some(url) = sync::uploaded(s, &sync::image_keys(site, c, &hash)) {
            out.insert(format!("{prefix}{hash}{ext}"), json!(url));
        }
    }
    out
}

fn merge_with(root: &Path, c: &Settings, id: &str, revision: u64, edit: Option<MergeEdit>) -> Result<Value> {
    if !uuid::Uuid::parse_str(id).is_ok_and(|u| u.to_string() == id) {
        return Err("disk");
    }
    let lock = File::options().create(true).truncate(false).write(true)
        .open(root.join(format!("{id}.lock"))).map_err(|_| "disk")?;
    lock.try_lock().map_err(|_| "busy")?;
    let mut draft = store::read(&root.join(format!("{id}.json"))).map_err(|_| "disk")?;
    if draft.revision != revision {
        return Err("stale");
    }
    let mut s = state(root, id)?;
    if s.pending {
        return Err("pending");
    }
    if s.post == 0 {
        return Err("post");
    }
    let site = validate(c)?;
    if s.site != site.as_str() {
        return Err("site");
    }
    let kind = content_kind(&s);
    let base = content_base(c, &s, kind)?;
    let route = item_route(&base, s.post);
    let wp = Wp::new(c, &site)?;
    let item = response(wp.request(Method::GET, &format!("{route}?context=edit"))
        .send().map_err(|_| "network")?)?;
    if !matches_item(&item, kind, s.post) {
        return Err("response");
    }
    let token = version(&item)?;
    let Some(edit) = edit else {
        return Ok(json!({"expect":token,"title":item["title"]["raw"],"html":item["content"]["raw"],
            "images":uploaded_attachments(&draft.html, &site, c, &s)}));
    };
    if token != edit.expect {
        return Err("conflict");
    }
    draft.title = edit.title;
    draft.html = edit.html;
    let draft = store::save(root, draft).map_err(|e| {
        if e.kind() == io::ErrorKind::AlreadyExists { "stale" } else { "disk" }
    })?;
    s.version = token;
    s.link = public_link(&item);
    write_state(&root.join(format!("{id}.remote")), &s)?;
    Ok(json!(draft))
}

#[tauri::command]
pub async fn merge_remote(
    dir: tauri::State<'_, crate::Directory>, account_id: Option<String>, settings: Value,
    id: String, revision: u64, edit: Option<MergeEdit>,
) -> Result<Value> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let c = resolve(&root, account_id.as_deref(), settings)?;
        merge_with(&root, &c, &id, revision, edit)
    }).await.map_err(|_| "network")?
}

#[tauri::command]
pub async fn match_pending(
    dir: tauri::State<'_, crate::Directory>, account_id: Option<String>, settings: Value,
    id: String, post_id: u64,
) -> Result<Value> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let c = resolve(&root, account_id.as_deref(), settings)?;
        sync::reconcile_pending_with(&root, &c, post_id, &id)
    }).await.map_err(|_| "network")?
}

fn check(d: &store::Draft, root: &Path) -> Result<()> {
    let now = store::read(&root.join(format!("{}.json", d.id))).map_err(|_| "disk")?;
    if now.revision != d.revision {
        return Err("stale");
    }
    Ok(())
}
/// GET the linked item and require the revision this draft was based on.
fn checked_item(wp: &Wp, route: &str, kind: &str, s: &State) -> Result<Value> {
    let remote = response(
        wp.request(Method::GET, &format!("{route}?context=edit"))
            .send()
            .map_err(|_| "network")?,
    )?;
    if !matches_item(&remote, kind, s.post) || version(&remote)? != s.version {
        return Err("conflict");
    }
    Ok(remote)
}
/// Resulting status of an update and, with `keep`, the original UTC date.
/// Shared by the review and the write so the confirmation names what happens.
/// WordPress keeps an untouched date, so a future one still schedules the post;
/// an untouched private post stays private.
fn outcome(o: &advanced::Options, live: bool, keep: bool, remote: &Value, now: &str) -> Result<(&'static str, Option<String>)> {
    let status = remote["status"].as_str().unwrap_or("");
    let published = matches!(status, "publish" | "private");
    if (!live && status != "draft") || (!keep && published && o.status(live, now) == "future") {
        return Err("downgrade");
    }
    let date = remote["date_gmt"].as_str().filter(|d| advanced::valid_date(d));
    if keep {
        let date = date.ok_or("preserve_date")?;
        if live && published && date > now {
            return Err("downgrade");
        }
    }
    let when = if keep { date } else { o.date.as_deref().or(date.filter(|_| !published)) };
    let action = if !live {
        "draft"
    } else if o.visibility.as_deref().unwrap_or(status) == "private" {
        "private"
    } else if when.is_some_and(|d| d > now) {
        "future"
    } else {
        "publish"
    };
    Ok((action, date.filter(|_| keep).map(str::to_owned)))
}
/// Only core errors raised before the article write. Media, terms and meta
/// can fail after insertion, even with a 4xx. Require a complete WP error.
fn article_refusal(res: Response, update: bool) -> Option<&'static str> {
    let status = res.status().as_u16();
    if !matches!(status, 400 | 401 | 403 | 404) {
        return None;
    }
    let mut bytes = Vec::new();
    if res.take(65537).read_to_end(&mut bytes).ok()? > 65536 {
        return None;
    }
    let error: Value = serde_json::from_slice(&bytes).ok()?;
    if error["data"]["status"] != status || error.get("id").is_some()
        || error.get("additional_errors").is_some()
    {
        return None;
    }
    match (status, error["code"].as_str()?) {
        (400, "rest_invalid_param" | "rest_missing_callback_param" | "rest_invalid_json")
        | (404, "rest_no_route") => Some("http"),
        (404, "rest_post_invalid_id") if update => Some("http"),
        (401, "rest_not_logged_in") => Some("auth"),
        (401 | 403, "rest_cannot_create") if !update => Some("auth"),
        (401 | 403, "rest_cannot_edit") if update => Some("auth"),
        _ => None,
    }
}

#[cfg(test)]
pub fn publish(root: &Path, job: Job) -> Result<Value> {
    publish_with(root, job, &|_| {})
}
/// [`publish`] reporting progress as `{id, stage, done, total}` with `stage`
/// one of `check`, `terms`, `image`, `post`; the caller may forward it as the
/// [`PROGRESS`] event. Progress is informational only.
pub fn publish_with(root: &Path, job: Job, progress: &dyn Fn(Value)) -> Result<Value> {
    let Job {
        id,
        revision,
        live,
        preserve_date,
        expected_status,
        kind,
        featured_image,
        featured_source,
        settings,
        account_id,
        parts,
        options,
        seo,
    } = job;
    if !uuid::Uuid::parse_str(&id).is_ok_and(|u| u.to_string() == id) {
        return Err("disk");
    }
    let total = parts.len() / 2 + usize::from(featured_source.is_some());
    let step = |stage: &str, done: usize| {
        progress(json!({"id": id, "stage": stage, "done": done, "total": total}))
    };
    let mut options = options.unwrap_or_default();
    // Ignore the local schedule. The checked remote revision supplies the original UTC date.
    if preserve_date { options.date = None; }
    options.check()?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join(format!("{id}.lock")))
        .map_err(|_| "disk")?;
    lock.try_lock().map_err(|_| "busy")?;
    let path = root.join(format!("{id}.remote"));
    let mut s = state(root, &id)?;
    if s.pending {
        return Err("pending");
    }
    let draft = store::read(&root.join(format!("{id}.json"))).map_err(|_| "disk")?;
    if draft.revision != revision || draft.html != parts.concat() || parts.len() % 2 != 1 {
        return Err("stale");
    }
    let c = resolve(root, account_id.as_deref(), settings)?;
    let site = validate(&c)?;
    if !s.site.is_empty() && s.site != site.as_str() {
        return Err("site");
    }
    let now = advanced::now_gmt();
    let wp = Wp::new(&c, &site)?;
    let kind = kind.as_deref().unwrap_or_else(|| content_kind(&s)).to_owned();
    if s.post != 0 && kind != content_kind(&s) {
        return Err("kind");
    }
    let base = content_base(&c, &s, &kind)?;
    let route = item_route(&base, s.post);
    let featured_image = if let Some(src) = &featured_source {
        if featured_image.is_some() || !src.starts_with("attachments/") || !src.ends_with(".png") {
            return Err("media");
        }
        part_image(root, src)?;
        Some(total - 1)
    } else { featured_image };
    if featured_image.is_some_and(|i| i >= total || c.route != "wp" || options.featured.is_some()) {
        return Err("media");
    }
    step("check", 0);
    let mut before = None;
    let mut clock = None;
    let action = if s.post == 0 {
        if preserve_date { return Err("preserve_date"); }
        let me = wp.request(Method::GET, "users/me?context=edit")
            .send()
            .map_err(|_| "network")?;
        clock = proof::clock(&me);
        response(me)?;
        options.status(live, &now)
    } else {
        let remote = checked_item(&wp, &route, &kind, &s)?;
        let (action, original) = outcome(&options, live, preserve_date, &remote, &now)?;
        if preserve_date { options.date = original; }
        before = Some(remote);
        action
    };
    if expected_status.is_some_and(|v| v != action) {
        return Err("status_changed");
    }
    step("terms", 0);
    let (categories, tags) = options.terms(&wp)?;
    let slug = options
        .slug
        .as_deref()
        .filter(|v| !v.trim().is_empty())
        .unwrap_or(&draft.title);
    let date = options
        .date
        .as_deref()
        .filter(|v| !v.is_empty())
        .unwrap_or(&now)
        .get(..10)
        .unwrap_or("")
        .replace('-', "");
    let mut html = String::new();
    let mut featured_id = None;
    for (i, part) in parts.iter().chain(featured_source.iter()).enumerate() {
        if i % 2 == 0 {
            html.push_str(part);
            continue;
        }
        step("image", i / 2);
        let (ext, mime, bytes) = part_image(root, part)?;
        let keys = sync::image_keys(&site, &c, &digest(&bytes));
        if sync::uploaded(&s, &keys).is_none() {
            let marker = staging::marker_key(root, &id, &keys)?;
            let name = file_name(slug, &date, i / 2 + 1, ext);
            let wordpress = c.route == "wp";
            // The marker outlives a lost response or a crash: such a picture is
            // verified from `stage_image`, never sent a second time.
            let url = staging::publish_upload(root, &id, marker, &bytes, c.verify && !wordpress, || {
                if !wordpress {
                    return transfer::upload_unverified_for(root, account_id.as_deref(), &c, &name, &bytes);
                }
                let (url, media) = staging::upload_wp(&c, &site, &name, mime, &bytes)?;
                if let Some(media) = media {
                    s.media_ids.extend(keys.iter().map(|k| (k.clone(), media)));
                    write_state(&path, &s).map_err(|_| "uncertain")?;
                }
                Ok(url)
            })
            .map_err(|e| if wordpress && e == "verify" { "uncertain" } else { e })?;
            s.images.extend(keys.iter().map(|k| (k.clone(), url.clone())));
            write_state(&path, &s)?;
            staging::finish_upload(root, &id, marker)?;
        }
        if featured_image == Some(i / 2) {
            if c.route == "wp" && !keys.iter().any(|k| s.media_ids.contains_key(k)) {
                // Pictures recovered by address before the ID was recorded.
                let url = Url::parse(sync::uploaded(&s, &keys).ok_or("media")?).map_err(|_| "media")?;
                if let Some(media) = staging::media_id(&c, &site, &url)? {
                    s.media_ids.extend(keys.iter().map(|k| (k.clone(), media)));
                    write_state(&path, &s)?;
                }
            }
            featured_id = Some(*keys.iter().find_map(|k| s.media_ids.get(k)).ok_or("featured_media")?);
        }
        if i == parts.len() { continue; } // Featured-only crop stays out of the body.
        html.push_str(
            &sync::uploaded(&s, &keys).ok_or("media")?
                .replace('&', "&amp;")
                .replace('\'', "&#39;")
                .replace('"', "&quot;"),
        );
    }
    step("image", total);
    // A featured-only upload also leaves time for the remote post to change.
    if s.post != 0 && total > 0 {
        let remote = checked_item(&wp, &route, &kind, &s)?;
        let (again, original) = outcome(&options, live, preserve_date, &remote, &now)?;
        if again != action || (preserve_date && original != options.date) { return Err("conflict"); }
        before = Some(remote);
    }
    check(&draft, root)?;
    let mut body = json!({"title":draft.title,"content":html,"status":action});
    options.fill(&mut body, categories, tags);
    if let Some(media) = featured_id {
        body["featured_media"] = json!(media);
    }
    seo::apply(&c, &seo, &mut body)?;
    step("post", total);
    // Keep the pre-POST binding and evidence, including legacy empty kind/base.
    // The images and media IDs already saved above survive a refusal.
    let previous = (s.site, s.kind, s.base, s.submitted, s.submitted_fields);
    s.site = site.to_string();
    s.kind = kind.clone();
    s.base = base;
    s.submitted_fields = body.as_object().ok_or("options")?.keys().cloned().collect();
    s.submitted = submission(&body);
    s.proof = proof::Proof::new(&body, before.as_ref(), clock);
    s.pending = true;
    write_state(&path, &s)?;
    let rollback = |mut s: State, reason| {
        (s.site, s.kind, s.base, s.submitted, s.submitted_fields) = previous;
        s.pending = false;
        s.proof = None;
        write_state(&path, &s).map_err(|_| "pending")?;
        Err(reason)
    };
    let res = match wp.request(Method::POST, &route).json(&body).send() {
        Err(e) if e.is_connect() && !e.is_timeout() => return rollback(s, "network"),
        Err(_) => return Err("pending"),
        Ok(res) if !res.status().is_success() => {
            let reason = article_refusal(res, s.post != 0).ok_or("pending")?;
            return rollback(s, reason);
        }
        Ok(res) => res,
    };
    let result = response(res).map_err(|_| "pending")?;
    let post = result["id"].as_u64().filter(|v| *v > 0).ok_or("pending")?;
    if !matches_item(&result, &kind, post) || (s.post != 0 && s.post != post) {
        return Err("pending");
    }
    s.post = post;
    s.version = version(&result).map_err(|_| "pending")?;
    s.pending = false;
    s.submitted.clear();
    s.submitted_fields.clear();
    s.link = public_link(&result);
    write_state(&path, &s).map_err(|_| "pending")?;
    Ok(json!({
        "post": post,
        "status": result["status"],
        "images": total,
        "link": s.link,
        "date": result["date_gmt"],
        "requestedDate": if preserve_date { options.date.as_deref() } else { None },
        "slug": result["slug"], "permalinkTemplate": result["permalink_template"],
    }))
}
#[cfg(test)]
mod tests;
#[cfg(test)]
mod proof_tests;
#[cfg(test)]
mod retry_tests;
