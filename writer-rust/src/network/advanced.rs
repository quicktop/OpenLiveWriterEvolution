//! Advanced WordPress post fields for `publish` and two read-only helpers.
//!
//! * [`Options`] (`job.options`): categories, tags, author, slug, excerpt,
//!   visibility (public / private / password), scheduled date and featured
//!   media. Every field is optional; only fields that are present are sent, so
//!   an update never clears a value the user did not touch. Category and tag
//!   *names* are looked up and, only if missing, created right before the post
//!   write (after the user confirmed publishing).
//! * `publish_options({settings, accountId, id?})`: categories, tags, authors,
//!   the current user and, for a linked draft, the remote post's current
//!   values. GET only.
//! * `media_library({settings, accountId, page?, search?})`: one page of the
//!   media library with small thumbnails as data URLs (the window's CSP blocks
//!   remote images). GET only; thumbnails are fetched without credentials.
//!   Pass `previewId` instead of a page to fetch one bounded original image.
//!
//! 進階發布欄位：分類、標籤、作者、代稱、摘要、可見度、排程與精選圖片。
//! 只送出使用者有設定的欄位；分類／標籤名稱在確認發布後才查詢或建立。
//! 另提供唯讀的「發布選項」與「媒體庫」查詢，不寫入任何資料。
use super::{endpoint, resolve, response, state, validate, Result, Settings, Wp};
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::{blocking::Client, redirect::Policy, Method, Url};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::{io::Read, path::Path, time::Duration};

/// A category or tag: an existing term id, or a name to find or create.
#[derive(Clone, Debug, PartialEq, Deserialize)]
#[serde(untagged)]
pub enum Term {
    Id(u64),
    Name(String),
    Category { name: String, parent: u64 },
}

#[derive(Default, Debug, Deserialize)]
#[serde(default, rename_all = "camelCase")]
pub struct Options {
    pub categories: Option<Vec<Term>>,
    pub tags: Option<Vec<Term>>,
    pub author: Option<u64>,
    pub slug: Option<String>,
    pub excerpt: Option<String>,
    /// `public`, `private` or `password`.
    pub visibility: Option<String>,
    pub password: Option<String>,
    /// UTC `YYYY-MM-DDTHH:MM:SS`; a future date with `live` schedules the post.
    pub date: Option<String>,
    /// Media id; `0` removes the featured image.
    pub featured: Option<u64>,
}

fn controls(s: &str, lines: bool) -> bool {
    s.chars()
        .any(|c| c.is_control() && !(lines && matches!(c, '\n' | '\r' | '\t')))
}
/// Strict UTC `YYYY-MM-DDTHH:MM:SS` (seconds optional in input, normalised by the UI).
pub(crate) fn valid_date(s: &str) -> bool {
    let b = s.as_bytes();
    if b.len() != 19
        || b[4] != b'-'
        || b[7] != b'-'
        || b[10] != b'T'
        || b[13] != b':'
        || b[16] != b':'
    {
        return false;
    }
    let n = |r: std::ops::Range<usize>| {
        s.get(r)
            .filter(|p| p.bytes().all(|c| c.is_ascii_digit()))
            .and_then(|p| p.parse::<u32>().ok())
    };
    matches!(
        (n(0..4), n(5..7), n(8..10), n(11..13), n(14..16), n(17..19)),
        (Some(1970..=9999), Some(1..=12), Some(1..=31), Some(0..=23), Some(0..=59), Some(0..=59))
    )
}
/// Current UTC time as `YYYY-MM-DDTHH:MM:SS`.
pub(crate) fn now_gmt() -> String {
    let secs = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0);
    gmt(secs)
}
pub(crate) fn gmt(secs: u64) -> String {
    let (days, rem) = ((secs / 86_400) as i64, secs % 86_400);
    // Howard Hinnant's civil_from_days.
    let z = days + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z - era * 146_097;
    let yoe = (doe - doe / 1460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let d = doy - (153 * mp + 2) / 5 + 1;
    let m = if mp < 10 { mp + 3 } else { mp - 9 };
    let y = yoe + era * 400 + i64::from(m <= 2);
    format!(
        "{y:04}-{m:02}-{d:02}T{:02}:{:02}:{:02}",
        rem / 3600,
        rem / 60 % 60,
        rem % 60
    )
}
fn names(terms: &Option<Vec<Term>>) -> impl Iterator<Item = &str> {
    terms.iter().flatten().filter_map(|t| match t {
        Term::Name(n) | Term::Category { name: n, .. } => Some(n.as_str()),
        Term::Id(_) => None,
    })
}

impl Options {
    /// Local validation; runs before any lock, file or network access.
    pub fn check(&self) -> Result<()> {
        if self.tags.iter().flatten().any(|t| matches!(t, Term::Category { .. })) {
            return Err("options");
        }
        for list in [&self.categories, &self.tags] {
            if list.as_ref().is_some_and(|l| l.len() > 100) {
                return Err("options");
            }
            if list.iter().flatten().any(|t| *t == Term::Id(0)) {
                return Err("options");
            }
        }
        for n in names(&self.categories).chain(names(&self.tags)) {
            if n.trim().is_empty() || n.chars().count() > 200 || controls(n, false) {
                return Err("options");
            }
        }
        if self.author == Some(0) {
            return Err("options");
        }
        if let Some(s) = &self.slug {
            if s.chars().count() > 200 || controls(s, false) || s.contains(['/', '?', '#']) {
                return Err("options");
            }
        }
        if let Some(e) = &self.excerpt {
            if e.len() > 64 * 1024 || controls(e, true) {
                return Err("options");
            }
        }
        match self.visibility.as_deref() {
            None | Some("public" | "private") => {}
            Some("password") => {
                let p = self.password.as_deref().unwrap_or("");
                if p.is_empty() || p.chars().count() > 255 || controls(p, false) {
                    return Err("password");
                }
            }
            Some(_) => return Err("options"),
        }
        if let Some(d) = self.date.as_deref().filter(|d| !d.is_empty()) {
            if !valid_date(d) {
                return Err("date");
            }
        }
        Ok(())
    }
    /// REST `status` for this publish. `now` is [`now_gmt`].
    pub fn status(&self, live: bool, now: &str) -> &'static str {
        if !live {
            "draft"
        } else if self.visibility.as_deref() == Some("private") {
            "private"
        } else if self.date.as_deref().is_some_and(|d| !d.is_empty() && d > now) {
            "future"
        } else {
            "publish"
        }
    }
    /// Resolve category and tag names to ids, creating missing terms.
    /// Returns `None` for a list the job did not include.
    pub(crate) fn terms(&self, wp: &Wp) -> Result<(Option<Vec<u64>>, Option<Vec<u64>>)> {
        Ok((
            self.categories
                .as_ref()
                .map(|l| ids(wp, "categories", l))
                .transpose()?,
            self.tags
                .as_ref()
                .map(|l| ids(wp, "tags", l))
                .transpose()?,
        ))
    }
    /// Add the present fields to the post payload.
    pub fn fill(&self, body: &mut Value, categories: Option<Vec<u64>>, tags: Option<Vec<u64>>) {
        let o = body.as_object_mut().expect("post payload object");
        if let Some(v) = categories {
            o.insert("categories".into(), json!(v));
        }
        if let Some(v) = tags {
            o.insert("tags".into(), json!(v));
        }
        if let Some(v) = self.author {
            o.insert("author".into(), json!(v));
        }
        if let Some(v) = &self.slug {
            o.insert("slug".into(), json!(v.trim()));
        }
        if let Some(v) = &self.excerpt {
            o.insert("excerpt".into(), json!(v));
        }
        if let Some(v) = self.visibility.as_deref() {
            let p = if v == "password" {
                self.password.as_deref().unwrap_or("")
            } else {
                ""
            };
            o.insert("password".into(), json!(p));
        }
        if let Some(v) = &self.date {
            // An empty date clears a schedule: WordPress then uses "now".
            o.insert("date_gmt".into(), if v.is_empty() { Value::Null } else { json!(v) });
        }
        if let Some(v) = self.featured {
            o.insert("featured_media".into(), json!(v));
        }
    }
}

/// Decode the few entities WordPress uses in rendered term names.
fn plain(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#039;", "'")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}
fn ids(wp: &Wp, kind: &str, terms: &[Term]) -> Result<Vec<u64>> {
    let mut out: Vec<u64> = Vec::new();
    for t in terms {
        let id = match t {
            Term::Id(id) => *id,
            Term::Name(n) => find_or_create(wp, kind, n.trim(), None)?,
            Term::Category { name, parent } => find_or_create(wp, kind, name.trim(), Some(*parent))?,
        };
        if !out.contains(&id) {
            out.push(id);
        }
    }
    Ok(out)
}
fn find_or_create(wp: &Wp, kind: &str, name: &str, parent: Option<u64>) -> Result<u64> {
    let mut body = json!({"name": name});
    let mut url = wp.url(kind, &[("search", name), ("per_page", "100")])?;
    if let Some(id) = parent {
        url.query_pairs_mut().append_pair("parent", &id.to_string()).append_pair("_fields", "id,name,parent");
        body["parent"] = json!(id);
    } else {
        url.query_pairs_mut().append_pair("_fields", "id,name");
    }
    let matches = |t: &Value| parent.is_none_or(|id| t["parent"].as_u64() == Some(id));
    let found = response(wp.send(Method::GET, url).send().map_err(|_| "network")?)?;
    let wanted = name.to_lowercase();
    if let Some(id) = found.as_array().into_iter().flatten().find_map(|t| {
        if !matches(t) { return None; }
        t["name"]
            .as_str()
            .filter(|n| plain(n).to_lowercase() == wanted)
            .and(t["id"].as_u64())
    }) {
        return Ok(id);
    }
    let r = wp
        .request(Method::POST, kind)
        .json(&body)
        .send()
        .map_err(|_| "network")?;
    let code = r.status().as_u16();
    if code == 400 {
        // Created concurrently, or a differently normalised duplicate.
        let v: Value = serde_json::from_reader(r.take(1024 * 1024)).map_err(|_| "terms")?;
        if v["code"] == "term_exists" {
            let id = v["data"]["term_id"].as_u64().filter(|id| *id > 0).ok_or("terms")?;
            if parent.is_some() {
                let existing = response(wp.request(Method::GET, &format!("categories/{id}"))
                    .send().map_err(|_| "network")?)?;
                if !matches(&existing) || existing["id"].as_u64() != Some(id)
                    || !existing["name"].as_str().is_some_and(|n| plain(n).to_lowercase() == wanted)
                {
                    return Err("terms");
                }
            }
            return Ok(id);
        }
        return Err("terms");
    }
    if code == 401 {
        return Err("terms");
    }
    if code == 403 {
        return Err(super::denied(r, "terms"));
    }
    let created = response(r)?;
    if !matches(&created) { return Err("terms"); }
    created["id"].as_u64().filter(|v| *v > 0).ok_or("terms")
}

/// GET one page, returning the body and `X-WP-TotalPages`.
fn page(wp: &Wp, url: Url) -> Result<(Value, u32)> {
    let r = wp.send(Method::GET, url).send().map_err(|_| "network")?;
    let pages = r
        .headers()
        .get("x-wp-totalpages")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse().ok())
        .unwrap_or(1);
    Ok((response(r)?, pages))
}
fn list(wp: &Wp, kind: &str, query: &[(&str, &str)], max: u32) -> Result<Vec<Value>> {
    let mut out = vec![];
    let mut n = 1;
    loop {
        let p = n.to_string();
        let mut q = vec![("per_page", "100"), ("page", p.as_str())];
        q.extend_from_slice(query);
        let (v, pages) = page(wp, wp.url(kind, &q)?)?;
        out.extend(v.as_array().ok_or("response")?.iter().cloned());
        if n >= pages.min(max) {
            return Ok(out);
        }
        n += 1;
    }
}
fn pick(items: Vec<Value>, keys: &[&str]) -> Vec<Value> {
    items
        .into_iter()
        .filter(|v| v["id"].as_u64().is_some())
        .map(|v| {
            let mut m = Map::new();
            for k in keys {
                let x = &v[*k];
                m.insert((*k).into(), if x.is_string() { json!(plain(x.as_str().unwrap())) } else { x.clone() });
            }
            Value::Object(m)
        })
        .collect()
}

/// Read-only data for the advanced publish form.
pub fn options(root: &Path, account: Option<&str>, raw: Value, id: Option<&str>) -> Result<Value> {
    let c = resolve(root, account, raw)?;
    let site = validate(&c)?;
    let wp = Wp::new(&c, &site)?;
    let me = response(
        wp.request(Method::GET, "users/me?context=edit&_fields=id,name")
            .send()
            .map_err(|_| "network")?,
    )?;
    if me["id"].as_u64().is_none() {
        return Err("response");
    }
    let categories = list(&wp, "categories", &[("orderby", "name"), ("_fields", "id,name,parent")], 10)?;
    let tags = list(&wp, "tags", &[("orderby", "count"), ("order", "desc"), ("_fields", "id,name")], 5)?;
    // Listing authors needs extra rights on some sites; fall back to the current user.
    let authors = list(&wp, "users", &[("who", "authors"), ("_fields", "id,name")], 3)
        .unwrap_or_else(|_| vec![me.clone()]);
    let mut post = Value::Null;
    if let Some(id) = id.filter(|v| !v.is_empty()) {
        let s = state(root, id)?;
        if s.post != 0 && !s.pending && s.site == site.as_str() {
            let kind = super::content_kind(&s);
            let base = super::content_base(&c, &s, kind)?;
            let route = super::item_route(&base, s.post);
            let p = response(
                wp.request(Method::GET, &format!("{route}?context=edit"))
                    .send()
                    .map_err(|_| "network")?,
            )?;
            if !super::matches_item(&p, kind, s.post) {
                return Err("response");
            }
            post = json!({
                "id": p["id"], "status": p["status"], "categories": p["categories"],
                "tags": p["tags"], "author": p["author"], "slug": p["slug"],
                "link": super::public_link(&p), "permalinkTemplate": p["permalink_template"],
                "excerpt": p["excerpt"]["raw"], "password": p["password"],
                "date": p["date_gmt"], "featured": p["featured_media"],
                "seo": super::sync::seo_defaults(&p["meta"]),
            });
        }
    }
    Ok(json!({
        "me": {"id": me["id"], "name": me["name"]},
        "categories": pick(categories, &["id", "name", "parent"]),
        "tags": pick(tags, &["id", "name"]),
        "authors": pick(authors, &["id", "name"]),
        "post": post,
    }))
}

const THUMB_MAX: u64 = 512 * 1024;
/// Credential-free fetch of one thumbnail as a data URL; `None` on any problem.
const PREVIEW_MAX: u64 = 12 * 1024 * 1024;

fn image_data(http: &Client, raw: &str, max: u64) -> Option<String> {
    let url = endpoint_file(raw)?;
    let r = http.get(url).send().ok()?;
    image_response(r, max)
}

fn image_response(r: reqwest::blocking::Response, max: u64) -> Option<String> {
    if r.status().as_u16() != 200 || r.content_length().is_some_and(|n| n > max) {
        return None;
    }
    let mut bytes = vec![];
    r.take(max + 1).read_to_end(&mut bytes).ok()?;
    if bytes.len() as u64 > max {
        return None;
    }
    image_uri(&bytes)
}

pub(super) fn image_uri(bytes: &[u8]) -> Option<String> {
    let mime = match bytes {
        [0x89, b'P', b'N', b'G', ..] => "image/png",
        [0xff, 0xd8, 0xff, ..] => "image/jpeg",
        b if b.starts_with(b"GIF8") => "image/gif",
        b if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") => "image/webp",
        b if b.get(4..12)==Some(b"ftypavif") => "image/avif",
        _ => return None,
    };
    Some(format!("data:{mime};base64,{}", STANDARD.encode(bytes)))
}
/// Same rules as `endpoint` (HTTPS, no credentials) but for a file URL.
fn endpoint_file(raw: &str) -> Option<Url> {
    let url = Url::parse(raw).ok()?;
    let mut base = url.clone();
    base.set_path("/");
    base.set_query(None);
    endpoint(base.as_str()).ok()?;
    (url.fragment().is_none()).then_some(url)
}
fn media_http() -> Result<Client> {
    Client::builder()
        .user_agent(super::USER_AGENT)
        .redirect(Policy::none())
        .timeout(Duration::from_secs(20))
        .connect_timeout(Duration::from_secs(8))
        .build()
        .map_err(|_| "network")
}

fn media_preview(root: &Path, account: Option<&str>, raw: Value, id: u64) -> Result<Value> {
    if id == 0 {
        return Err("media");
    }
    let c: Settings = resolve(root, account, raw)?;
    let wp = Wp::new(&c, &validate(&c)?)?;
    let (item, _) = page(
        &wp,
        wp.url(&format!("media/{id}"), &[("_fields", "id,source_url,media_type")])?,
    )?;
    if item["id"].as_u64() != Some(id) || item["media_type"].as_str() != Some("image") {
        return Err("media");
    }
    let url = item["source_url"].as_str().ok_or("media")?;
    let image = image_data(&media_http()?, url, PREVIEW_MAX).ok_or("image")?;
    Ok(json!({"image": image}))
}

/// One page (20 items) of image attachments with thumbnails.
pub fn media(
    root: &Path,
    account: Option<&str>,
    raw: Value,
    page_no: u32,
    search: &str,
) -> Result<Value> {
    let c: Settings = resolve(root, account, raw)?;
    let site = validate(&c)?;
    let wp = Wp::new(&c, &site)?;
    let p = page_no.clamp(1, 1000).to_string();
    let mut q = vec![
        ("media_type", "image"),
        ("per_page", "20"),
        ("page", p.as_str()),
        ("_fields", "id,title,source_url,alt_text,media_details,mime_type"),
    ];
    let search = search.trim();
    if !search.is_empty() {
        if search.chars().count() > 200 || controls(search, false) {
            return Err("options");
        }
        q.push(("search", search));
    }
    let (v, pages) = page(&wp, wp.url("media", &q)?)?;
    let plain_client = media_http()?;
    let items: Vec<Value> = v
        .as_array()
        .ok_or("response")?
        .iter()
        .filter_map(|m| {
            let id = m["id"].as_u64()?;
            let source = m["source_url"].as_str().filter(|u| endpoint_file(u).is_some())?;
            let sizes = &m["media_details"]["sizes"];
            let thumb = ["thumbnail", "medium"]
                .iter()
                .find_map(|k| sizes[*k]["source_url"].as_str())
                .unwrap_or(source);
            Some(json!({
                "id": id,
                "title": plain(m["title"]["rendered"].as_str().unwrap_or("")),
                "alt": m["alt_text"],
                "url": source,
                "thumb": image_data(&plain_client, thumb, THUMB_MAX),
            }))
        })
        .collect();
    Ok(json!({"items": items, "page": page_no.clamp(1, 1000), "pages": pages.clamp(1, 1000)}))
}

/// Tauri command `publish_options` (JS: `invoke('publish_options',{settings,accountId,id})`).
#[tauri::command]
pub async fn publish_options(
    dir: tauri::State<'_, crate::Directory>,
    settings: Value,
    account_id: Option<String>,
    id: Option<String>,
) -> Result<Value> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        options(&root, account_id.as_deref(), settings, id.as_deref())
    })
    .await
    .map_err(|_| "network")?
}
/// Tauri command `media_library` (JS: `invoke('media_library',{settings,accountId,page,search})`).
#[tauri::command]
pub async fn media_library(
    dir: tauri::State<'_, crate::Directory>,
    settings: Value,
    account_id: Option<String>,
    page: Option<u32>,
    search: Option<String>,
    preview_id: Option<u64>,
) -> Result<Value> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        if let Some(id) = preview_id {
            return media_preview(&root, account_id.as_deref(), settings, id);
        }
        media(
            &root,
            account_id.as_deref(),
            settings,
            page.unwrap_or(1),
            search.as_deref().unwrap_or(""),
        )
    })
    .await
    .map_err(|_| "network")?
}
#[cfg(test)]
#[path = "advanced_tests.rs"]
mod tests;

#[tauri::command]
pub async fn library_thumbnail(url:String, consent:bool) -> Result<String> {
    if !consent || url.len()>4096 {return Err("consent")}
    tauri::async_runtime::spawn_blocking(move || {
        let client=super::seo::thumbnail_client(&url)?;
        image_data(&client,&url,THUMB_MAX).ok_or("media")
    }).await.map_err(|_|"network")?
}

#[test]
fn library_preview_refuses_intranet_and_insecure_targets() {
    for raw in ["https://127.0.0.1/a.jpg","http://example.invalid/x","https://[::1]/x"] {
        assert!(super::seo::thumbnail_client(raw).is_err());
    }
}

// A fresh pinned, unauthenticated client per hop, including CDN redirects.
// Only decoded image signatures determine the data URL type, never the suffix.
pub(super) fn article_bytes(mut url: Url, client: impl Fn(&str) -> Result<Client>) -> Result<String> {
    for _ in 0..=4 {
        if url.as_str().len() > 4096 { return Err("url"); }
        let response = client(url.as_str())?.get(url.clone())
            .header("Accept", "image/webp,image/png,image/jpeg,image/gif")
            .send().map_err(|_| "network")?;
        if matches!(response.status().as_u16(), 301 | 302 | 303 | 307 | 308) {
            let location = response.headers().get("location").and_then(|v| v.to_str().ok()).ok_or("url")?;
            url = url.join(location).map_err(|_| "url")?;
            continue;
        }
        return image_response(response, PREVIEW_MAX).ok_or("media");
    }
    Err("redirect")
}

#[tauri::command]
pub async fn article_image(url: String, consent: bool) -> Result<String> {
    if !consent || url.len() > 4096 { return Err("consent"); }
    tauri::async_runtime::spawn_blocking(move || {
        article_bytes(Url::parse(&url).map_err(|_| "url")?, super::seo::thumbnail_client)
    }).await.map_err(|_| "network")?
}

#[test]
fn article_redirect_rechecks_destination_and_detects_webp() {
    use std::{io::Write, net::TcpListener};
    let srv=TcpListener::bind("127.0.0.1:0").unwrap();
    let origin=format!("http://{}",srv.local_addr().unwrap());
    let worker=std::thread::spawn(move || {
        for reply in ["302 Found\r\nLocation: /cdn/image.png\r\nContent-Length: 0\r\n\r\n",
                      "200 OK\r\nContent-Length: 12\r\n\r\nRIFF1234WEBP"] {
            let (mut s,_)=srv.accept().unwrap();
            let mut buf=[0;4096];
            let n=s.read(&mut buf).unwrap();
            let req=String::from_utf8_lossy(&buf[..n]).to_lowercase();
            assert!(req.contains("accept: image/webp"));
            assert!(!req.contains("authorization:") && !req.contains("cookie:"));
            write!(s,"HTTP/1.1 {reply}").unwrap();
        }
    });
    let calls=std::cell::Cell::new(0);
    let result=article_bytes(Url::parse(&format!("{origin}/image.png")).unwrap(),|u|{
        assert!(u.starts_with(&origin));
        calls.set(calls.get()+1);
        Ok(Client::builder().no_proxy().redirect(Policy::none()).build().unwrap())
    }).unwrap();
    worker.join().unwrap();
    assert_eq!(calls.get(),2);
    assert!(result.starts_with("data:image/webp;base64,"));
    assert!(super::seo::thumbnail_client("https://127.0.0.1/private").is_err());
}
