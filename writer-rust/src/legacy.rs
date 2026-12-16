//! Read-only importer for classic Open Live Writer `.wpost` drafts.
//!
//! A `.wpost` file is an OLE compound file written by the C# `PostEditorFile`:
//! UTF-16 text streams (`Title`, `Keywords`, ...), a UTF-8 `Contents` stream
//! and one `SupportingFiles/<NameFromGuid>` storage per embedded file. HTML
//! points at those files as `SupportingFileReference://<guid>`.
//!
//! The source bytes come from the browser file picker and are only read; an
//! import always creates a brand-new local draft whose embedded files are
//! copied through `crate::attachments::write`, so nothing refers back to the
//! original file or to any live blog data.
//!
//! 舊版 `.wpost`（OLE 複合文件）唯讀匯入：來源只讀不寫，每次匯入都建立
//! 全新、獨立的本機草稿，內嵌圖片另存為附件而非保留 Base64。
use crate::store;
use base64::{engine::general_purpose::STANDARD, Engine};
use quick_xml::{events::Event, Reader, XmlVersion};
use serde::Serialize;
use serde_json::{json, Value};
use std::{
    collections::HashMap,
    io::{Cursor, Read},
    path::Path,
};
use uuid::Uuid;

pub type Result<T> = std::result::Result<T, &'static str>;

/// Largest `.wpost` accepted from the picker.
pub const MAX_FILE: usize = 128 << 20;
/// Largest single text stream (title, contents, XML lists).
const MAX_TEXT: u64 = 32 << 20;
/// Total bytes of embedded files copied out of one post.
const MAX_FILES: u64 = 256 << 20;
/// Distinct supporting-file references honoured in one post.
const MAX_REFERENCES: usize = 2048;
const PREFIX: &str = "supportingfilereference://";
const VERSION1: Uuid = Uuid::from_u128(0x20EBD150_5362_417a_8221_84331F79D41D);
const VERSION2: Uuid = Uuid::from_u128(0x23F4998B_67EB_450b_A41B_C978F5B4AE25);
/// `DateTime.Ticks` of 1970-01-01T00:00:00Z.
const UNIX_TICKS: i64 = 621_355_968_000_000_000;
/// `Storage.NameFromGuid` offset (`FIRST_NON_RESERVED_CHAR`).
const NAME_OFFSET: u32 = 0x5D;

#[derive(Debug, Default, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Meta {
    pub title: String,
    /// 2 for the current format, 1 for pre-Beta2 files, 0 when unrecognised.
    pub format: u8,
    pub is_page: bool,
    pub post_id: String,
    pub categories: Vec<String>,
    pub tags: Vec<String>,
    pub excerpt: String,
    pub slug: String,
    pub author: String,
    pub permalink: String,
    /// Unix milliseconds; `None` when the post was never dated.
    pub published: Option<i64>,
}

#[derive(Debug, Clone, PartialEq)]
pub struct File {
    pub name: String,
    pub mime: &'static str,
    pub bytes: Vec<u8>,
}

/// A parsed post; nothing here touches the disk.
#[derive(Debug, Default)]
pub struct Legacy {
    pub meta: Meta,
    pub html: String,
    /// Embedded files by lower-case hyphenated GUID.
    pub files: HashMap<String, File>,
    /// GUIDs referenced by the HTML but absent from the file.
    pub missing: Vec<String>,
    pub warnings: Vec<&'static str>,
    spans: Vec<(usize, usize, String)>,
}

#[derive(Debug, Default, PartialEq, Serialize)]
pub struct Converted {
    pub html: String,
    pub stored: usize,
    pub failed: Vec<String>,
}

/// `Storage.NameFromGuid`: every byte of `Guid.ToByteArray()` shifted by 0x5D.
pub fn storage_name(guid: &Uuid) -> String {
    guid.to_bytes_le()
        .iter()
        .map(|b| char::from_u32(u32::from(*b) + NAME_OFFSET).unwrap_or('\u{FFFD}'))
        .collect()
}

type Cfb<'a> = cfb::CompoundFile<Cursor<&'a [u8]>>;

fn stream(cf: &mut Cfb, path: &str, limit: u64) -> Result<Option<Vec<u8>>> {
    if !cf.is_stream(path) {
        return Ok(None);
    }
    let s = cf.open_stream(path).map_err(|_| "format")?;
    if s.len() > limit {
        return Err("too-large");
    }
    let mut out = Vec::with_capacity(s.len() as usize);
    s.take(limit).read_to_end(&mut out).map_err(|_| "format")?;
    Ok(Some(out))
}

/// `UnicodeEncoding(false, true)` text, BOM optional.
fn utf16(bytes: &[u8]) -> String {
    let body = bytes.strip_prefix(&[0xFF, 0xFE]).unwrap_or(bytes);
    let units: Vec<u16> = body
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    String::from_utf16_lossy(&units)
}

/// `UTF8Encoding(true, false)` text, BOM optional.
fn utf8(bytes: &[u8]) -> String {
    let body = bytes.strip_prefix(&[0xEF, 0xBB, 0xBF]).unwrap_or(bytes);
    String::from_utf8_lossy(body).into_owned()
}

fn text(cf: &mut Cfb, path: &str) -> Result<String> {
    Ok(stream(cf, path, MAX_TEXT)?
        .map(|b| utf16(&b))
        .unwrap_or_default())
}

fn ticks(bytes: &[u8]) -> Option<i64> {
    let raw = i64::from_le_bytes(bytes.get(..8)?.try_into().ok()?);
    // DateTime.MinValue (0) marks an undated post.
    (raw > 0).then(|| (raw - UNIX_TICKS).div_euclid(10_000))
}

fn categories(xml: &str) -> Vec<String> {
    let mut reader = Reader::from_str(xml);
    let mut out = Vec::new();
    loop {
        match reader.read_event() {
            Ok(Event::Start(e) | Event::Empty(e)) if e.local_name().as_ref() == "Category" => {
                let name = e.attributes().flatten().find_map(|a| {
                    (a.key.local_name().as_ref() == "Name")
                        .then(|| {
                            a.normalized_value(XmlVersion::Implicit1_0)
                                .ok()
                                .map(|v| v.trim().to_owned())
                        })
                        .flatten()
                });
                if let Some(name) = name.filter(|n| !n.is_empty()) {
                    if !out.contains(&name) {
                        out.push(name);
                    }
                }
            }
            Ok(Event::Eof) | Err(_) => break,
            _ => {}
        }
    }
    out
}

fn sniff(bytes: &[u8], name: &str) -> &'static str {
    let magic: &[(&[u8], &str)] = &[
        (b"\x89PNG\r\n\x1a\n", "image/png"),
        (b"\xFF\xD8\xFF", "image/jpeg"),
        (b"GIF87a", "image/gif"),
        (b"GIF89a", "image/gif"),
        (b"BM", "image/bmp"),
        (b"\0\0\x01\0", "image/x-icon"),
    ];
    if let Some((_, mime)) = magic.iter().find(|(m, _)| bytes.starts_with(m)) {
        return mime;
    }
    if bytes.len() >= 12 && &bytes[..4] == b"RIFF" && &bytes[8..12] == b"WEBP" {
        return "image/webp";
    }
    if bytes.len() >= 12 && &bytes[4..8] == b"ftyp" && matches!(&bytes[8..12], b"avif" | b"avis") {
        return "image/avif";
    }
    // SVG and everything else stay opaque: scriptable formats are never
    // promoted to an image type on the strength of a file name.
    let ext = name.rsplit_once('.').map(|(_, e)| e.to_ascii_lowercase());
    match ext.as_deref() {
        Some("txt") => "text/plain",
        Some("pdf") => "application/pdf",
        Some("zip") => "application/zip",
        _ => "application/octet-stream",
    }
}

/// Every `SupportingFileReference://<guid>[/]` in `html`, case-insensitive.
fn references(html: &str) -> Vec<(usize, usize, Uuid)> {
    let lower = html.to_ascii_lowercase();
    let bytes = lower.as_bytes();
    let mut out = Vec::new();
    let mut at = 0;
    while let Some(found) = lower[at..].find(PREFIX) {
        let start = at + found;
        let body = start + PREFIX.len();
        let mut end = body;
        while end < bytes.len()
            && end - body < 38
            && (bytes[end].is_ascii_hexdigit() || matches!(bytes[end], b'-' | b'{' | b'}'))
        {
            end += 1;
        }
        match Uuid::parse_str(&lower[body..end]) {
            Ok(guid) => {
                // Pre-Beta2 files stored the URI with a trailing slash.
                if bytes.get(end) == Some(&b'/') {
                    end += 1;
                }
                out.push((start, end, guid));
                at = end;
            }
            Err(_) => at = body,
        }
    }
    out
}

/// Parses a `.wpost` held in memory. Never writes anywhere.
pub fn parse(bytes: &[u8]) -> Result<Legacy> {
    if bytes.len() > MAX_FILE {
        return Err("too-large");
    }
    // A hostile file must not take the app down with it.
    std::panic::catch_unwind(|| parse_inner(bytes)).unwrap_or(Err("format"))
}

fn parse_inner(bytes: &[u8]) -> Result<Legacy> {
    let mut cf = cfb::CompoundFile::open(Cursor::new(bytes)).map_err(|_| "format")?;
    let mut post = Legacy::default();
    let clsid = *cf.root_entry().clsid();
    post.meta.format = if clsid == VERSION2 {
        2
    } else if clsid == VERSION1 {
        1
    } else {
        post.warnings.push("format-unknown");
        0
    };
    let contents = stream(&mut cf, "/Contents", MAX_TEXT)?.ok_or("format")?;
    post.html = utf8(&contents);
    post.meta.title = text(&mut cf, "/Title")?.trim().to_owned();
    post.meta.is_page = text(&mut cf, "/IsPage")?.trim() == "1";
    post.meta.post_id = text(&mut cf, "/Id")?.trim().to_owned();
    post.meta.excerpt = text(&mut cf, "/Exerpt")?;
    post.meta.slug = text(&mut cf, "/Slug")?.trim().to_owned();
    post.meta.author = text(&mut cf, "/AuthorName")?.trim().to_owned();
    post.meta.permalink = text(&mut cf, "/PermaLink")?.trim().to_owned();
    if post.meta.permalink.is_empty() {
        post.meta.permalink = text(&mut cf, "/Link")?.trim().to_owned();
    }
    post.meta.tags = text(&mut cf, "/Keywords")?
        .split(',')
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(str::to_owned)
        .collect();
    for list in ["/Categories", "/NewCategories"] {
        if let Some(xml) = stream(&mut cf, list, MAX_TEXT)? {
            for name in categories(&utf8(&xml)) {
                if !post.meta.categories.contains(&name) {
                    post.meta.categories.push(name);
                }
            }
        }
    }
    post.meta.published = ["/DatePublishedOverride", "/DatePublished"]
        .into_iter()
        .filter_map(|p| stream(&mut cf, p, 64).ok().flatten())
        .find_map(|b| ticks(&b));

    let mut total = 0u64;
    let mut seen: Vec<Uuid> = Vec::new();
    for (start, end, guid) in references(&post.html) {
        let key = guid.hyphenated().to_string();
        post.spans.push((start, end, key.clone()));
        if seen.contains(&guid) {
            continue;
        }
        if seen.len() >= MAX_REFERENCES {
            post.warnings.push("too-many-files");
            break;
        }
        seen.push(guid);
        let base = format!("/SupportingFiles/{}", storage_name(&guid));
        let name = text(&mut cf, &format!("{base}/SupportingFileName"))?;
        let data = match stream(
            &mut cf,
            &format!("{base}/SupportingFileContents"),
            MAX_FILES - total,
        ) {
            Ok(Some(data)) => data,
            Ok(None) => {
                post.missing.push(key);
                continue;
            }
            Err(e) => return Err(e),
        };
        total += data.len() as u64;
        let mime = sniff(&data, &name);
        post.files.insert(
            key,
            File {
                name,
                mime,
                bytes: data,
            },
        );
    }
    Ok(post)
}

fn escape(value: &str) -> String {
    let mut out = String::with_capacity(value.len());
    for c in value.chars() {
        match c {
            '&' => out.push_str("&amp;"),
            '"' => out.push_str("&quot;"),
            '\'' => out.push_str("&#39;"),
            '<' => out.push_str("&lt;"),
            '>' => out.push_str("&gt;"),
            ' ' => out.push_str("%20"),
            '(' => out.push_str("%28"),
            ')' => out.push_str("%29"),
            c => out.push(c),
        }
    }
    out
}

impl Legacy {
    /// Copies every embedded file through `write` (a data URL in, a local
    /// relative path out) and rewrites the HTML references to those paths.
    /// Files that cannot be stored keep their original reference and are
    /// listed in `failed`; nothing is ever inlined as Base64.
    pub fn convert(&self, write: &mut dyn FnMut(&str) -> Result<String>) -> Converted {
        let mut paths: HashMap<&str, String> = HashMap::new();
        let mut out = Converted::default();
        for (_, _, key) in &self.spans {
            if paths.contains_key(key.as_str()) || out.failed.contains(key) {
                continue;
            }
            let Some(file) = self.files.get(key) else {
                continue;
            };
            let url = format!("data:{};base64,{}", file.mime, STANDARD.encode(&file.bytes));
            match write(&url) {
                Ok(path) => {
                    paths.insert(key, escape(&path));
                    out.stored += 1;
                }
                Err(_) => out.failed.push(key.clone()),
            }
        }
        let mut html = String::with_capacity(self.html.len());
        let mut at = 0;
        for (start, end, key) in &self.spans {
            if let Some(path) = paths.get(key.as_str()) {
                html.push_str(&self.html[at..*start]);
                html.push_str(path);
                at = *end;
            }
        }
        html.push_str(&self.html[at..]);
        out.html = html;
        out
    }

    pub fn summary(&self) -> Value {
        json!({
            "meta": self.meta,
            "files": self.files.len(),
            "bytes": self.files.values().map(|f| f.bytes.len()).sum::<usize>(),
            "missing": self.missing.len(),
            "warnings": self.warnings,
        })
    }
}

fn title_for(meta: &Meta, name: &str) -> String {
    if !meta.title.is_empty() {
        return meta.title.clone();
    }
    let stem = Path::new(name)
        .file_stem()
        .map(|s| s.to_string_lossy().trim().to_owned())
        .unwrap_or_default();
    stem.chars().take(200).collect()
}

fn decode(data: &str) -> Result<Vec<u8>> {
    let body = data.split_once(";base64,").map_or(data, |(_, b)| b);
    if body.len() > MAX_FILE / 3 * 4 + 4 {
        return Err("too-large");
    }
    STANDARD.decode(body.trim()).map_err(|_| "format")
}

/// Parses, copies files through `write`, then saves a fresh draft with `save`.
pub fn import_with(
    name: &str,
    bytes: &[u8],
    write: &mut dyn FnMut(&str) -> Result<String>,
    save: &mut dyn FnMut(store::Draft) -> Result<store::Draft>,
) -> Result<Value> {
    let post = parse(bytes)?;
    let converted = post.convert(write);
    let draft = save(store::Draft {
        id: Uuid::new_v4().to_string(),
        title: title_for(&post.meta, name),
        html: converted.html,
        revision: 0,
        updated: 0,
    })?;
    Ok(json!({
        "draft": draft,
        "meta": post.meta,
        "stored": converted.stored,
        "failed": converted.failed.len(),
        "missing": post.missing.len(),
        "warnings": post.warnings,
    }))
}

pub fn import(root: &Path, name: &str, bytes: &[u8]) -> Result<Value> {
    import_with(
        name,
        bytes,
        &mut |src| crate::attachments::write(root, src),
        &mut |draft| store::save(root, draft).map_err(|_| "disk"),
    )
}

/// `invoke('legacy_inspect',{name,data})` — read-only preview, `data` is
/// Base64 (a `data:` URL prefix is accepted).
#[tauri::command]
pub async fn legacy_inspect(name: String, data: String) -> Result<Value> {
    let _ = name;
    tauri::async_runtime::spawn_blocking(move || Ok(parse(&decode(&data)?)?.summary()))
        .await
        .map_err(|_| "format")?
}

/// `invoke('legacy_import',{name,data})` →
/// `{draft,meta,stored,failed,missing,warnings}`; always a new draft.
#[tauri::command]
pub async fn legacy_import(
    dir: tauri::State<'_, crate::Directory>,
    name: String,
    data: String,
) -> Result<Value> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || import(&root, &name, &decode(&data)?))
        .await
        .map_err(|_| "disk")?
}

#[cfg(test)]
#[path = "legacy_tests.rs"]
mod tests;
