//! Read-only WordPress REST reader for Writer's offline post library.
//! Writer 離線文章中心使用的唯讀 WordPress REST 讀取器。
//!
//! * Only `GET` requests are ever sent. Nothing here creates, publishes, updates or deletes
//!   content, so there is nothing to retry and no local draft can be overwritten.
//!   只送出 `GET`；不建立、發佈、更新或刪除任何內容，因此沒有寫入重試，也不會覆蓋本機草稿。
//! * HTTPS only (TLS 1.2+), the configured origin only, redirects are refused, no cookies.
//!   僅限 HTTPS（TLS 1.2 以上）、僅限設定的同源位址、拒絕轉址、不使用 Cookie。
//! * Credentials are never placed in errors or debug output and are wiped on drop.
//!   憑證不會出現在錯誤或除錯輸出中，釋放時清除。
//!
//! The pure Rust API ([`Reader`], [`Cancel`], [`PostPage`]) has no platform-specific code and can be
//! reused by an x64 host. The C ABI in [`ffi`] wraps it with the shared `olw-bridge` buffers.
//! 純 Rust 介面不含平台相關程式碼，可供 x64 主機重用；[`ffi`] 以共用的 `olw-bridge` 緩衝區包裝。

mod address;
pub mod ffi;

pub use address::RestRoot;

use reqwest::{
    blocking::{Client, Response},
    header::{HeaderMap, ACCEPT},
    redirect::Policy,
    tls, Url,
};
use serde::{Deserialize, Deserializer, Serialize};
use serde_json::Value;
use std::{
    collections::HashSet,
    fmt,
    io::{self, Read},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    time::Duration,
};

/// Items per post page. Matches `WordPressRestClient.FetchRestPage` and the library dialog.
pub const POSTS_PER_PAGE: u32 = 50;
/// Upper bound for a requested page number.
pub const MAX_PAGE: u32 = 100_000;
const TERMS_PER_REQUEST: usize = 100;
const MAX_RESPONSE_BYTES: usize = 32 * 1024 * 1024;
const MAX_ERROR_BYTES: usize = 64 * 1024;
const REQUEST_TIMEOUT: Duration = Duration::from_secs(30);
const CONNECT_TIMEOUT: Duration = Duration::from_secs(12);

/// Domain failures. The numeric value is the positive status code returned through the C ABI.
/// 領域錯誤；數值即 C ABI 回傳的正數狀態碼。
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
#[repr(i32)]
pub enum Error {
    /// Malformed request (bad JSON, page number or missing credentials). 請求格式錯誤。
    Request = 1,
    /// Address is not an HTTPS REST root on a single origin. 位址不是同源 HTTPS REST 根位址。
    Address = 2,
    /// Connection failed or ended before a complete response. 連線失敗或回應不完整。
    Network = 3,
    /// The HTTPS connection could not be trusted. HTTPS 連線無法信任。
    Tls = 4,
    /// The request timed out. 請求逾時。
    Timeout = 5,
    /// HTTP 401: credentials rejected. 憑證遭拒。
    Auth = 6,
    /// HTTP 403: not permitted. 權限不足。
    Forbidden = 7,
    /// HTTP 404: REST route missing. 找不到 REST 路由。
    NotFound = 8,
    /// HTTP 3xx: redirects are never followed. 拒絕轉址。
    Redirect = 9,
    /// HTTP 429: rate limited. 請求過於頻繁。
    RateLimited = 10,
    /// Any other HTTP failure. 其他 HTTP 錯誤。
    Http = 11,
    /// Response was not the expected JSON. 回應不是預期的 JSON。
    Response = 12,
    /// Response exceeded the size limit. 回應超過大小上限。
    TooLarge = 13,
    /// Cancelled by the caller. 已由呼叫端取消。
    Cancelled = 14,
}

impl Error {
    pub fn code(self) -> i32 {
        self as i32
    }

    pub fn from_code(code: i32) -> Option<Error> {
        use Error::*;
        [Request, Address, Network, Tls, Timeout, Auth, Forbidden, NotFound, Redirect, RateLimited, Http, Response, TooLarge, Cancelled]
            .into_iter()
            .find(|e| e.code() == code)
    }
}

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        // Fixed text only: never echo URLs, headers or server bodies that could carry secrets.
        let text = match self {
            Error::Request => "invalid request / 請求格式錯誤",
            Error::Address => "invalid WordPress HTTPS address / WordPress HTTPS 位址無效",
            Error::Network => "connection failed / 連線失敗",
            Error::Tls => "untrusted HTTPS connection / HTTPS 連線無法信任",
            Error::Timeout => "request timed out / 請求逾時",
            Error::Auth => "credentials rejected / 帳號或應用程式密碼遭拒",
            Error::Forbidden => "permission denied / 權限不足",
            Error::NotFound => "REST route not found / 找不到 REST 路由",
            Error::Redirect => "redirect refused / 拒絕轉址",
            Error::RateLimited => "rate limited / 請求過於頻繁",
            Error::Http => "HTTP request failed / HTTP 請求失敗",
            Error::Response => "invalid response / 回應格式錯誤",
            Error::TooLarge => "response too large / 回應過大",
            Error::Cancelled => "cancelled / 已取消",
        };
        f.write_str(text)
    }
}

impl std::error::Error for Error {}

/// A password that is wiped when dropped and never printed. 釋放時清除且不會被列印的密碼。
#[derive(Default)]
pub struct Secret(String);

impl Secret {
    pub fn new(value: impl Into<String>) -> Self {
        Secret(value.into())
    }

    fn expose(&self) -> &str {
        &self.0
    }
}

impl Drop for Secret {
    fn drop(&mut self) {
        // SAFETY: zero bytes are valid UTF-8 and the string is dropped right after.
        unsafe { self.0.as_mut_vec().iter_mut().for_each(|b| *b = 0) };
    }
}

impl fmt::Debug for Secret {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str("Secret(***)")
    }
}

impl<'de> Deserialize<'de> for Secret {
    fn deserialize<D: Deserializer<'de>>(deserializer: D) -> Result<Self, D::Error> {
        String::deserialize(deserializer).map(Secret)
    }
}

/// A WordPress account using an application password. 使用應用程式密碼的 WordPress 帳號。
#[derive(Debug)]
pub struct Account {
    pub root: String,
    pub username: String,
    pub password: Secret,
}

/// Shared cancellation flag, checked before every request and while reading each response.
/// 共用取消旗標；每次請求前與讀取回應時都會檢查。
#[derive(Clone, Debug, Default)]
pub struct Cancel(Arc<AtomicBool>);

impl Cancel {
    pub fn new() -> Self {
        Self::default()
    }

    pub fn cancel(&self) {
        self.0.store(true, Ordering::SeqCst);
    }

    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::SeqCst)
    }

    fn check(&self) -> Result<(), Error> {
        if self.is_cancelled() {
            Err(Error::Cancelled)
        } else {
            Ok(())
        }
    }
}

/// One page of posts plus the category and tag objects they reference.
/// Items are passed through unchanged so the C# client can compute the same revision (ETag).
/// 一頁文章及其引用的分類與標籤；項目原樣傳回，讓 C# 算出相同的版本（ETag）。
#[derive(Debug, Serialize, Deserialize, PartialEq)]
pub struct PostPage {
    pub page: u32,
    pub per_page: u32,
    /// False when WordPress refused `context=edit` and the page was read with `context=view`.
    pub editable: bool,
    pub items: Vec<Value>,
    pub categories: Vec<Value>,
    pub tags: Vec<Value>,
    pub total_pages: Option<u32>,
    pub has_more: bool,
}

/// Result of [`Reader::sync_posts`].
#[derive(Debug, Default, Serialize, PartialEq, Eq)]
pub struct SyncSummary {
    pub pages: u32,
    pub items: u64,
    /// The next page to read, or `None` when the last page was reached.
    pub next_page: Option<u32>,
}

struct Failure {
    error: Error,
    code: Option<String>,
}

impl From<Error> for Failure {
    fn from(error: Error) -> Self {
        Failure { error, code: None }
    }
}

/// Read-only WordPress REST reader. 唯讀 WordPress REST 讀取器。
pub struct Reader {
    client: Client,
    root: RestRoot,
    username: String,
    password: Secret,
    cancel: Cancel,
}

impl fmt::Debug for Reader {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.debug_struct("Reader").field("root", &self.root).finish_non_exhaustive()
    }
}

impl Reader {
    /// Validates the account without contacting the site. 驗證帳號設定，不連線。
    pub fn new(account: Account, cancel: Cancel) -> Result<Self, Error> {
        let Account { root, username, password } = account;
        let root = RestRoot::parse(&root)?;
        // Application passwords are displayed in groups separated by spaces.
        let password = Secret::new(password.expose().replace(' ', ""));
        if username.is_empty()
            || username.contains(':')
            || username.chars().any(char::is_control)
            || password.expose().is_empty()
            || password.expose().chars().any(char::is_control)
        {
            return Err(Error::Request);
        }
        let builder = Client::builder()
            .redirect(Policy::none())
            .referer(false)
            .https_only(!cfg!(test))
            .min_tls_version(tls::Version::TLS_1_2)
            .timeout(REQUEST_TIMEOUT)
            .connect_timeout(CONNECT_TIMEOUT)
            .pool_max_idle_per_host(0);
        let builder = if cfg!(test) { builder.no_proxy() } else { builder };
        let client = builder.build().map_err(|_| Error::Network)?;
        Ok(Reader { client, root, username, password, cancel })
    }

    /// Reads one page of posts (`context=edit`, falling back to `context=view` on HTTP 401,
    /// as the C# client does) and the categories and tags it references.
    /// 讀取一頁文章；如同 C# 用戶端，HTTP 401 時改用 `context=view`。
    pub fn fetch_posts_page(&self, page: u32) -> Result<PostPage, Error> {
        if page == 0 || page > MAX_PAGE {
            return Err(Error::Request);
        }
        let per_page = POSTS_PER_PAGE;
        let (editable, (items, total_pages)) =
            match self.collection("posts", "context=edit&status=any", page, per_page as usize) {
                Ok(result) => (true, result),
                Err(f) if f.error == Error::Auth => {
                    (false, self.collection("posts", "context=view", page, per_page as usize).map_err(|f| f.error)?)
                }
                Err(f) => return Err(f.error),
            };
        let categories = self.terms("categories", &term_ids(&items, "categories")?)?;
        let tags = self.terms("tags", &term_ids(&items, "tags")?)?;
        let has_more = match total_pages {
            Some(total) => page < total,
            None => items.len() >= per_page as usize,
        };
        Ok(PostPage { page, per_page, editable, items, categories, tags, total_pages, has_more })
    }

    /// Reads up to `max_pages` pages starting at `first_page`, handing each page to `on_page`
    /// as soon as it arrives. Stops at the last page, when `on_page` returns false, or on the
    /// first error. Pages already delivered stay delivered; nothing is retried.
    /// 從 `first_page` 起逐頁讀取，每頁到達即交給 `on_page`；遇錯即停，不重試。
    pub fn sync_posts(
        &self,
        first_page: u32,
        max_pages: u32,
        mut on_page: impl FnMut(&PostPage) -> bool,
    ) -> Result<SyncSummary, Error> {
        let mut summary = SyncSummary { pages: 0, items: 0, next_page: Some(first_page) };
        for offset in 0..max_pages {
            let page = first_page.checked_add(offset).ok_or(Error::Request)?;
            self.cancel.check()?;
            let result = self.fetch_posts_page(page)?;
            summary.pages += 1;
            summary.items += result.items.len() as u64;
            summary.next_page = if result.has_more { Some(page + 1) } else { None };
            if !on_page(&result) || !result.has_more {
                break;
            }
        }
        Ok(summary)
    }

    fn collection(&self, name: &str, query: &str, page: u32, per_page: usize) -> Result<(Vec<Value>, Option<u32>), Failure> {
        let url = self.root.resource(name, &format!("{query}&per_page={per_page}&page={page}"))?;
        match self.get(url) {
            Ok((Value::Array(items), headers)) => {
                if items.iter().any(|item| !item.is_object()) {
                    return Err(Error::Response.into());
                }
                let total = headers
                    .get("x-wp-totalpages")
                    .and_then(|v| v.to_str().ok())
                    .and_then(|v| v.trim().parse::<u32>().ok());
                Ok((items, total))
            }
            Ok(_) => Err(Error::Response.into()),
            // WordPress reports a page past the end as an error instead of an empty list.
            Err(f) if page > 1
                && matches!(f.code.as_deref(), Some("rest_post_invalid_page_number" | "rest_term_invalid_page_number")) =>
            {
                Ok((Vec::new(), Some(page - 1)))
            }
            Err(f) => Err(f),
        }
    }

    fn terms(&self, taxonomy: &str, ids: &[u64]) -> Result<Vec<Value>, Error> {
        let mut seen = HashSet::new();
        let mut terms = Vec::new();
        for chunk in ids.chunks(TERMS_PER_REQUEST) {
            let include = chunk.iter().map(u64::to_string).collect::<Vec<_>>().join(",");
            let (items, _) = self
                .collection(taxonomy, &format!("context=view&include={include}"), 1, chunk.len())
                .map_err(|f| f.error)?;
            for item in items {
                let id = item["id"].as_u64().filter(|id| *id > 0).ok_or(Error::Response)?;
                if seen.insert(id) {
                    terms.push(item);
                }
            }
        }
        Ok(terms)
    }

    fn get(&self, url: Url) -> Result<(Value, HeaderMap), Failure> {
        self.cancel.check()?;
        let response = self
            .client
            .get(url)
            .basic_auth(&self.username, Some(self.password.expose()))
            .header(ACCEPT, "application/json")
            .send()
            .map_err(|e| transport_error(&e))?;
        self.cancel.check()?;
        let status = response.status().as_u16();
        if (300..400).contains(&status) {
            return Err(Error::Redirect.into());
        }
        if !(200..300).contains(&status) {
            let code = read_body(response, MAX_ERROR_BYTES, &self.cancel)
                .ok()
                .and_then(|body| serde_json::from_slice::<Value>(&body).ok())
                .and_then(|value| value.get("code").and_then(Value::as_str).filter(|c| valid_error_code(c)).map(str::to_owned));
            let error = match status {
                401 => Error::Auth,
                403 => Error::Forbidden,
                404 => Error::NotFound,
                429 => Error::RateLimited,
                _ => Error::Http,
            };
            return Err(Failure { error, code });
        }
        let headers = response.headers().clone();
        if status == 204 {
            return Ok((Value::Null, headers));
        }
        let body = read_body(response, MAX_RESPONSE_BYTES, &self.cancel)?;
        let value = serde_json::from_slice(&body).map_err(|_| Error::Response)?;
        Ok((value, headers))
    }
}

fn term_ids(items: &[Value], key: &str) -> Result<Vec<u64>, Error> {
    let mut seen = HashSet::new();
    let mut ids = Vec::new();
    for item in items {
        match item.get(key) {
            None | Some(Value::Null) => {}
            Some(Value::Array(values)) => {
                for value in values {
                    let id = value.as_u64().ok_or(Error::Response)?;
                    if id > 0 && id <= i32::MAX as u64 && seen.insert(id) {
                        ids.push(id);
                    }
                }
            }
            Some(_) => return Err(Error::Response),
        }
    }
    Ok(ids)
}

fn valid_error_code(code: &str) -> bool {
    !code.is_empty() && code.len() <= 96 && code.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_' || b == b'-')
}

fn read_body(mut response: Response, limit: usize, cancel: &Cancel) -> Result<Vec<u8>, Error> {
    if response.content_length().is_some_and(|length| length > limit as u64) {
        return Err(Error::TooLarge);
    }
    let mut body = Vec::new();
    let mut buffer = [0u8; 16 * 1024];
    loop {
        cancel.check()?;
        let read = match response.read(&mut buffer) {
            Ok(read) => read,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) if e.kind() == io::ErrorKind::TimedOut => return Err(Error::Timeout),
            Err(e) => return Err(io_error(&e)),
        };
        if read == 0 {
            return Ok(body);
        }
        if body.len() + read > limit {
            return Err(Error::TooLarge);
        }
        body.extend_from_slice(&buffer[..read]);
    }
}

fn io_error(error: &io::Error) -> Error {
    match error.get_ref() {
        Some(inner) => classify(inner),
        None => Error::Network,
    }
}

fn transport_error(error: &reqwest::Error) -> Error {
    if error.is_timeout() {
        return Error::Timeout;
    }
    if error.is_redirect() {
        return Error::Redirect;
    }
    match std::error::Error::source(error) {
        Some(inner) => classify(inner),
        None => Error::Network,
    }
}

/// Walks an error chain without formatting it, so no URL or header text is ever copied.
fn classify(error: &(dyn std::error::Error + 'static)) -> Error {
    let mut source = Some(error);
    while let Some(e) = source {
        if e.downcast_ref::<native_tls::Error>().is_some() {
            return Error::Tls;
        }
        if let Some(r) = e.downcast_ref::<reqwest::Error>() {
            if r.is_timeout() {
                return Error::Timeout;
            }
        }
        if let Some(io) = e.downcast_ref::<io::Error>() {
            if io.kind() == io::ErrorKind::TimedOut {
                return Error::Timeout;
            }
            if io.get_ref().is_some_and(|inner| inner.downcast_ref::<native_tls::Error>().is_some()) {
                return Error::Tls;
            }
        }
        source = e.source();
    }
    Error::Network
}

#[cfg(test)]
mod tests;
