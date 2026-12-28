//! Read-only WordPress article sync (`network::sync`).
//!
//! * `sync_posts({accountId, full?})` lists the account's posts
//!   (`context=edit`, every non-trash status) newest-modified first. Results
//!   are cached per account in `<Drafts>/sync/<accountId>.json`; later calls
//!   only page until they reach posts older than the cached watermark, so an
//!   unchanged site costs one request. `full: true` rebuilds the cache, which
//!   also drops posts that were deleted or trashed on the server.
//! * `import_post({accountId, postId})` always creates a *new* local draft
//!   from a fresh `GET`, linked to the post through `<id>.remote`, so a later
//!   publish runs the normal conflict preflight. Existing drafts are never
//!   touched.
//! * `reconcile_post({accountId, postId, id})` links an unlinked or pending
//!   local draft to a post after an exact content match. Pending sends with a
//!   saved submission must also match its submitted fields. A mismatch leaves
//!   the local link state intact.
//!
//! * `cached_posts({accountId})` returns the same list from the local cache
//!   without any network access (offline library). A missing cache, or one
//!   made for a different site / user than the saved account now names,
//!   returns `[]`.
//!
//! Each post carries `modified` (raw `modified_gmt`, no `Z`, the value
//! `bulk_update` expects), `date` (raw `date_gmt` or `null`), `author`,
//! `categoryIds`, `tagIds`, `link` (public HTTPS URL or `null`) and
//! `thumbnail` (featured image HTTPS URL or `null`, looked up once per media
//! id with `media?include=`).
//!
//! Nothing here ever writes to the server: only `GET` requests are sent.
//! (Confirmed bulk edits live in the [`bulk`] submodule.)
//!
//! 唯讀 WordPress 文章同步：增量快取文章清單、匯入為新的連結草稿、
//! 只有在內容完全相符時才把待確認／未連結草稿連到遠端文章。
//! 永不寫入伺服器，也不覆寫任何既有草稿。
use super::{client, digest, part_image, resolve, response, state, validate, version, write_state};
use super::{Settings, State};
mod opening;
pub use opening::*;
use crate::store;
use reqwest::{blocking::Client, Url};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::{BTreeMap, HashMap},
    fs::{self, File},
    io,
    path::{Path, PathBuf},
};

type Result<T> = std::result::Result<T, &'static str>;

const PER_PAGE: usize = 100;
/// Hard cap on pages per sync (10 000 posts) so a huge or misbehaving site
/// cannot keep the sync running forever.
const MAX_PAGES: u32 = 100;
pub(super) const DIR: &str = "sync";
/// Cache layout version; an older cache lacks link / thumbnail metadata for
/// unchanged posts, so it is rebuilt by the next sync.
pub(super) const CACHE_VERSION: u32 = 2;

#[path = "bulk.rs"]
pub mod bulk;

/// One remote post as returned to the front end.
#[derive(Debug, Serialize, PartialEq)]
pub struct Post {
    pub id: u64,
    pub title: String,
    pub html: String,
    pub status: String,
    /// `modified_gmt` as ISO 8601 UTC (`2026-01-01T00:00:00Z`).
    pub updated: String,
    pub categories: Vec<String>,
    pub tags: Vec<String>,
    /// Raw `modified_gmt` (no zone): the `modified` value `bulk_update` expects.
    pub modified: String,
    /// Raw `date_gmt` (no zone), if the server sent one.
    pub date: Option<String>,
    pub author: u64,
    #[serde(rename = "categoryIds")]
    pub category_ids: Vec<u64>,
    #[serde(rename = "tagIds")]
    pub tag_ids: Vec<u64>,
    /// Public HTTPS permalink.
    pub link: Option<String>,
    /// Featured image HTTPS URL (thumbnail size when available).
    pub thumbnail: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Default)]
pub(super) struct Cached {
    #[serde(default)]
    pub(super) date_gmt: Option<String>,
    pub(super) id: u64,
    pub(super) title: String,
    pub(super) html: String,
    pub(super) status: String,
    /// Raw `modified_gmt` (no zone), compared lexicographically.
    pub(super) modified: String,
    pub(super) categories: Vec<u64>,
    pub(super) tags: Vec<u64>,
    #[serde(default)]
    pub(super) author: u64,
    #[serde(default)]
    pub(super) featured: u64,
    #[serde(default)]
    pub(super) link: Option<String>,
    /// URL slug (`post_name`); empty in caches written before it was kept.
    #[serde(default)]
    pub(super) slug: String,
}

#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
pub(super) struct Cache {
    pub(super) version: u32,
    pub(super) site: String,
    pub(super) user: String,
    pub(super) watermark: String,
    pub(super) posts: Vec<Cached>,
    pub(super) categories: BTreeMap<u64, String>,
    pub(super) tags: BTreeMap<u64, String>,
    /// Featured media id → HTTPS URL (`""` when the media has no usable URL,
    /// so it is not looked up again).
    pub(super) media: BTreeMap<u64, String>,
}

/// Authenticated read-only view of `wp-json/wp/v2/`.
pub(super) struct Remote<'a> {
    c: &'a Settings,
    site: Url,
    base: Url,
    http: Client,
    last_http: std::cell::Cell<u16>,
    explicit: std::cell::Cell<bool>,
}

impl<'a> Remote<'a> {
    pub(super) fn new(c: &'a Settings) -> Result<Self> {
        let site = validate(c)?;
        let base = site.join("wp-json/wp/v2/").map_err(|_| "url")?;
        Ok(Self {
            c,
            site,
            base,
            http: client()?,
            last_http: Default::default(),
            explicit: Default::default(),
        })
    }
    /// `GET` a route; returns the JSON body and `X-WP-TotalPages` if present.
    fn get(&self, route: &str) -> Result<(Value, Option<u32>)> {
        let any = route.starts_with("posts?") && route.contains("&status=any&");
        if any && self.explicit.get() {
            return self.get(&route.replace("&status=any&", "&status=publish,draft,pending,private,future&"));
        }
        self.last_http.set(0);
        let r = self
            .http
            .get(self.base.join(route).map_err(|_| "url")?)
            .basic_auth(&self.c.user, Some(&self.c.password))
            .send()
            .map_err(|_| "network")?;
        if !r.status().is_success() {
            self.last_http.set(r.status().as_u16());
            // Only change this GET when WP specifically rejects the status parameter.
            if any && r.status().as_u16() == 400 {
                use std::io::Read;
                if let Ok(body) = serde_json::from_reader::<_, Value>(r.take(65536)) {
                    if body["code"] == "rest_invalid_param" && body["data"]["params"].get("status").is_some() {
                        self.explicit.set(true);
                        return self.get(route);
                    }
                }
                return Err("http");
            }
        }
        let pages = r
            .headers()
            .get("x-wp-totalpages")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse().ok());
        Ok((response(r)?, pages))
    }
    fn post(&self, id: u64) -> Result<Value> {
        let (v, _) = self.get(&format!("posts/{id}?context=edit"))?;
        if !super::matches_item(&v, "post", id) {
            return Err("response");
        }
        Ok(v)
    }
}

pub(super) fn valid_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|u| u.to_string() == id)
}

/// Saved account → settings with remembered secrets filled in. Never touches
/// the network.
pub(super) fn connect(root: &Path, account: &str) -> Result<Settings> {
    if !valid_id(account) {
        return Err("account");
    }
    let raw = crate::accounts::settings_for(root, account)?;
    resolve(root, Some(account), raw)
}

fn ids(v: &Value) -> Vec<u64> {
    v.as_array()
        .map(|a| a.iter().filter_map(Value::as_u64).collect())
        .unwrap_or_default()
}

pub(super) fn cached(item: &Value) -> Result<Cached> {
    let id = item["id"].as_u64().filter(|v| *v > 0).ok_or("response")?;
    let text = |v: &Value| v.as_str().map(str::to_owned).ok_or("response");
    Ok(Cached {
        date_gmt: item["date_gmt"].as_str().map(str::to_owned),
        id,
        title: text(&item["title"]["raw"])?,
        html: text(&item["content"]["raw"])?,
        status: text(&item["status"])?,
        modified: text(&item["modified_gmt"])?,
        categories: ids(&item["categories"]),
        tags: ids(&item["tags"]),
        author: item["author"].as_u64().unwrap_or(0),
        featured: item["featured_media"].as_u64().unwrap_or(0),
        link: super::public_link(item),
        slug: item["slug"].as_str().unwrap_or("").to_owned(),
    })
}

/// A plain public HTTPS URL, else `None`.
fn https(v: &Value) -> Option<String> {
    let url = Url::parse(v.as_str()?).ok()?;
    (url.scheme() == "https" && url.username().is_empty() && url.password().is_none())
        .then(|| url.to_string())
}

/// Look up featured image URLs for media ids not yet cached.
pub(super) fn media(remote: &Remote, wanted: &[u64], urls: &mut BTreeMap<u64, String>) -> Result<()> {
    let mut missing: Vec<u64> = wanted
        .iter()
        .copied()
        .filter(|i| *i > 0 && !urls.contains_key(i))
        .collect();
    missing.sort_unstable();
    missing.dedup();
    for chunk in missing.chunks(PER_PAGE) {
        let list = chunk.iter().map(u64::to_string).collect::<Vec<_>>().join(",");
        let (v, _) = remote.get(&format!(
            "media?include={list}&per_page={PER_PAGE}&_fields=id,source_url,media_details"
        ))?;
        for m in v.as_array().ok_or("response")? {
            let Some(id) = m["id"].as_u64() else { continue };
            let url = https(&m["media_details"]["sizes"]["thumbnail"]["source_url"])
                .or_else(|| https(&m["media_details"]["sizes"]["medium"]["source_url"]))
                .or_else(|| https(&m["source_url"]))
                .unwrap_or_default();
            urls.insert(id, url);
        }
        // Ids the server did not return (deleted, not visible) stay unknown
        // as "" so an unchanged site does not ask again.
        for id in chunk {
            urls.entry(*id).or_default();
        }
    }
    Ok(())
}

/// Front-end view of the cache.
fn posts_of(cache: &Cache) -> Vec<Post> {
    cache.posts.iter().map(|p| post_of(cache, p)).collect()
}

/// Front-end view of one cached post, with names / thumbnail from `cache`.
pub(super) fn post_of(cache: &Cache, p: &Cached) -> Post {
    let name = |map: &BTreeMap<u64, String>, list: &[u64]| -> Vec<String> {
        list.iter().filter_map(|i| map.get(i).cloned()).collect()
    };
    Post {
        id: p.id,
        title: p.title.clone(),
        html: p.html.clone(),
        status: p.status.clone(),
        updated: if p.modified.is_empty() || p.modified.ends_with('Z') {
            p.modified.clone()
        } else {
            format!("{}Z", p.modified)
        },
        categories: name(&cache.categories, &p.categories),
        tags: name(&cache.tags, &p.tags),
        modified: p.modified.trim_end_matches('Z').to_owned(),
        date: p.date_gmt.clone(),
        author: p.author,
        category_ids: p.categories.clone(),
        tag_ids: p.tags.clone(),
        link: p.link.clone(),
        thumbnail: cache.media.get(&p.featured).filter(|u| !u.is_empty()).cloned(),
    }
}

/// Saved account's site endpoint and user, from stored settings only (no
/// secrets, no network).
pub(super) fn identity(root: &Path, account: &str) -> Result<(String, String)> {
    if !valid_id(account) {
        return Err("account");
    }
    let raw = crate::accounts::settings_for(root, account)?;
    let site = super::endpoint(raw["site"].as_str().unwrap_or(""))?;
    Ok((site.to_string(), raw["user"].as_str().unwrap_or("").to_owned()))
}

/// The cached list for an account; never touches the network.
pub fn cached_posts_for(root: &Path, account: &str) -> Result<Vec<Post>> {
    let (site, user) = identity(root, account)?;
    // An older cache layout is still shown offline, only without the newer
    // metadata; the next sync rebuilds it.
    let cache = load(&cache_path(root, account));
    if cache.site != site || cache.user != user {
        return Ok(Vec::new());
    }
    Ok(posts_of(&cache))
}

// Return only vocabulary and the selected post's IDs to the properties bar.
// Never send article bodies, account credentials or other sites' cached data.
pub(super) fn cached_terms_for(root: &Path, account: &str, post: u64) -> Result<Value> {
    let (site, user) = identity(root, account)?;
    let cache = load(&cache_path(root, account));
    if cache.site != site || cache.user != user {
        return Ok(Value::Null);
    }
    let terms = |items: &BTreeMap<u64, String>| {
        items.iter().map(|(id, name)| json!({"id": id, "name": name})).collect::<Vec<_>>()
    };
    let selected = cache.posts.iter().find(|p| p.id == post && post != 0).map(|p| {
        json!({"id": p.id, "status": p.status, "date": p.date_gmt,
               "categories": p.categories, "tags": p.tags, "slug":p.slug, "link":p.link})
    });
    Ok(json!({"categories": terms(&cache.categories), "tags": terms(&cache.tags), "post": selected}))
}

#[tauri::command]
pub async fn cached_terms(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    post: u64,
) -> Result<Value> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || cached_terms_for(&root, &account_id, post))
        .await
        .map_err(|_| "disk")?
}

/// Run `f` on the account's cache under the sync lock, if the cache belongs
/// to `site` / `user`. Returns `false` (without waiting) when a sync is
/// running or there is no matching cache: the next sync refreshes anyway.
pub(super) fn update_cache(
    root: &Path,
    account: &str,
    site: &str,
    user: &str,
    f: impl FnOnce(&mut Cache),
) -> bool {
    if !valid_id(account) {
        return false;
    }
    let dir = root.join(DIR);
    let Ok(lock) = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(format!("{account}.lock")))
    else {
        return false;
    };
    if lock.try_lock().is_err() {
        return false;
    }
    let path = cache_path(root, account);
    let mut cache = load(&path);
    if cache.site != site || cache.user != user || cache.posts.is_empty() {
        return false;
    }
    f(&mut cache);
    store_cache(&path, &cache).is_ok()
}

/// Term names come HTML-escaped from the REST API.
fn unescape(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#039;", "'")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}

pub(super) fn cache_path(root: &Path, account: &str) -> PathBuf {
    root.join(DIR).join(format!("{account}.json"))
}

pub(super) fn load(path: &Path) -> Cache {
    // A missing or unreadable cache only costs a full sync.
    File::open(path)
        .ok()
        .and_then(|f| serde_json::from_reader(io::BufReader::new(f)).ok())
        .unwrap_or_default()
}

pub(super) fn store_cache(path: &Path, cache: &Cache) -> Result<()> {
    let dir = path.parent().ok_or("disk")?;
    let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "disk")?;
    serde_json::to_writer(io::BufWriter::new(&mut tmp), cache).map_err(|_| "disk")?;
    tmp.as_file().sync_all().map_err(|_| "disk")?;
    tmp.persist(path).map_err(|_| "disk")?;
    Ok(())
}

/// Look up names for term ids not yet cached (`include=`, 100 per request).
pub(super) fn terms(
    remote: &Remote,
    taxonomy: &str,
    wanted: &[u64],
    names: &mut BTreeMap<u64, String>,
) -> Result<()> {
    let mut missing: Vec<u64> = wanted
        .iter()
        .copied()
        .filter(|i| !names.contains_key(i))
        .collect();
    missing.sort_unstable();
    missing.dedup();
    for chunk in missing.chunks(PER_PAGE) {
        let list = chunk
            .iter()
            .map(u64::to_string)
            .collect::<Vec<_>>()
            .join(",");
        let (v, _) = remote.get(&format!(
            "{taxonomy}?include={list}&per_page={PER_PAGE}&_fields=id,name"
        ))?;
        for t in v.as_array().ok_or("response")? {
            if let (Some(id), Some(name)) = (t["id"].as_u64(), t["name"].as_str()) {
                names.insert(id, unescape(name));
            }
        }
    }
    Ok(())
}

/// Sync with already-resolved settings (the command resolves the account).
#[cfg(test)]
pub(crate) fn sync_with(root: &Path, account: &str, c: &Settings, full: bool) -> Result<Vec<Post>> {
    fetch_posts(root, account, c, full, None)
}

// A bounded read always starts at the newest post. Its result is a window,
// not proof that every change since the last complete sync has been seen.
#[cfg(test)]
fn fetch_posts(root: &Path, account: &str, c: &Settings, full: bool, limit: Option<usize>) -> Result<Vec<Post>> {
    sync_report(root, account, c, full, limit, &mut SyncInfo::default())
}

#[derive(Default)]
struct SyncInfo {
    failed_page: Option<(u32,u16)>,
    warnings: Vec<(&'static str,u16)>,
}

fn sync_report(root: &Path, account: &str, c: &Settings, full: bool, limit: Option<usize>, info: &mut SyncInfo) -> Result<Vec<Post>> {
    if !valid_id(account) {
        return Err("account");
    }
    if let Some(n) = limit {
        if full || !matches!(n, 20 | 50 | 100 | 500 | 1000 | 3000) {
            return Err("options");
        }
    }
    let remote = Remote::new(c)?;
    let dir = root.join(DIR);
    fs::create_dir_all(&dir).map_err(|_| "disk")?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(format!("{account}.lock")))
        .map_err(|_| "disk")?;
    lock.try_lock().map_err(|_| "busy")?;
    let path = cache_path(root, account);
    let mut cache = load(&path);
    let full = full
        || cache.site != remote.site.as_str()
        || cache.user != c.user
        || cache.version != CACHE_VERSION
        || (limit.is_none() && cache.watermark.is_empty());
    if full {
        cache = Cache {
            version: CACHE_VERSION,
            site: remote.site.to_string(),
            user: c.user.clone(),
            ..Cache::default()
        };
    }
    let mut fresh: HashMap<u64, Cached> = HashMap::new();
    let per_page = limit.unwrap_or(PER_PAGE).min(PER_PAGE);
    'pages: for page in 1..=MAX_PAGES {
        let (v, total) = remote.get(&format!(
            "posts?context=edit&status=any&orderby=modified&order=desc&per_page={per_page}&page={page}"
        )).inspect_err(|_| {
            info.failed_page = Some((page, remote.last_http.get()));
        })?;
        let items = v.as_array().ok_or("response")?;
        for item in items.iter().take(per_page) {
            let p = cached(item)?;
            if limit.is_none() && !full && p.modified < cache.watermark {
                // Ordered by modification: everything after this is unchanged.
                break 'pages;
            }
            fresh.insert(p.id, p);
        }
        if limit.is_some_and(|n| page as usize * per_page >= n) {
            break;
        }
        let finished = total.map_or(items.len() < per_page, |t| page >= t);
        if finished {
            break;
        }
        if full && (page == MAX_PAGES || items.is_empty()) {
            return Err("response");
        }
    }
    let cats: Vec<u64> = fresh
        .values()
        .flat_map(|p| p.categories.iter().copied())
        .collect();
    let tags: Vec<u64> = fresh
        .values()
        .flat_map(|p| p.tags.iter().copied())
        .collect();
    // Failed metadata lookups stay uncached and can be filled on the next sync.
    for (kind, ids, names) in [
        ("categories", &cats, &mut cache.categories),
        ("tags", &tags, &mut cache.tags),
    ] {
        if terms(&remote, kind, ids, names).is_err() {
            info.warnings.push((kind, remote.last_http.get()));
        }
    }
    let featured: Vec<u64> = fresh.values().map(|p| p.featured).collect();
    if media(&remote, &featured, &mut cache.media).is_err() {
        info.warnings.push(("media", remote.last_http.get()));
    }
    if remote.explicit.get() {
        info.warnings.push(("statuses", 0));
    }
    if let Some(top) = fresh.values().map(|p| p.modified.clone()).max() {
        if limit.is_none() && top > cache.watermark {
            cache.watermark = top;
        }
    }
    let selected = limit.map(|_| fresh.keys().copied().collect::<std::collections::HashSet<_>>());
    cache.posts.retain(|p| !fresh.contains_key(&p.id));
    cache.posts.extend(fresh.into_values());
    cache
        .posts
        .sort_by(|a, b| b.modified.cmp(&a.modified).then(b.id.cmp(&a.id)));
    store_cache(&path, &cache)?;
    if let Some(ids) = selected {
        cache.posts.retain(|p| ids.contains(&p.id));
    }
    Ok(posts_of(&cache))
}

/// Import with already-resolved settings: a new draft plus its link state.
pub(crate) fn import_with(root: &Path, c: &Settings, post: u64) -> Result<store::Draft> {
    if post == 0 {
        return Err("post");
    }
    let remote = Remote::new(c)?;
    let item = remote.post(post)?;
    import_linked(root, &remote.site, "post", "posts", &item)
}

pub(crate) fn import_linked(root: &Path, site: &Url, kind: &str, base: &str, item: &Value) -> Result<store::Draft> {
    let p = cached(item)?;
    let id = uuid::Uuid::new_v4().to_string();
    fs::create_dir_all(root).map_err(|_| "disk")?;
    let link = root.join(format!("{id}.remote"));
    // Link first: a fresh uuid cannot collide with an existing draft.
    write_state(
        &link,
        &State {
            site: site.to_string(),
            post: p.id,
            version: version(item)?,
            kind: kind.into(),
            base: base.into(),
            link: super::public_link(item),
            ..State::default()
        },
    )?;
    let draft = store::Draft {
        id,
        title: p.title,
        html: p.html,
        revision: 0,
        updated: 0,
    };
    store::save(root, draft).map_err(|_| {
        let _ = fs::remove_file(&link);
        "disk"
    })
}

/// Same key as `network::publish` uses for uploaded images.
#[cfg(test)]
pub(super) fn image_key(site: &Url, c: &Settings, bytes: &[u8]) -> String {
    image_key_of(site, c, &digest(bytes))
}
/// [`image_key`] from the SHA-256 of the image bytes.
pub(super) fn image_key_of(site: &Url, c: &Settings, hash: &str) -> String {
    if let Some((port, _)) = super::transfer::file_ports(c) {
        return image_digest(site, c, hash, &c.host.trim().to_ascii_lowercase(), port);
    }
    image_digest(site, c, hash, &c.host, c.port)
}

fn image_digest(site: &Url, c: &Settings, hash: &str, host: &str, port: u16) -> String {
    digest(json!([site.as_str(), c.route, host, port, c.login, c.folder, c.public, hash])
        .to_string().as_bytes())
}

/// The final key is used for new staging markers. Older versions hashed the
/// literal host and port. Keep those aliases for lookup, never crossing a
/// non-default port, login, protocol, site, folder or public base.
pub(super) fn image_keys(site: &Url, c: &Settings, hash: &str) -> Vec<String> {
    let canonical = image_key_of(site, c, hash);
    if let Some((port, default)) = super::transfer::file_ports(c) {
        let mut keys = Vec::new();
        let host = c.host.trim();
        let lower = host.to_ascii_lowercase();
        let upper = host.to_ascii_uppercase();
        let mut seen = Vec::new();
        for alias in [c.host.as_str(), host, &lower, &upper] {
            if seen.contains(&alias) {
                continue;
            }
            seen.push(alias);
            for legacy_port in [port, 0] {
                if legacy_port == 0 && port != default {
                    continue;
                }
                if alias != lower || legacy_port != port {
                    keys.push(image_digest(site, c, hash, alias, legacy_port));
                }
            }
        }
        keys.push(canonical);
        return keys;
    }
    let mut keys = vec![canonical];
    if c.route == "wp" {
        let plain = Settings { route: "wp".into(), port: 21, ..Default::default() };
        let key = image_key_of(site, &plain, hash);
        if key != keys[0] {
            keys.push(key);
        }
    }
    keys
}
/// Recorded public URL of a picture, whichever key it was stored under.
pub(super) fn uploaded<'a>(s: &'a State, keys: &[String]) -> Option<&'a String> {
    keys.iter().find_map(|k| s.images.get(k))
}

const DATA: &str = "data:image/";
const ATTACHMENT: &str = "attachments/";

/// Length of an image source starting at `src`, matching what `parts.js`
/// extracts: a base64 `data:image/<png|jpeg|gif|webp|avif>` URL (any case) or a
/// local `attachments/<sha256>.<png|jpg|webp|gif|avif>` path.
fn source_len(src: &str) -> Option<usize> {
    let bytes = src.as_bytes();
    if bytes
        .get(..DATA.len())?
        .eq_ignore_ascii_case(DATA.as_bytes())
    {
        let rest = &src[DATA.len()..];
        let semi = rest.bytes().take(5).position(|b| b == b';')?;
        if !matches!(
            rest[..semi].to_ascii_lowercase().as_str(),
            "png" | "jpeg" | "gif" | "webp" | "avif"
        ) || !rest.get(semi..semi + 8)?.eq_ignore_ascii_case(";base64,")
        {
            return None;
        }
        let body = &rest.as_bytes()[semi + 8..];
        let mut n = body
            .iter()
            .take_while(|b| b.is_ascii_alphanumeric() || **b == b'+' || **b == b'/')
            .count();
        if n == 0 {
            return None;
        }
        n += body[n..].iter().take_while(|b| **b == b'=').count();
        return Some(DATA.len() + semi + 8 + n);
    }
    let rest = src.strip_prefix(ATTACHMENT)?.as_bytes();
    if rest.len() < 66
        || !rest[..64]
            .iter()
            .all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
        || rest[64] != b'.'
    {
        return None;
    }
    let ext = rest[65..]
        .iter()
        .take_while(|b| b.is_ascii_alphanumeric())
        .count();
    matches!(
        &rest[65..65 + ext],
        b"png" | b"jpg" | b"webp" | b"gif" | b"avif"
    )
    .then_some(ATTACHMENT.len() + 65 + ext)
}

/// The content `publish` would send for `html`: every image source whose
/// upload is recorded in `s.images` replaced by its (escaped) public URL.
/// Unknown images stay verbatim, so they can never produce a false match.
fn expected_html(root: &Path, site: &Url, c: &Settings, s: &State, html: &str) -> String {
    let lower = html.to_ascii_lowercase();
    let mut out = String::with_capacity(html.len());
    let mut cursor = 0;
    let mut from = 0;
    loop {
        let next = [DATA, ATTACHMENT]
            .iter()
            .filter_map(|p| lower[from..].find(p))
            .min();
        let Some(found) = next else { break };
        let start = from + found;
        let Some(len) = source_len(&html[start..]) else {
            from = start + 1;
            continue;
        };
        let end = start + len;
        if let Ok((_, _, bytes)) = part_image(root, &html[start..end]) {
            if let Some(url) = uploaded(s, &image_keys(site, c, &digest(&bytes))) {
                out.push_str(&html[cursor..start]);
                out.push_str(
                    &url.replace('&', "&amp;")
                        .replace('\'', "&#39;")
                        .replace('"', "&quot;"),
                );
                cursor = end;
            }
        }
        from = end;
    }
    out.push_str(&html[cursor..]);
    out
}

/// Reconcile with already-resolved settings.
pub(crate) fn reconcile_with(root: &Path, c: &Settings, post: u64, id: &str) -> Result<Value> {
    reconcile(root, c, post, id, false)
}

pub(crate) fn reconcile_pending_with(root: &Path, c: &Settings, post: u64, id: &str) -> Result<Value> {
    reconcile(root, c, post, id, true)
}

fn reconcile(root: &Path, c: &Settings, post: u64, id: &str, pending_only: bool) -> Result<Value> {
    if !valid_id(id) {
        return Err("disk");
    }
    if post == 0 {
        return Err("post");
    }
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join(format!("{id}.lock")))
        .map_err(|_| "disk")?;
    lock.try_lock().map_err(|_| "busy")?;
    let mut s = state(root, id)?;
    if pending_only && (!s.pending || s.submitted.is_empty()) {
        return Err("post");
    }
    if s.post != 0 && !s.pending {
        return if s.post == post {
            Ok(json!({"linked": true, "post": post, "already": true}))
        } else {
            Err("linked")
        };
    }
    if s.post != 0 && s.post != post {
        return Err("conflict");
    }
    let remote = Remote::new(c)?;
    if !s.site.is_empty() && s.site != remote.site.as_str() {
        return Err("site");
    }
    let kind = super::content_kind(&s);
    if !pending_only && kind != "post" {
        return Err("kind");
    }
    let base = super::content_base(c, &s, kind)?;
    let route = super::item_route(&base, post);
    let (item, _) = remote.get(&format!("{route}?context=edit"))?;
    if !super::matches_item(&item, kind, post) {
        return Err("response");
    }
    let p = cached(&item)?;
    let remote_version = version(&item)?;
    let matched = if s.submitted.is_empty() {
        let draft = store::read(&root.join(format!("{id}.json"))).map_err(|_| "disk")?;
        p.title == draft.title && p.html == expected_html(root, &remote.site, c, &s, &draft.html)
    } else {
        remote_version != s.version && super::submitted_matches(&s, &item)
    };
    if !matched {
        return Ok(json!({"linked": false, "post": post, "reason": "mismatch"}));
    }
    s.site = remote.site.to_string();
    s.post = post;
    s.version = remote_version;
    s.pending = false;
    s.submitted.clear();
    s.submitted_fields.clear();
    s.link = super::public_link(&item);
    write_state(&root.join(format!("{id}.remote")), &s)?;
    let mut result = json!({"linked": true, "post": post, "status": p.status});
    if let Some(link) = s.link { result["link"] = Value::String(link); }
    Ok(result)
}

pub fn import_post_for(root: &Path, account: &str, post: u64) -> Result<store::Draft> {
    let c = connect(root, account)?;
    import_with(root, &c, post)
}
pub fn reconcile_post_for(root: &Path, account: &str, post: u64, id: &str) -> Result<Value> {
    let c = connect(root, account)?;
    reconcile_with(root, &c, post, id)
}

#[derive(Serialize)]
#[serde(untagged)]
pub enum SyncReply {
    Posts(Vec<Post>),
    Report { posts: Vec<Post>, warnings: Vec<(&'static str,u16)> },
}

fn sync_error(info: &SyncInfo, error: &str) -> String {
    match info.failed_page {
        Some((page, status)) if status >= 300 => format!("posts:{page}:{status}"),
        _ => error.to_owned(),
    }
}

/// Older callers consume a plain array. Article Center requests diagnostics.
#[tauri::command]
pub async fn sync_posts(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    full: Option<bool>,
    limit: Option<usize>,
    details: Option<bool>,
) -> std::result::Result<SyncReply, String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let c = connect(&root, &account_id)?;
        let mut info = SyncInfo::default();
        let result = sync_report(&root, &account_id, &c, full.unwrap_or(false), limit, &mut info);
        if details == Some(true) {
            let posts = result.map_err(|e| sync_error(&info, e))?;
            Ok(SyncReply::Report { posts, warnings: info.warnings })
        } else {
            Ok(SyncReply::Posts(result?))
        }
    })
    .await
    .map_err(|_| "network")?
}

/// `invoke('cached_posts',{accountId})`: the `sync_posts` list from the local
/// cache, without network access.
#[tauri::command]
pub async fn cached_posts(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
) -> Result<Vec<Post>> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || cached_posts_for(&root, &account_id))
        .await
        .map_err(|_| "disk")?
}

/// `invoke('import_post',{accountId, postId})`.
#[tauri::command]
pub async fn import_post(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    post_id: u64,
) -> Result<store::Draft> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || import_post_for(&root, &account_id, post_id))
        .await
        .map_err(|_| "network")?
}

/// `invoke('reconcile_post',{accountId, postId, id})`.
#[tauri::command]
pub async fn reconcile_post(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    post_id: u64,
    id: String,
) -> Result<Value> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        reconcile_post_for(&root, &account_id, post_id, &id)
    })
    .await
    .map_err(|_| "network")?
}

#[cfg(test)]
mod tests;
