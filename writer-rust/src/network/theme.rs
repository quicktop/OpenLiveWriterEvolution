//! Site theme preview. Only explicit, public, read-only GETs: the saved
//! WordPress account's homepage and stylesheets on the same HTTPS origin.
//! No credentials, cookies or redirects; every response is size, time and
//! MIME bounded. Fetched CSS can be cached per account for offline previews.
//!
//! 網站樣式預覽：只在使用者明確要求時，以公開、唯讀方式讀取已存帳號網站的
//! 首頁與同源 HTTPS 樣式表；不帶帳密、Cookie，不跟隨轉址，大小、時間與
//! 類型皆有上限。取得的 CSS 可依帳號快取，以便離線預覽。
use super::*;
use serde::{Deserialize, Serialize};
use std::io::Read;
use std::path::{Path, PathBuf};
use std::time::{Duration, SystemTime, UNIX_EPOCH};

/// Largest homepage or stylesheet accepted.
pub(crate) const RESOURCE_LIMIT: usize = 1 << 20;
/// Largest cached CSS per account.
pub(crate) const CACHE_LIMIT: usize = 4 << 20;
const TIMEOUT: Duration = Duration::from_secs(10);
const CACHE_DIR: &str = "theme-cache";

/// `href` resolved against the account site. Only the site's own HTTPS
/// origin without user info is accepted; the fragment is dropped.
fn target(site: &str, href: Option<&str>) -> Result<Url> {
    let base = Url::parse(site.trim()).map_err(|_| "url")?;
    if base.scheme() != "https" || !base.username().is_empty() || base.password().is_some() {
        return Err("url");
    }
    let mut url = match href {
        None => base.clone(),
        Some(h) => {
            let h = h.trim();
            if h.is_empty() || h.len() > 2048 || h.chars().any(char::is_control) {
                return Err("url");
            }
            base.join(h).map_err(|_| "url")?
        }
    };
    if url.scheme() != "https"
        || url.origin() != base.origin()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("url");
    }
    url.set_fragment(None);
    Ok(url)
}

/// `Content-Type` acceptable for a homepage (`css == false`) or stylesheet.
fn accepted(content_type: &str, css: bool) -> bool {
    let mime = content_type.split(';').next().unwrap_or("").trim();
    if css {
        mime.eq_ignore_ascii_case("text/css")
    } else {
        mime.eq_ignore_ascii_case("text/html") || mime.eq_ignore_ascii_case("application/xhtml+xml")
    }
}

/// Reads at most `limit` bytes; more is an error, never a truncated result.
fn bounded(reader: impl Read, limit: usize) -> Result<String> {
    let mut bytes = Vec::new();
    reader
        .take(limit as u64 + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "network")?;
    if bytes.len() > limit {
        return Err("size");
    }
    Ok(String::from_utf8_lossy(&bytes).into_owned())
}

/// One public GET. `client()` never follows redirects and keeps no cookies;
/// no authorization header is ever added here.
fn fetch(url: Url, css: bool) -> Result<String> {
    let response = client()?
        .get(url)
        .header(reqwest::header::ACCEPT, if css { "text/css" } else { "text/html" })
        .timeout(TIMEOUT)
        .send()
        .map_err(|_| "network")?;
    let status = response.status();
    if status.is_redirection() {
        return Err("redirect");
    }
    if !status.is_success() {
        return Err("status");
    }
    let kind = response
        .headers()
        .get(reqwest::header::CONTENT_TYPE)
        .and_then(|v| v.to_str().ok())
        .unwrap_or("");
    if !accepted(kind, css) {
        return Err("type");
    }
    if response.content_length().is_some_and(|n| n > RESOURCE_LIMIT as u64) {
        return Err("size");
    }
    bounded(response, RESOURCE_LIMIT)
}

// ---- Offline cache: <root>/theme-cache/<account id>.json -------------------

#[derive(Serialize, Deserialize)]
struct Cached {
    site: String,
    css: String,
    saved: u64,
    sheets: u32,
}

fn cache_file(root: &Path, id: &str) -> Result<PathBuf> {
    if id.is_empty() || id.len() > 64 || !id.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') {
        return Err("account");
    }
    Ok(root.join(CACHE_DIR).join(format!("{id}.json")))
}

fn public(c: &Cached) -> Value {
    json!({"css": c.css, "saved": c.saved, "sheets": c.sheets})
}

/// Cached CSS for the account, or `None` when absent, unreadable or saved
/// for a different site address (the account's site was changed).
fn cache_read(root: &Path, id: &str, site: &str) -> Result<Option<Value>> {
    let path = cache_file(root, id)?;
    let Ok(text) = std::fs::read_to_string(&path) else {
        return Ok(None);
    };
    match serde_json::from_str::<Cached>(&text) {
        Ok(c) if c.site == site && c.css.len() <= CACHE_LIMIT => Ok(Some(public(&c))),
        _ => Ok(None),
    }
}

fn cache_write(root: &Path, id: &str, site: &str, css: String, sheets: u32, saved: u64) -> Result<Value> {
    let path = cache_file(root, id)?;
    if css.len() > CACHE_LIMIT {
        return Err("size");
    }
    let entry = Cached { site: site.to_owned(), css, saved, sheets };
    let dir = path.parent().ok_or("disk")?;
    std::fs::create_dir_all(dir).map_err(|_| "disk")?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "disk")?;
    let bytes = serde_json::to_vec(&entry).map_err(|_| "disk")?;
    std::io::Write::write_all(&mut tmp, &bytes).map_err(|_| "disk")?;
    tmp.persist(&path).map_err(|_| "disk")?;
    Ok(public(&entry))
}

fn cache_clear(root: &Path, id: &str) -> Result<()> {
    match std::fs::remove_file(cache_file(root, id)?) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("disk"),
    }
}

fn now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

/// The account's saved site address; secrets are never read.
fn site_of(root: &Path, account_id: &str) -> Result<String> {
    let settings = crate::accounts::settings_for(root, account_id)?;
    settings["site"].as_str().filter(|s| !s.is_empty()).map(str::to_owned).ok_or("account")
}

// ---- Tauri commands ---------------------------------------------------------

/// `invoke('theme_resource',{accountId,href?})`: the public homepage (no
/// `href`) or one same-origin stylesheet. Errors: `account`, `url`,
/// `network`, `redirect`, `status`, `type`, `size`.
#[tauri::command]
pub async fn theme_resource(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    href: Option<String>,
) -> Result<String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let site = site_of(&root, &account_id)?;
        let css = href.is_some();
        fetch(target(&site, href.as_deref())?, css)
    })
    .await
    .map_err(|_| "network")?
}

/// `invoke('theme_cache',{accountId})` → `{css,saved,sheets}` or `null`.
#[tauri::command]
pub async fn theme_cache(dir: tauri::State<'_, crate::Directory>, account_id: String) -> Result<Option<Value>> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || cache_read(&root, &account_id, &site_of(&root, &account_id)?))
        .await
        .map_err(|_| "disk")?
}

/// `invoke('theme_cache_save',{accountId,css,sheets})` → `{css,saved,sheets}`.
#[tauri::command]
pub async fn theme_cache_save(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    css: String,
    sheets: u32,
) -> Result<Value> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let site = site_of(&root, &account_id)?;
        cache_write(&root, &account_id, &site, css, sheets, now())
    })
    .await
    .map_err(|_| "disk")?
}

/// `invoke('theme_cache_clear',{accountId})`.
#[tauri::command]
pub async fn theme_cache_clear(dir: tauri::State<'_, crate::Directory>, account_id: String) -> Result<()> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || cache_clear(&root, &account_id))
        .await
        .map_err(|_| "disk")?
}

#[cfg(test)]
#[path = "theme_tests.rs"]
mod tests;
