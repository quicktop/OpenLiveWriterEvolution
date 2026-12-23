//! WordPress article center backend (`network::center`): on-demand pages of
//! posts / pages with an offline cache, and confirmed quick edits.
//!
//! * `center_list({accountId, kind, offset?, limit?, cached?})` →
//!   `{posts: [Row], more}`. `kind` is `posts` or `pages`, `offset` defaults
//!   to 0, `limit` to 50 (1–200). Rows are ordered newest-modified first.
//!   - `cached: true` is strictly offline: the window is cut from the local
//!     cache (`<Drafts>/sync/<accountId>.json` for posts, shared with
//!     `sync_posts` / `cached_posts`; `<accountId>.pages.json` for pages). A
//!     missing cache, or one made for another site / user, is `{posts: [],
//!     more: false}`.
//!   - Otherwise only the requested window is read (`offset` + `per_page`,
//!     at most 100 per request; a window under 100 asks for one extra item so
//!     `more` is exact, larger windows use `X-WP-Total`). The rows are merged
//!     into the cache; cached items the window proves gone (inside the
//!     window's modification range, or newer than the top of the first
//!     window, or older than the last item at the end) are dropped. The sync
//!     watermark is never moved. Missing term names / thumbnails are looked
//!     up like `sync_posts` does; a failed lookup only leaves names empty.
//!     When a sync holds the cache lock the rows are still returned, just not
//!     cached.
//! * `center_update({accountId, kind, id, modified, changes: {slug?,
//!   date_gmt?, categories?, tags?}, confirm: true})` → the updated `Row`.
//!   Nothing is sent without `confirm: true`. The item is re-read first and
//!   a changed `modified_gmt` is a `conflict`; values already in place are
//!   not written. The write is a single `POST`, never retried, and its answer
//!   must show every requested value with the status unchanged. The local
//!   cache is refreshed from what the server answered (also on `conflict` and
//!   `unverified`). `categories` / `tags` replace the term ids (posts only;
//!   `categories` may not be empty). `date_gmt` is UTC `YYYY-MM-DDTHH:MM:SS`:
//!   in the future for `future` items, not in the future for `publish` /
//!   `private` items (WordPress would silently change the status otherwise),
//!   any valid date for drafts / pending.
//!
//!   `title` (one line, not blank, ≤ 1000 characters), `excerpt` (≤ 10 000
//!   characters, may be empty) and `featured_media` (media id, `0` removes
//!   the image) may be changed too; `excerpt` / `featured_media` are
//!   `unsupported` when the re-read item does not expose them (a type
//!   without excerpt / thumbnail support).
//! * `center_search({accountId, kind, field, query, offset?, limit?})` →
//!   `{posts, more}`: one window read directly from WordPress (never a full
//!   sync). `field` is `id` (exact `GET <kind>/<id>`, any status; a 404 is an
//!   empty result), `slug` (`slug=`), `title` (`search=` with
//!   `search_columns=post_title`, WordPress 6.5+; older sites ignore the
//!   column and match like `keyword`), `keyword` (`search=`: title, content,
//!   excerpt) or `trash` (`status=trash`, optionally narrowed by `search=`).
//!   Ordered newest-modified first and paged like the online list. Found
//!   items refresh an existing matching cache (trashed ones leave it).
//! * `center_trash({accountId, kind, id, modified, restore, confirm: true})`
//!   → the updated `Row`. Moves an item to the WordPress trash
//!   (`restore: false`) or out of it (`restore: true`). Never deletes
//!   permanently: trashing is `DELETE <kind>/<id>?force=false`, which
//!   WordPress defines as "move to trash" and refuses with 501 when the
//!   site has the trash disabled (reported as `trash_disabled`; further
//!   trash requests of that kind are then not sent for the rest of the UTC
//!   day). Restoring always sets `draft` (never republishes); the status
//!   before trashing is kept in `<Drafts>/sync/<accountId>.trash.json` and
//!   shown as `previousStatus`. Same re-read / conflict / single-write /
//!   verification rules and `busy` lock as `center_update`; an item already
//!   in the requested state is returned without a write.
//!
//! `Row` is the `sync_posts` post (`id, title, html, status, updated,
//! categories, tags, modified, date, author, categoryIds, tagIds, link,
//! thumbnail`) plus `slug` (as WordPress stores it, non-ASCII percent-encoded),
//! `featuredMedia` (id, `0` none) and, when known, `excerpt` (raw, only on
//! rows built from a server answer) and `previousStatus` (trashed rows).
//!
//! Errors (strings): before any request `account`, `kind`, `options`
//! (window, ids or empty change set), `slug`, `date`, `modified`, `post`,
//! `confirm`, `settings`, `busy` (another bulk / quick edit of the account is
//! running), `disk`, `title`, `excerpt`, `field`, `query`. Reading: `network` (not reached), `timeout`, `auth`
//! (401), `forbidden` (403 from WordPress), `blocked` (403 from the host or a firewall), `missing` (404 / 410), `rejected` (400),
//! `rate_limited` (429), `server` (5xx), `redirect` (3xx), `http` (other),
//! `response` (malformed / unexpected body). Writing adds `conflict`,
//! `status` (trashed item), `unconfirmed` (the write may or may not have been
//! applied: re-read before trying again), `unverified` (answered, but not
//! with the requested values) and `slug_taken` (WordPress made the slug
//! unique with a `-N` suffix; the rest of the change was applied).
//! Quick edits may also answer `unsupported`. Trash adds `trash_disabled`
//! (nothing changed), `method` (405: the host refuses `DELETE`, nothing
//! changed) and `deleted` (the server reports a permanent deletion, which
//! this client never asks for).
//!
//! 文章中心後端：依需要分頁讀取文章／頁面並寫入離線快取（cached=true 完全離線），
//! 快速編輯（代稱、日期、分類、標籤）必須明確確認、寫入前重新讀取比對版本、
//! 只送出一次且不重試，並驗證伺服器回傳的結果。
use super::sync::{self, Cache, Cached, Post};
#[path = "center_ops.rs"]
mod ops;

use super::{advanced, matches_item, validate, Settings, Wp};
use reqwest::{blocking::Response, Method};
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    collections::HashSet,
    fmt::Write as _,
    fs::{self, File},
    io::Read,
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, &'static str>;

/// Most rows per `center_list` call.
pub const MAX_LIMIT: usize = 200;
const DEFAULT_LIMIT: usize = 50;
/// Largest accepted `offset` (far beyond any real blog, blocks absurd input).
const MAX_OFFSET: usize = 1_000_000;
/// WordPress caps `per_page` at 100.
const PER_REQUEST: usize = 100;
const MAX_TERMS: usize = 100;
const MAX_TITLE: usize = 1000;
const MAX_EXCERPT: usize = 10_000;
/// Used when the site rejects `status=any` (same fallback as `sync_posts`).
const EXPLICIT: &str = "publish,future,draft,pending,private";

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Posts,
    Pages,
}

impl Kind {
    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "posts" => Ok(Kind::Posts),
            "pages" => Ok(Kind::Pages),
            _ => Err("kind"),
        }
    }
    fn base(self) -> &'static str {
        match self {
            Kind::Posts => "posts",
            Kind::Pages => "pages",
        }
    }
    fn item_type(self) -> &'static str {
        match self {
            Kind::Posts => "post",
            Kind::Pages => "page",
        }
    }
}

/// One list row: the `sync_posts` post plus its slug and center extras.
#[derive(Debug, Serialize, PartialEq)]
pub struct Row {
    #[serde(flatten)]
    pub post: Post,
    pub slug: String,
    /// Raw excerpt, on rows built from a server answer that carries one.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub excerpt: Option<String>,
    /// Featured media id (`0`: none).
    #[serde(rename = "featuredMedia", skip_serializing_if = "Option::is_none")]
    pub featured_media: Option<u64>,
    /// Status before the item went to the trash (trashed rows, when known).
    #[serde(rename = "previousStatus", skip_serializing_if = "Option::is_none")]
    pub previous_status: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Window {
    pub posts: Vec<Row>,
    pub more: bool,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Changes {
    #[serde(default)]
    pub slug: Option<String>,
    #[serde(default)]
    pub date_gmt: Option<String>,
    #[serde(default)]
    pub categories: Option<Vec<u64>>,
    #[serde(default)]
    pub tags: Option<Vec<u64>>,
    #[serde(default)]
    pub title: Option<String>,
    #[serde(default)]
    pub excerpt: Option<String>,
    #[serde(default)]
    pub featured_media: Option<u64>,
}

// ---- cache files ------------------------------------------------------------------------

/// `(cache file, lock file)`. Posts share the `sync_posts` cache and lock.
fn files(root: &Path, account: &str, kind: Kind) -> (PathBuf, PathBuf) {
    let dir = root.join(sync::DIR);
    match kind {
        Kind::Posts => (sync::cache_path(root, account), dir.join(format!("{account}.lock"))),
        Kind::Pages => (dir.join(format!("{account}.pages.json")), dir.join(format!("{account}.pages.lock"))),
    }
}

/// The held lock, or `None` when someone else (a running sync) holds it.
fn try_lock(path: &Path) -> Option<File> {
    let f = File::options().create(true).truncate(false).write(true).open(path).ok()?;
    f.try_lock().ok()?;
    Some(f)
}

fn sort(posts: &mut [Cached]) {
    posts.sort_by(|a, b| b.modified.cmp(&a.modified).then(b.id.cmp(&a.id)));
}

fn row(cache: &Cache, p: &Cached) -> Row {
    row_with(cache, p, None, None)
}

fn row_with(cache: &Cache, p: &Cached, excerpt: Option<String>, previous: Option<String>) -> Row {
    Row {
        post: sync::post_of(cache, p),
        slug: p.slug.clone(),
        excerpt,
        featured_media: Some(p.featured),
        previous_status: previous.filter(|_| p.status == "trash"),
    }
}

fn excerpt_of(item: &Value) -> Option<String> {
    item["excerpt"]["raw"].as_str().map(str::to_owned)
}

/// Best-effort term names and thumbnails for `fresh`, exactly like `sync_posts`.
fn lookup(c: &Settings, fresh: &[Cached], cache: &mut Cache) {
    if let Ok(remote) = sync::Remote::new(c) {
        let cats: Vec<u64> = fresh.iter().flat_map(|p| p.categories.iter().copied()).collect();
        let tags: Vec<u64> = fresh.iter().flat_map(|p| p.tags.iter().copied()).collect();
        let _ = sync::terms(&remote, "categories", &cats, &mut cache.categories);
        let _ = sync::terms(&remote, "tags", &tags, &mut cache.tags);
        let featured: Vec<u64> = fresh.iter().map(|p| p.featured).collect();
        let _ = sync::media(&remote, &featured, &mut cache.media);
    }
}

fn check_window(offset: usize, limit: usize) -> Result<()> {
    if limit == 0 || limit > MAX_LIMIT || offset > MAX_OFFSET {
        return Err("options");
    }
    Ok(())
}

/// Merge a server window into `cache`, dropping cached items it proves gone.
/// `top`: the window starts at offset 0. `end`: nothing follows the window.
fn merge(cache: &mut Cache, fresh: &[Cached], top: bool, end: bool) {
    if fresh.is_empty() {
        if top && end {
            cache.posts.clear();
        }
        return;
    }
    let hi = fresh.iter().map(|p| p.modified.as_str()).max().unwrap_or("").to_owned();
    let lo = fresh.iter().map(|p| p.modified.as_str()).min().unwrap_or("").to_owned();
    let ids: HashSet<u64> = fresh.iter().map(|p| p.id).collect();
    // Ties with the window's edges are kept: their order is not defined.
    cache.posts.retain(|p| {
        let m = p.modified.as_str();
        !ids.contains(&p.id) && !((top || m < hi.as_str()) && (end || m > lo.as_str()))
    });
    cache.posts.extend(fresh.iter().cloned());
    sort(&mut cache.posts);
}

// ---- HTTP --------------------------------------------------------------------------------

fn send_error(e: reqwest::Error) -> &'static str {
    if e.is_timeout() {
        "timeout"
    } else {
        "network"
    }
}

/// WordPress error `code` of a (small) error body.
fn error_code(r: Response) -> (String, Value) {
    let v: Value = serde_json::from_reader(r.take(64 * 1024)).unwrap_or(Value::Null);
    (v["code"].as_str().unwrap_or("").to_owned(), v)
}

/// GET with precise errors. 400 answers carrying `rest_invalid_param` for
/// `status` come back as `status_param`, an out-of-range page as
/// `page_number` (both handled by the list).
fn get(wp: &Wp, route: &str, query: &[(&str, &str)]) -> Result<(Value, Option<usize>)> {
    let r = wp.send(Method::GET, wp.url(route, query)?).send().map_err(send_error)?;
    match r.status().as_u16() {
        200..=299 => {}
        300..=399 => return Err("redirect"),
        401 => return Err("auth"),
        403 => return Err(super::denied(r, "forbidden")),
        404 | 410 => return Err("missing"),
        429 => return Err("rate_limited"),
        400 => {
            let (code, body) = error_code(r);
            return Err(match code.as_str() {
                "rest_invalid_param" if body["data"]["params"].get("status").is_some() => "status_param",
                "rest_post_invalid_page_number" => "page_number",
                _ => "rejected",
            });
        }
        500..=599 => return Err("server"),
        _ => return Err("http"),
    }
    let total = r
        .headers()
        .get("x-wp-total")
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.trim().parse().ok());
    let v = serde_json::from_reader(r.take(32 * 1024 * 1024)).map_err(|_| "response")?;
    Ok((v, total))
}

/// The single write of a quick edit. Only answers that prove nothing was
/// applied (no connection, refusals) are reported as such; everything else
/// after the request may have left is `unconfirmed`.
fn write(wp: &Wp, route: &str, body: &Value) -> Result<Value> {
    let r = wp
        .send(Method::POST, wp.url(route, &[("context", "edit")])?)
        .json(body)
        .send()
        .map_err(|e| if e.is_connect() { "network" } else { "unconfirmed" })?;
    match r.status().as_u16() {
        200..=299 => serde_json::from_reader(r.take(32 * 1024 * 1024)).map_err(|_| "unconfirmed"),
        400 => Err("rejected"),
        401 => Err("auth"),
        403 => Err(super::denied(r, "forbidden")),
        404 | 410 => Err("missing"),
        429 => Err("rate_limited"),
        _ => Err("unconfirmed"),
    }
}

// ---- list --------------------------------------------------------------------------------

/// Which statuses a window reads.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Scope {
    /// Every non-trash status (`any`, explicit list as fallback).
    Live,
    /// `status=trash` only.
    Trash,
}

/// One server page of the window; `filter` pairs follow the fixed query.
fn list_page(
    wp: &Wp,
    kind: Kind,
    scope: Scope,
    filter: &[(&str, &str)],
    offset: usize,
    per_page: usize,
    explicit: &mut bool,
) -> Result<(Vec<Value>, Option<usize>)> {
    let (per, off) = (per_page.to_string(), offset.to_string());
    let status = match scope {
        Scope::Trash => "trash",
        Scope::Live if *explicit => EXPLICIT,
        Scope::Live => "any",
    };
    let mut query = vec![
        ("context", "edit"),
        ("status", status),
        ("orderby", "modified"),
        ("order", "desc"),
        ("per_page", per.as_str()),
        ("offset", off.as_str()),
    ];
    query.extend_from_slice(filter);
    match get(wp, kind.base(), &query) {
        Ok((v, total)) => Ok((v.as_array().ok_or("response")?.clone(), total)),
        Err("status_param") if scope == Scope::Live && !*explicit => {
            *explicit = true;
            list_page(wp, kind, scope, filter, offset, per_page, explicit)
        }
        Err("status_param") => Err("rejected"),
        Err("page_number") => Ok((Vec::new(), None)),
        Err(e) => Err(e),
    }
}

/// One window straight from the server: at most `limit` items with unique
/// ids (raw JSON, type checked), whether more follow, and whether the
/// window provably reached the end.
fn fetch(wp: &Wp, kind: Kind, scope: Scope, filter: &[(&str, &str)], offset: usize, limit: usize) -> Result<(Vec<Value>, bool, bool)> {
    let mut explicit = false;
    let mut fresh: Vec<Value> = Vec::new();
    let mut seen = HashSet::new();
    let (mut got, mut end, mut total) = (0, false, None);
    while got < limit {
        let remaining = limit - got;
        // Under a full request, one extra item tells whether more follow.
        let ask = if remaining < PER_REQUEST { remaining + 1 } else { PER_REQUEST };
        let (items, t) = list_page(wp, kind, scope, filter, offset + got, ask, &mut explicit)?;
        total = t.or(total);
        if items.len() > ask {
            return Err("response");
        }
        for item in items.iter() {
            if item["type"].as_str().is_some_and(|t| t != kind.item_type()) {
                return Err("response");
            }
            let id = item["id"].as_u64().filter(|v| *v > 0).ok_or("response")?;
            // A post edited between two requests can show up twice.
            if seen.insert(id) {
                fresh.push(item.clone());
            }
        }
        got += items.len();
        if items.len() < ask {
            end = true;
            break;
        }
    }
    let more = if fresh.len() > limit {
        fresh.truncate(limit);
        end = false;
        true
    } else if end {
        false
    } else {
        total.is_none_or(|t| offset + limit < t)
    };
    Ok((fresh, more, end))
}

/// Online window with already-resolved settings.
pub(crate) fn list_with(root: &Path, account: &str, c: &Settings, kind: Kind, offset: usize, limit: usize) -> Result<Window> {
    check_window(offset, limit)?;
    if !sync::valid_id(account) {
        return Err("account");
    }
    let site = validate(c)?;
    let wp = Wp::new(c, &site)?;
    let (items, more, end) = fetch(&wp, kind, Scope::Live, &[], offset, limit)?;
    let fresh: Vec<Cached> = items.iter().map(sync::cached).collect::<Result<_>>()?;

    let (path, lock_path) = files(root, account, kind);
    fs::create_dir_all(root.join(sync::DIR)).map_err(|_| "disk")?;
    let lock = try_lock(&lock_path);
    let mut cache = sync::load(&path);
    if cache.site != site.as_str() || cache.user != c.user || cache.version != sync::CACHE_VERSION {
        // A fresh cache has no watermark, so the next `sync_posts` is full.
        cache = Cache { version: sync::CACHE_VERSION, site: site.to_string(), user: c.user.clone(), ..Cache::default() };
    }
    // Names and thumbnails are best effort, exactly like `sync_posts`.
    lookup(c, &fresh, &mut cache);
    merge(&mut cache, &fresh, offset == 0, end);
    if lock.is_some() {
        // The rows are valid either way; a full disk only costs the offline copy.
        let _ = sync::store_cache(&path, &cache);
    }
    drop(lock);
    let posts = fresh.iter().zip(&items).map(|(p, i)| row_with(&cache, p, excerpt_of(i), None)).collect();
    Ok(Window { posts, more })
}

/// Offline window for a known site / user. Never touches the network.
fn cached_with(root: &Path, account: &str, site: &str, user: &str, kind: Kind, offset: usize, limit: usize) -> Result<Window> {
    check_window(offset, limit)?;
    let (path, _) = files(root, account, kind);
    let mut cache = sync::load(&path);
    if cache.site != site || cache.user != user {
        return Ok(Window { posts: Vec::new(), more: false });
    }
    let mut posts = std::mem::take(&mut cache.posts);
    sort(&mut posts);
    let more = posts.len() > offset.saturating_add(limit);
    let rows = posts.iter().skip(offset).take(limit).map(|p| row(&cache, p)).collect();
    Ok(Window { posts: rows, more })
}

/// `cached: true`: the saved account's offline window (no secrets, no network).
pub fn cached_list(root: &Path, account: &str, kind: Kind, offset: usize, limit: usize) -> Result<Window> {
    check_window(offset, limit)?;
    let (site, user) = sync::identity(root, account)?;
    cached_with(root, account, &site, &user, kind, offset, limit)
}

pub fn list_for(root: &Path, account: &str, kind: &str, offset: usize, limit: usize, cached: bool) -> Result<Window> {
    let kind = Kind::parse(kind)?;
    check_window(offset, limit)?;
    if cached {
        return cached_list(root, account, kind, offset, limit);
    }
    let c = sync::connect(root, account)?;
    list_with(root, account, &c, kind, offset, limit)
}

// ---- quick edit --------------------------------------------------------------------------

/// WordPress stores non-ASCII slug characters percent-encoded (lowercase).
fn encoded_slug(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        if ch.is_ascii() {
            out.push(ch);
        } else {
            let mut buf = [0; 4];
            for b in ch.encode_utf8(&mut buf).bytes() {
                let _ = write!(out, "%{b:02x}");
            }
        }
    }
    out
}

/// A slug WordPress keeps as typed (`sanitize_title` would not change it).
fn slug_ok(s: &str) -> bool {
    !s.is_empty()
        && encoded_slug(s).len() <= 200
        && !s.starts_with('-')
        && !s.ends_with('-')
        && !s.contains("--")
        && s.chars().all(|c| {
            c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-' || c == '_' || (!c.is_ascii() && c.is_alphanumeric())
        })
}

fn clean_ids(list: &[u64]) -> Result<Vec<u64>> {
    if list.len() > MAX_TERMS || list.contains(&0) {
        return Err("options");
    }
    let mut v = list.to_vec();
    v.sort_unstable();
    v.dedup();
    Ok(v)
}

fn body_of(kind: Kind, ch: &Changes) -> Result<Map<String, Value>> {
    let mut body = Map::new();
    if let Some(s) = &ch.slug {
        if !slug_ok(s) {
            return Err("slug");
        }
        body.insert("slug".into(), json!(s));
    }
    if let Some(d) = &ch.date_gmt {
        if !advanced::valid_date(d) {
            return Err("date");
        }
        body.insert("date_gmt".into(), json!(d));
    }
    if ch.categories.is_some() || ch.tags.is_some() {
        if kind != Kind::Posts {
            return Err("options");
        }
    }
    if let Some(c) = &ch.categories {
        let c = clean_ids(c)?;
        if c.is_empty() {
            return Err("options");
        }
        body.insert("categories".into(), json!(c));
    }
    if let Some(t) = &ch.tags {
        body.insert("tags".into(), json!(clean_ids(t)?));
    }
    if let Some(t) = &ch.title {
        if t.trim().is_empty() || t.chars().count() > MAX_TITLE || t.chars().any(char::is_control) {
            return Err("title");
        }
        body.insert("title".into(), json!(t));
    }
    if let Some(e) = &ch.excerpt {
        if e.chars().count() > MAX_EXCERPT || e.chars().any(|c| c.is_control() && !matches!(c, '\n' | '\r' | '\t')) {
            return Err("excerpt");
        }
        body.insert("excerpt".into(), json!(e));
    }
    if let Some(f) = ch.featured_media {
        body.insert("featured_media".into(), json!(f));
    }
    if body.is_empty() {
        return Err("options");
    }
    Ok(body)
}

fn id_set(v: &Value) -> Option<Vec<u64>> {
    let mut list: Vec<u64> = v.as_array()?.iter().map(Value::as_u64).collect::<Option<_>>()?;
    list.sort_unstable();
    list.dedup();
    Some(list)
}

/// Same text, ignoring line-ending style and surrounding whitespace.
fn text_matches(got: &Value, want: &Value) -> bool {
    let norm = |s: &str| s.replace("\r\n", "\n").trim().to_owned();
    matches!((got.as_str(), want.as_str()), (Some(g), Some(w)) if norm(g) == norm(w))
}

fn slug_matches(got: &Value, want: &str) -> bool {
    got.as_str().is_some_and(|g| g == want || g == encoded_slug(want))
}

/// Whether `item` shows every requested value.
fn applied(item: &Value, body: &Map<String, Value>) -> bool {
    body.iter().all(|(k, want)| match k.as_str() {
        "categories" | "tags" => id_set(&item[k.as_str()]).is_some() && id_set(&item[k.as_str()]) == id_set(want),
        "slug" => slug_matches(&item["slug"], want.as_str().unwrap_or("")),
        "title" | "excerpt" => text_matches(&item[k.as_str()]["raw"], want),
        "featured_media" => item["featured_media"].as_u64().is_some() && item["featured_media"].as_u64() == want.as_u64(),
        _ => item[k.as_str()] == *want,
    })
}

/// WordPress appended `-N` to keep the slug unique.
fn slug_taken(item: &Value, want: &str) -> bool {
    let want = encoded_slug(want);
    item["slug"]
        .as_str()
        .and_then(|g| g.strip_prefix(&format!("{want}-")))
        .is_some_and(|n| !n.is_empty() && n.bytes().all(|b| b.is_ascii_digit()))
}

/// Put the server's current copy of an item into an existing matching cache
/// (best effort; skipped while a sync holds the lock) and build its row.
/// Trashed items leave the cache (it only holds non-trash items). With
/// `thumbs`, an unknown featured image is looked up (best effort).
fn refresh(root: &Path, account: &str, site: &str, user: &str, kind: Kind, item: &Value, thumbs: Option<&Settings>) -> Result<Row> {
    let p = sync::cached(item)?;
    let (path, lock_path) = files(root, account, kind);
    let lock = try_lock(&lock_path);
    let mut cache = sync::load(&path);
    let fits = cache.site == site && cache.user == user;
    if !fits {
        cache = Cache { site: site.into(), user: user.into(), ..Cache::default() };
    }
    if let Some(c) = thumbs.filter(|_| p.featured > 0 && !cache.media.contains_key(&p.featured)) {
        if let Ok(remote) = sync::Remote::new(c) {
            let _ = sync::media(&remote, &[p.featured], &mut cache.media);
        }
    }
    cache.posts.retain(|c| c.id != p.id);
    if p.status != "trash" {
        cache.posts.push(p.clone());
    }
    sort(&mut cache.posts);
    if fits && lock.is_some() {
        let _ = sync::store_cache(&path, &cache);
    }
    drop(lock);
    let previous = (p.status == "trash").then(|| ops::previous_status(root, account, site, user, kind, p.id)).flatten();
    Ok(row_with(&cache, &p, excerpt_of(item), previous))
}

/// Quick edit with already-resolved settings.
#[allow(clippy::too_many_arguments)]
pub(crate) fn update_with(
    root: &Path,
    account: &str,
    c: &Settings,
    kind: Kind,
    id: u64,
    modified: &str,
    changes: &Changes,
    confirm: bool,
) -> Result<Row> {
    if !confirm {
        return Err("confirm");
    }
    if !sync::valid_id(account) {
        return Err("account");
    }
    if id == 0 {
        return Err("post");
    }
    let modified = modified.trim_end_matches('Z');
    if !advanced::valid_date(modified) {
        return Err("modified");
    }
    let body = body_of(kind, changes)?;
    let site = validate(c)?;
    let wp = Wp::new(c, &site)?;
    let dir = root.join(sync::DIR);
    fs::create_dir_all(&dir).map_err(|_| "disk")?;
    // Shared with `bulk_update`: one confirmed write job per account.
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(format!("{account}.bulk.lock")))
        .map_err(|_| "disk")?;
    lock.try_lock().map_err(|_| "busy")?;

    let route = format!("{}/{id}", kind.base());
    let (now, _) = get(&wp, &route, &[("context", "edit")]).map_err(|e| match e {
        "status_param" | "page_number" => "rejected",
        e => e,
    })?;
    if !matches_item(&now, kind.item_type(), id) {
        return Err("response");
    }
    let current = now["modified_gmt"].as_str().ok_or("response")?;
    let status = now["status"].as_str().ok_or("response")?.to_owned();
    if current != modified {
        let _ = refresh(root, account, site.as_str(), &c.user, kind, &now, None);
        return Err("conflict");
    }
    if status == "trash" {
        return Err("status");
    }
    if let Some(d) = body.get("date_gmt").and_then(Value::as_str) {
        let future = d > advanced::now_gmt().as_str();
        match status.as_str() {
            "future" if !future => return Err("date"),
            "publish" | "private" if future => return Err("date"),
            _ => {}
        }
    }
    let exposes = |k: &str| match k {
        "excerpt" => now["excerpt"]["raw"].is_string(),
        "featured_media" => now["featured_media"].as_u64().is_some(),
        _ => true,
    };
    if !body.keys().all(|k| exposes(k)) {
        return Err("unsupported");
    }
    if applied(&now, &body) {
        return refresh(root, account, site.as_str(), &c.user, kind, &now, None);
    }
    // Sent once; never retried.
    let r = write(&wp, &route, &Value::Object(body.clone()))?;
    if !matches_item(&r, kind.item_type(), id) || !r["modified_gmt"].is_string() {
        return Err("unconfirmed");
    }
    let thumbs = body.contains_key("featured_media").then_some(c);
    let out = refresh(root, account, site.as_str(), &c.user, kind, &r, thumbs).map_err(|_| "unverified")?;
    if r["status"].as_str() != Some(status.as_str()) {
        return Err("unverified");
    }
    if !applied(&r, &body) {
        let slug = body.get("slug").and_then(Value::as_str);
        let rest: Map<String, Value> =
            body.iter().filter(|(k, _)| *k != "slug").map(|(k, v)| (k.clone(), v.clone())).collect();
        let rest_ok = applied(&r, &rest);
        if rest_ok && slug.is_some_and(|s| slug_taken(&r, s)) {
            return Err("slug_taken");
        }
        return Err("unverified");
    }
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
pub fn update_for(
    root: &Path,
    account: &str,
    kind: &str,
    id: u64,
    modified: &str,
    changes: &Changes,
    confirm: bool,
) -> Result<Row> {
    if !confirm {
        return Err("confirm");
    }
    let kind = Kind::parse(kind)?;
    let c = sync::connect(root, account)?;
    update_with(root, account, &c, kind, id, modified, changes, confirm)
}

// ---- Tauri commands ----------------------------------------------------------------------

/// `invoke('center_list',{accountId,kind,offset?,limit?,cached?})` → `{posts, more}`.
#[tauri::command]
pub async fn center_list(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    kind: String,
    offset: Option<usize>,
    limit: Option<usize>,
    cached: Option<bool>,
) -> Result<Window> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        list_for(&root, &account_id, &kind, offset.unwrap_or(0), limit.unwrap_or(DEFAULT_LIMIT), cached == Some(true))
    })
    .await
    .map_err(|_| "network")?
}

/// `invoke('center_update',{accountId,kind,id,modified,changes,confirm})` → `Row`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn center_update(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    kind: String,
    id: u64,
    modified: String,
    changes: Changes,
    confirm: Option<bool>,
) -> Result<Row> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        update_for(&root, &account_id, &kind, id, &modified, &changes, confirm == Some(true))
    })
    .await
    .map_err(|_| "unconfirmed")?
}

/// `invoke('center_search',{accountId,kind,field,query,offset?,limit?})` →
/// `{posts, more}`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn center_search(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    kind: String,
    field: String,
    query: Option<String>,
    offset: Option<usize>,
    limit: Option<usize>,
) -> Result<Window> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        ops::search_for(
            &root,
            &account_id,
            &kind,
            &field,
            query.as_deref().unwrap_or(""),
            offset.unwrap_or(0),
            limit.unwrap_or(DEFAULT_LIMIT),
        )
    })
    .await
    .map_err(|_| "network")?
}

/// `invoke('center_trash',{accountId,kind,id,modified,restore,confirm})` →
/// `Row`. `restore` must be given explicitly.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn center_trash(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    kind: String,
    id: u64,
    modified: String,
    restore: Option<bool>,
    confirm: Option<bool>,
) -> Result<Row> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        ops::trash_for(&root, &account_id, &kind, id, &modified, restore, confirm == Some(true))
    })
    .await
    .map_err(|_| "unconfirmed")?
}

#[cfg(test)]
mod tests {
    //! Loopback-only tests: every server is a scripted `127.0.0.1` listener
    //! that fails the test on any request beyond its script (no retries).
    use super::*;
    use crate::network::tests::settings;
    use std::{
        io::{BufRead, BufReader, Write},
        net::{TcpListener, TcpStream},
        thread,
        time::{Duration, Instant},
    };

    pub(crate) const ACCOUNT: &str = "0b5d7c1e-2a3f-4b6c-8d9e-0f1a2b3c4d5e";
    pub(crate) const M: &str = "2026-03-01T10:00:00";
    pub(crate) type Step = (String, u16, String, Value);
    pub(crate) type Log = Vec<(String, Vec<u8>)>;

    pub(crate) fn accept(srv: &TcpListener, wait: Duration) -> Option<TcpStream> {
        srv.set_nonblocking(true).unwrap();
        let end = Instant::now() + wait;
        loop {
            match srv.accept() {
                Ok((s, _)) => {
                    s.set_nonblocking(false).unwrap();
                    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                    return Some(s);
                }
                Err(_) if Instant::now() < end => thread::sleep(Duration::from_millis(10)),
                Err(_) => return None,
            }
        }
    }
    pub(crate) fn read(s: &TcpStream) -> (String, Vec<u8>) {
        let mut r = BufReader::new(s);
        let mut first = String::new();
        r.read_line(&mut first).unwrap();
        let mut length = 0;
        loop {
            let mut line = String::new();
            assert!(r.read_line(&mut line).unwrap() > 0);
            if line == "\r\n" {
                break;
            }
            if let Some(v) = line.to_lowercase().strip_prefix("content-length:") {
                length = v.trim().parse().unwrap();
            }
        }
        let mut body = vec![0; length];
        r.read_exact(&mut body).unwrap();
        (first, body)
    }
    /// Serve `steps` in order (status 0 drops the connection: a lost answer).
    pub(crate) fn serve(srv: TcpListener, steps: Vec<Step>) -> thread::JoinHandle<Log> {
        thread::spawn(move || {
            let mut log = vec![];
            for (want, code, extra, body) in steps {
                let Some(mut s) = accept(&srv, Duration::from_secs(5)) else { break };
                let (first, b) = read(&s);
                assert!(first.starts_with(&want), "expected {want:?}, got {first:?}");
                log.push((first, b));
                if code == 0 {
                    continue;
                }
                let text = body.to_string();
                write!(
                    s,
                    "HTTP/1.1 {code} X\r\nConnection: close\r\nContent-Type: application/json\r\n{extra}Content-Length: {}\r\n\r\n{text}",
                    text.len()
                )
                .unwrap();
            }
            if let Some(s) = accept(&srv, Duration::from_millis(150)) {
                let (first, _) = read(&s);
                panic!("unexpected request {first:?}");
            }
            log
        })
    }
    pub(crate) fn step(want: &str, code: u16, body: Value) -> Step {
        (want.to_owned(), code, String::new(), body)
    }
    pub(crate) fn setup() -> (TcpListener, Settings) {
        let srv = TcpListener::bind("127.0.0.1:0").unwrap();
        let c: Settings = serde_json::from_value(settings(&srv)).unwrap();
        (srv, c)
    }
    pub(crate) fn item(kind: &str, id: u64, modified: &str) -> Value {
        json!({"id": id, "type": kind, "status": "publish", "modified_gmt": modified,
            "date_gmt": "2026-01-01T00:00:00", "slug": format!("item-{id}"),
            "title": {"raw": format!("T{id}")}, "content": {"raw": format!("<p>{id}</p>")},
            "categories": [], "tags": [], "author": 1, "featured_media": 0,
            "link": format!("https://example.invalid/item-{id}/")})
    }
    pub(crate) fn list_req(kind: &str, per: usize, offset: usize) -> String {
        format!("GET /wp-json/wp/v2/{kind}?context=edit&status=any&orderby=modified&order=desc&per_page={per}&offset={offset} ")
    }
    pub(crate) fn changes(v: Value) -> Changes {
        serde_json::from_value(v).unwrap()
    }
    pub(crate) fn site(c: &Settings) -> String {
        validate(c).unwrap().to_string()
    }
    pub(crate) fn stored(root: &Path, kind: Kind) -> Cache {
        sync::load(&files(root, ACCOUNT, kind).0)
    }
    /// A matching cache with `posts` (by `(id, modified)`).
    pub(crate) fn seed(root: &Path, c: &Settings, kind: Kind, posts: &[(u64, &str)]) {
        fs::create_dir_all(root.join(sync::DIR)).unwrap();
        let mut cache = Cache { version: sync::CACHE_VERSION, site: site(c), user: c.user.clone(), ..Cache::default() };
        for (id, m) in posts {
            cache.posts.push(sync::cached(&item(kind.item_type(), *id, m)).unwrap());
        }
        sort(&mut cache.posts);
        sync::store_cache(&files(root, ACCOUNT, kind).0, &cache).unwrap();
    }

    #[test]
    fn invalid_input_is_refused_before_any_request() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (srv, c) = setup();
        let t = serve(srv, vec![]);
        assert_eq!(Kind::parse("post").unwrap_err(), "kind");
        assert_eq!(list_for(root, ACCOUNT, "media", 0, 10, true).unwrap_err(), "kind");
        for (o, l) in [(0, 0), (0, 201), (MAX_OFFSET + 1, 10)] {
            assert_eq!(list_with(root, ACCOUNT, &c, Kind::Posts, o, l).unwrap_err(), "options");
        }
        assert_eq!(list_with(root, "nope", &c, Kind::Posts, 0, 10).unwrap_err(), "account");
        let slug = changes(json!({"slug": "new-slug"}));
        let up = |kind, id, m: &str, ch: &Changes, ok| update_with(root, ACCOUNT, &c, kind, id, m, ch, ok);
        assert_eq!(up(Kind::Posts, 1, M, &slug, false).unwrap_err(), "confirm");
        assert_eq!(update_with(root, "nope", &c, Kind::Posts, 1, M, &slug, true).unwrap_err(), "account");
        assert_eq!(up(Kind::Posts, 0, M, &slug, true).unwrap_err(), "post");
        assert_eq!(up(Kind::Posts, 1, "yesterday", &slug, true).unwrap_err(), "modified");
        for bad in ["", "Upper", "has space", "-lead", "trail-", "a--b", "a/b", "a?b", "%e4", &"x".repeat(201)] {
            assert_eq!(up(Kind::Posts, 1, M, &changes(json!({"slug": bad})), true).unwrap_err(), "slug", "{bad}");
        }
        assert_eq!(up(Kind::Posts, 1, M, &changes(json!({"date_gmt": "soon"})), true).unwrap_err(), "date");
        for bad in [json!({}), json!({"categories": []}), json!({"tags": [0]}), json!({"categories": [0]})] {
            assert_eq!(up(Kind::Posts, 1, M, &changes(bad.clone()), true).unwrap_err(), "options", "{bad}");
        }
        assert_eq!(up(Kind::Pages, 1, M, &changes(json!({"tags": [2]})), true).unwrap_err(), "options");
        assert!(serde_json::from_value::<Changes>(json!({"status": "publish"})).is_err());
        assert!(slug_ok("中文-slug_2"));
        assert_eq!(encoded_slug("中a"), "%e4%b8%ada");
        assert!(t.join().unwrap().is_empty());
    }

    #[test]
    fn small_window_asks_one_extra_item_and_caches_rows() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (srv, c) = setup();
        let mut a = item("post", 3, "2026-03-03T00:00:00");
        a["categories"] = json!([7]);
        let b = item("post", 2, "2026-03-02T00:00:00");
        let extra = item("post", 1, "2026-03-01T00:00:00");
        let t = serve(srv, vec![
            step(&list_req("posts", 3, 0), 200, json!([a, b, extra])),
            step("GET /wp-json/wp/v2/categories?include=7&per_page=100&_fields=id,name ", 200, json!([{"id": 7, "name": "A &amp; B"}])),
        ]);
        let w = list_with(root, ACCOUNT, &c, Kind::Posts, 0, 2).unwrap();
        assert_eq!(t.join().unwrap().len(), 2);
        assert!(w.more);
        assert_eq!(w.posts.iter().map(|r| r.post.id).collect::<Vec<_>>(), vec![3, 2]);
        assert_eq!(w.posts[0].slug, "item-3");
        assert_eq!(w.posts[0].post.categories, vec!["A & B"]);
        let v = serde_json::to_value(&w).unwrap();
        for k in ["id", "title", "html", "status", "modified", "date", "categoryIds", "tagIds", "link", "slug", "thumbnail"] {
            assert!(v["posts"][0].get(k).is_some(), "{k}");
        }
        // Only the window is cached; the probe item is not.
        let cache = stored(root, Kind::Posts);
        assert_eq!(cache.posts.len(), 2);
        assert!(cache.watermark.is_empty(), "the next sync stays a full one");
        // Strictly offline afterwards (no server at all).
        let off = cached_with(root, ACCOUNT, &site(&c), &c.user, Kind::Posts, 0, 2).unwrap();
        assert_eq!((off.posts, off.more), (w.posts, false));
        let off = cached_with(root, ACCOUNT, &site(&c), &c.user, Kind::Posts, 0, 1).unwrap();
        assert!(off.more);
        assert_eq!(off.posts[0].post.id, 3);
        assert!(cached_with(root, ACCOUNT, &site(&c), "other", Kind::Posts, 0, 5).unwrap().posts.is_empty());
        assert!(cached_with(root, ACCOUNT, &site(&c), &c.user, Kind::Pages, 0, 5).unwrap().posts.is_empty());
    }

    #[test]
    fn large_windows_page_by_hundred_and_stop_at_the_end() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (srv, c) = setup();
        let list = |kind: &str, from: u64, n: u64| Value::Array((from..from + n).map(|i| item(kind, 10_000 - i, M)).collect());
        let page = |from, n| list("page", from, n);
        let t = serve(srv, vec![
            step(&list_req("pages", 100, 40), 200, page(0, 100)),
            step(&list_req("pages", 51, 140), 200, page(100, 30)),
        ]);
        let w = list_with(root, ACCOUNT, &c, Kind::Pages, 40, 150).unwrap();
        assert_eq!(t.join().unwrap().len(), 2);
        assert_eq!((w.posts.len(), w.more), (130, false));
        assert_eq!(stored(root, Kind::Pages).posts.len(), 130);
        assert!(stored(root, Kind::Posts).posts.is_empty(), "posts cache untouched");

        // 200 rows: two full requests; `more` from X-WP-Total.
        let (srv, c) = setup();
        let total = |n: usize| (list_req("posts", 100, 0), 200, format!("X-WP-Total: {n}\r\n"), list("post", 0, 100));
        let second = |n: usize| (list_req("posts", 100, 100), 200, format!("X-WP-Total: {n}\r\n"), list("post", 100, 100));
        let t = serve(srv, vec![total(200), second(200)]);
        assert!(!list_with(root, ACCOUNT, &c, Kind::Posts, 0, 200).unwrap().more);
        t.join().unwrap();
        let (srv, c) = setup();
        let t = serve(srv, vec![total(201), second(201)]);
        assert!(list_with(root, ACCOUNT, &c, Kind::Posts, 0, 200).unwrap().more);
        t.join().unwrap();
    }

    #[test]
    fn list_errors_are_precise_and_status_fallback_is_used() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        for (code, body, want) in [
            (401, json!({}), "auth"),
            (403, json!({"code": "rest_forbidden_context"}), "forbidden"),
            (403, json!({}), "blocked"),
            (404, json!({}), "missing"),
            (429, json!({}), "rate_limited"),
            (502, json!({}), "server"),
            (301, json!({}), "redirect"),
            (400, json!({"code": "rest_invalid_param", "data": {"params": {"per_page": "x"}}}), "rejected"),
        ] {
            let (srv, c) = setup();
            let t = serve(srv, vec![step(&list_req("posts", 11, 0), code, body)]);
            assert_eq!(list_with(root, ACCOUNT, &c, Kind::Posts, 0, 10).unwrap_err(), want, "{code}");
            t.join().unwrap();
        }
        let (srv, c) = setup();
        let t = serve(srv, vec![step(&list_req("posts", 11, 0), 200, json!({"not": "a list"}))]);
        assert_eq!(list_with(root, ACCOUNT, &c, Kind::Posts, 0, 10).unwrap_err(), "response");
        t.join().unwrap();
        let (srv, c) = setup();
        let t = serve(srv, vec![step(&list_req("pages", 11, 0), 200, json!([item("post", 1, M)]))]);
        assert_eq!(list_with(root, ACCOUNT, &c, Kind::Pages, 0, 10).unwrap_err(), "response", "wrong type");
        t.join().unwrap();

        // `status=any` refused → explicit statuses; past the end → empty.
        let (srv, c) = setup();
        let t = serve(srv, vec![
            step(&list_req("posts", 11, 0), 400, json!({"code": "rest_invalid_param", "data": {"params": {"status": "bad"}}})),
            step("GET /wp-json/wp/v2/posts?context=edit&status=publish%2Cfuture%2Cdraft%2Cpending%2Cprivate&", 200, json!([item("post", 1, M)])),
        ]);
        let w = list_with(root, ACCOUNT, &c, Kind::Posts, 0, 10).unwrap();
        assert_eq!((w.posts.len(), w.more), (1, false));
        t.join().unwrap();
        let (srv, c) = setup();
        let t = serve(srv, vec![step(&list_req("posts", 11, 900), 400, json!({"code": "rest_post_invalid_page_number"}))]);
        assert_eq!(list_with(root, ACCOUNT, &c, Kind::Posts, 900, 10).unwrap(), Window { posts: vec![], more: false });
        t.join().unwrap();
    }

    #[test]
    fn windows_drop_cached_items_they_prove_gone() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (srv, c) = setup();
        seed(root, &c, Kind::Posts, &[
            (9, "2026-03-09T00:00:00"), // newer than the top: gone
            (5, "2026-03-05T00:00:00"),
            (4, "2026-03-04T00:00:00"), // inside the window: gone
            (3, "2026-03-03T00:00:00"),
            (1, "2026-03-01T00:00:00"), // past the end: gone
        ]);
        let t = serve(srv, vec![step(&list_req("posts", 6, 0), 200, json!([
            item("post", 5, "2026-03-05T00:00:00"), item("post", 3, "2026-03-03T00:00:00")]))]);
        list_with(root, ACCOUNT, &c, Kind::Posts, 0, 5).unwrap();
        t.join().unwrap();
        let ids: Vec<u64> = stored(root, Kind::Posts).posts.iter().map(|p| p.id).collect();
        assert_eq!(ids, vec![5, 3]);

        // A middle window keeps everything outside its own range.
        let (srv, c) = setup();
        seed(root, &c, Kind::Posts, &[(9, "2026-03-09T00:00:00"), (6, "2026-03-06T00:00:00"), (2, "2026-03-02T00:00:00")]);
        let t = serve(srv, vec![step(&list_req("posts", 3, 1), 200, json!([
            item("post", 7, "2026-03-07T00:00:00"), item("post", 5, "2026-03-05T00:00:00"),
            item("post", 4, "2026-03-04T00:00:00")]))]);
        assert!(list_with(root, ACCOUNT, &c, Kind::Posts, 1, 2).unwrap().more);
        t.join().unwrap();
        let ids: Vec<u64> = stored(root, Kind::Posts).posts.iter().map(|p| p.id).collect();
        assert_eq!(ids, vec![9, 7, 5, 2], "6 lies inside the window and was not returned");
    }

    #[test]
    fn cached_list_uses_the_saved_account_identity() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let input: crate::accounts::Input = serde_json::from_value(json!({
            "name": "Blog", "remember": false,
            "settings": {"site": "https://a.example.org/", "user": "alice", "password": "x", "route": "wp",
                "host": "", "port": 21, "login": "", "secret": "", "folder": "", "public": ""}
        }))
        .unwrap();
        let account = crate::accounts::save(root, input).unwrap()["id"].as_str().unwrap().to_owned();
        assert_eq!(list_for(root, &account, "pages", 0, 10, true).unwrap(), Window { posts: vec![], more: false });
        fs::create_dir_all(root.join(sync::DIR)).unwrap();
        let site = crate::network::endpoint("https://a.example.org/").unwrap().to_string();
        let mut cache = Cache { version: sync::CACHE_VERSION, site, user: "alice".into(), ..Cache::default() };
        cache.posts.push(sync::cached(&item("page", 4, M)).unwrap());
        sync::store_cache(&files(root, &account, Kind::Pages).0, &cache).unwrap();
        let w = list_for(root, &account, "pages", 0, 10, true).unwrap();
        assert_eq!(w.posts[0].slug, "item-4");
        assert!(list_for(root, &account, "posts", 0, 10, true).unwrap().posts.is_empty());
        cache.user = "bob".into();
        sync::store_cache(&files(root, &account, Kind::Pages).0, &cache).unwrap();
        assert!(list_for(root, &account, "pages", 0, 10, true).unwrap().posts.is_empty());
    }

    const GET1: &str = "GET /wp-json/wp/v2/posts/1?context=edit ";
    const POST1: &str = "POST /wp-json/wp/v2/posts/1?context=edit ";

    #[test]
    fn quick_edit_rereads_writes_once_and_verifies() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (srv, c) = setup();
        seed(root, &c, Kind::Posts, &[(1, M), (2, "2026-02-01T00:00:00")]);
        let now = item("post", 1, M);
        let mut done = now.clone();
        done["slug"] = json!("%e4%b8%ad-new");
        done["categories"] = json!([4, 3]);
        done["tags"] = json!([]);
        done["date_gmt"] = json!("2025-12-31T23:00:00");
        done["modified_gmt"] = json!("2026-03-02T00:00:00");
        let t = serve(srv, vec![step(GET1, 200, now), step(POST1, 200, done)]);
        let ch = changes(json!({"slug": "中-new", "categories": [3, 4, 3], "tags": [], "date_gmt": "2025-12-31T23:00:00"}));
        let r = update_with(root, ACCOUNT, &c, Kind::Posts, 1, &format!("{M}Z"), &ch, true).unwrap();
        let log = t.join().unwrap();
        assert_eq!(log.len(), 2);
        let sent: Value = serde_json::from_slice(&log[1].1).unwrap();
        assert_eq!(sent, json!({"slug": "中-new", "categories": [3, 4], "tags": [], "date_gmt": "2025-12-31T23:00:00"}));
        assert_eq!((r.slug.as_str(), r.post.modified.as_str()), ("%e4%b8%ad-new", "2026-03-02T00:00:00"));
        assert_eq!(r.post.category_ids, vec![4, 3]);
        let cache = stored(root, Kind::Posts);
        assert_eq!(cache.posts[0].id, 1, "re-sorted by the new modification time");
        assert_eq!(cache.posts[0].slug, "%e4%b8%ad-new");

        // Already in place: nothing is written.
        let (srv, c) = setup();
        let mut same = item("post", 1, M);
        same["slug"] = json!("keep");
        let t = serve(srv, vec![step(GET1, 200, same)]);
        let r = update_with(root, ACCOUNT, &c, Kind::Posts, 1, M, &changes(json!({"slug": "keep"})), true).unwrap();
        assert_eq!(r.slug, "keep");
        assert_eq!(t.join().unwrap().len(), 1);
    }

    #[test]
    fn quick_edit_reports_conflicts_and_unclear_writes_without_retry() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let slug = changes(json!({"slug": "fresh"}));
        let run = |steps: Vec<Step>, kind: Kind, ch: &Changes| {
            let (srv, c) = setup();
            let t = serve(srv, steps);
            let r = update_with(root, ACCOUNT, &c, kind, 1, M, ch, true);
            (r, t.join().unwrap())
        };
        let (r, _) = run(vec![step(GET1, 200, item("post", 1, "2026-03-01T10:00:01"))], Kind::Posts, &slug);
        assert_eq!(r.unwrap_err(), "conflict");
        let (r, _) = run(vec![step(GET1, 404, json!({}))], Kind::Posts, &slug);
        assert_eq!(r.unwrap_err(), "missing");
        let (r, _) = run(vec![step(GET1, 200, item("page", 1, M))], Kind::Posts, &slug);
        assert_eq!(r.unwrap_err(), "response", "wrong type");
        let mut trash = item("post", 1, M);
        trash["status"] = json!("trash");
        assert_eq!(run(vec![step(GET1, 200, trash)], Kind::Posts, &slug).0.unwrap_err(), "status");
        // Date rules per status, checked before any write.
        let future = changes(json!({"date_gmt": "2099-01-01T00:00:00"}));
        assert_eq!(run(vec![step(GET1, 200, item("post", 1, M))], Kind::Posts, &future).0.unwrap_err(), "date");
        let mut sched = item("post", 1, M);
        sched["status"] = json!("future");
        let past = changes(json!({"date_gmt": "2020-01-01T00:00:00"}));
        assert_eq!(run(vec![step(GET1, 200, sched)], Kind::Posts, &past).0.unwrap_err(), "date");
        // One write, whatever happens to it.
        for (code, want) in [(0, "unconfirmed"), (500, "unconfirmed"), (400, "rejected"), (401, "auth"), (403, "blocked")] {
            let (r, log) = run(vec![step(GET1, 200, item("post", 1, M)), step(POST1, code, json!({}))], Kind::Posts, &slug);
            assert_eq!(r.unwrap_err(), want, "{code}");
            assert_eq!(log.len(), 2);
        }
        let ok = |slug: &str, status: &str| {
            let mut v = item("post", 1, "2026-03-05T00:00:00");
            v["slug"] = json!(slug);
            v["status"] = json!(status);
            v
        };
        let (r, _) = run(vec![step(GET1, 200, item("post", 1, M)), step(POST1, 200, ok("fresh-2", "publish"))], Kind::Posts, &slug);
        assert_eq!(r.unwrap_err(), "slug_taken");
        let (r, _) = run(vec![step(GET1, 200, item("post", 1, M)), step(POST1, 200, ok("other", "publish"))], Kind::Posts, &slug);
        assert_eq!(r.unwrap_err(), "unverified");
        let (r, _) = run(vec![step(GET1, 200, item("post", 1, M)), step(POST1, 200, ok("fresh", "draft"))], Kind::Posts, &slug);
        assert_eq!(r.unwrap_err(), "unverified", "status changed");
        let (r, _) = run(vec![step(GET1, 200, item("post", 1, M)), step(POST1, 200, json!({"id": 2}))], Kind::Posts, &slug);
        assert_eq!(r.unwrap_err(), "unconfirmed");
        // Pages use their own route and cache.
        let mut page = item("page", 1, "2026-03-05T00:00:00");
        page["slug"] = json!("fresh");
        let (r, _) = run(
            vec![step("GET /wp-json/wp/v2/pages/1?context=edit ", 200, item("page", 1, M)),
                 step("POST /wp-json/wp/v2/pages/1?context=edit ", 200, page)],
            Kind::Pages,
            &slug,
        );
        assert_eq!(r.unwrap().slug, "fresh");
    }

    #[test]
    fn quick_edit_is_busy_while_a_bulk_update_runs() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (srv, c) = setup();
        let t = serve(srv, vec![]);
        fs::create_dir_all(root.join(sync::DIR)).unwrap();
        let held = File::options().create(true).truncate(false).write(true)
            .open(root.join(sync::DIR).join(format!("{ACCOUNT}.bulk.lock"))).unwrap();
        held.try_lock().unwrap();
        let r = update_with(root, ACCOUNT, &c, Kind::Posts, 1, M, &changes(json!({"slug": "x"})), true);
        assert_eq!(r.unwrap_err(), "busy");
        drop(held);
        assert!(t.join().unwrap().is_empty());
    }
}
