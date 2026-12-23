//! `center_search` and `center_trash` (part of [`super`], the article
//! center). Contract and error strings are documented on the parent module.
//!
//! 文章中心的直接搜尋（不做完整同步）與資源回收筒操作。移到回收筒只送
//! `DELETE ?force=false`（WordPress 定義為移到回收筒，回收筒停用時回 501 且不刪除），
//! 絕不永久刪除；還原一律設為草稿。每次寫入都需明確確認、先重新讀取比對版本、
//! 只送一次不重試，並把原狀態記在 `<accountId>.trash.json`。
use super::{
    check_window, excerpt_of, fetch, files, get, lookup, refresh, row_with, sort, try_lock, write, Kind, Result, Row, Scope,
    Window,
};
use crate::network::sync::{self, Cache, Cached};
use crate::network::{advanced, matches_item, validate, Settings, Wp};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read},
    path::{Path, PathBuf},
};

/// Longest accepted search text (characters).
const MAX_QUERY: usize = 200;
/// Trash journal entries kept per account (oldest dropped first).
const MAX_ENTRIES: usize = 5000;
/// Statuses an item may be trashed from.
const LIVE: [&str; 5] = ["publish", "future", "draft", "pending", "private"];

// ---- search ------------------------------------------------------------------------------

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Field {
    Id,
    Slug,
    Title,
    Keyword,
    Trash,
}

impl Field {
    pub fn parse(s: &str) -> Result<Self> {
        match s {
            "id" => Ok(Field::Id),
            "slug" => Ok(Field::Slug),
            "title" => Ok(Field::Title),
            "keyword" => Ok(Field::Keyword),
            "trash" => Ok(Field::Trash),
            _ => Err("field"),
        }
    }
}

/// The trimmed query, checked for `field`. Only `trash` may be empty.
fn clean_query(field: Field, query: &str) -> Result<String> {
    let q = query.trim();
    if q.chars().count() > MAX_QUERY || q.chars().any(char::is_control) {
        return Err("query");
    }
    match field {
        Field::Trash => {}
        _ if q.is_empty() => return Err("query"),
        Field::Id if !q.bytes().all(|b| b.is_ascii_digit()) || !q.parse::<u64>().is_ok_and(|v| v > 0) => {
            return Err("query")
        }
        // WordPress splits `slug=` on commas into several slugs.
        Field::Slug if q.contains(',') => return Err("query"),
        _ => {}
    }
    Ok(q.to_owned())
}

/// Search with already-resolved settings.
#[allow(clippy::too_many_arguments)]
pub(crate) fn search_with(
    root: &Path,
    account: &str,
    c: &Settings,
    kind: Kind,
    field: Field,
    query: &str,
    offset: usize,
    limit: usize,
) -> Result<Window> {
    check_window(offset, limit)?;
    if !sync::valid_id(account) {
        return Err("account");
    }
    let q = clean_query(field, query)?;
    let site = validate(c)?;
    let wp = Wp::new(c, &site)?;
    let mut gone = None;
    let (items, more) = match field {
        Field::Id if offset > 0 => (Vec::new(), false),
        Field::Id => {
            let id: u64 = q.parse().map_err(|_| "query")?;
            match get(&wp, &format!("{}/{id}", kind.base()), &[("context", "edit")]) {
                Ok((v, _)) if matches_item(&v, kind.item_type(), id) => (vec![v], false),
                Ok(_) => return Err("response"),
                Err("missing") => {
                    gone = Some(id);
                    (Vec::new(), false)
                }
                Err("status_param" | "page_number") => return Err("rejected"),
                Err(e) => return Err(e),
            }
        }
        _ => {
            let (scope, filter): (Scope, Vec<(&str, &str)>) = match field {
                Field::Slug => (Scope::Live, vec![("slug", q.as_str())]),
                Field::Title => (Scope::Live, vec![("search", q.as_str()), ("search_columns", "post_title")]),
                Field::Keyword => (Scope::Live, vec![("search", q.as_str())]),
                _ if q.is_empty() => (Scope::Trash, vec![]),
                _ => (Scope::Trash, vec![("search", q.as_str())]),
            };
            let (items, more, _) = fetch(&wp, kind, scope, &filter, offset, limit)?;
            // A server ignoring `status=trash` must not make live items look trashed.
            if scope == Scope::Trash && items.iter().any(|i| i["status"].as_str() != Some("trash")) {
                return Err("response");
            }
            (items, more)
        }
    };
    let fresh: Vec<Cached> = items.iter().map(sync::cached).collect::<Result<_>>()?;

    // Results refresh an existing matching cache only; a search never builds one.
    let (path, lock_path) = files(root, account, kind);
    fs::create_dir_all(root.join(sync::DIR)).map_err(|_| "disk")?;
    let lock = try_lock(&lock_path);
    let mut cache = sync::load(&path);
    let fits = cache.site == site.as_str() && cache.user == c.user && cache.version == sync::CACHE_VERSION;
    if !fits {
        cache = Cache { version: sync::CACHE_VERSION, site: site.to_string(), user: c.user.clone(), ..Cache::default() };
    }
    lookup(c, &fresh, &mut cache);
    for p in &fresh {
        cache.posts.retain(|x| x.id != p.id);
        if p.status != "trash" {
            cache.posts.push(p.clone());
        }
    }
    if let Some(id) = gone {
        cache.posts.retain(|x| x.id != id);
    }
    sort(&mut cache.posts);
    if fits && lock.is_some() {
        let _ = sync::store_cache(&path, &cache);
    }
    drop(lock);
    let journal = Journal::load(root, account, site.as_str(), &c.user);
    let posts = fresh
        .iter()
        .zip(&items)
        .map(|(p, i)| row_with(&cache, p, excerpt_of(i), journal.previous(kind, p.id)))
        .collect();
    Ok(Window { posts, more })
}

pub fn search_for(root: &Path, account: &str, kind: &str, field: &str, query: &str, offset: usize, limit: usize) -> Result<Window> {
    let kind = Kind::parse(kind)?;
    let field = Field::parse(field)?;
    check_window(offset, limit)?;
    clean_query(field, query)?;
    let c = sync::connect(root, account)?;
    search_with(root, account, &c, kind, field, query, offset, limit)
}

// ---- trash journal -----------------------------------------------------------------------

/// What this client knows about items it sent to the trash: the status they
/// had (shown as `previousStatus`) and how the request ended. Also records
/// kinds whose trash the site reported disabled (per UTC day).
#[derive(Serialize, Deserialize, Default)]
#[serde(default)]
struct Journal {
    site: String,
    user: String,
    items: BTreeMap<String, Entry>,
    disabled: BTreeMap<String, String>,
    #[serde(skip)]
    path: PathBuf,
}

#[derive(Serialize, Deserialize, Clone, Default, Debug, PartialEq)]
#[serde(default)]
struct Entry {
    /// Status before trashing.
    status: String,
    /// UTC time of the request.
    at: String,
    /// `sent` (no answer yet / unclear: the item may be trashed) or `trashed`.
    outcome: String,
}

fn journal_path(root: &Path, account: &str) -> PathBuf {
    root.join(sync::DIR).join(format!("{account}.trash.json"))
}

fn key(kind: Kind, id: u64) -> String {
    format!("{}:{id}", kind.base())
}

impl Journal {
    /// The journal for `site` / `user` (a mismatching one starts empty).
    fn load(root: &Path, account: &str, site: &str, user: &str) -> Self {
        let path = journal_path(root, account);
        let mut j: Journal = File::open(&path)
            .ok()
            .and_then(|f| serde_json::from_reader(io::BufReader::new(f.take(16 * 1024 * 1024))).ok())
            .unwrap_or_default();
        if j.site != site || j.user != user {
            j = Journal { site: site.into(), user: user.into(), ..Journal::default() };
        }
        j.path = path;
        j
    }
    fn previous(&self, kind: Kind, id: u64) -> Option<String> {
        self.items.get(&key(kind, id)).map(|e| e.status.clone()).filter(|s| !s.is_empty())
    }
    fn record(&mut self, kind: Kind, id: u64, status: &str, outcome: &str) {
        let at = advanced::now_gmt();
        self.items.insert(key(kind, id), Entry { status: status.into(), at, outcome: outcome.into() });
        if self.items.len() > MAX_ENTRIES {
            let mut by_age: Vec<(String, String)> = self.items.iter().map(|(k, e)| (e.at.clone(), k.clone())).collect();
            by_age.sort();
            for (_, k) in by_age.into_iter().take(self.items.len() - MAX_ENTRIES) {
                self.items.remove(&k);
            }
        }
    }
    fn forget(&mut self, kind: Kind, id: u64) {
        self.items.remove(&key(kind, id));
    }
    fn today() -> String {
        advanced::now_gmt().chars().take(10).collect()
    }
    fn disable(&mut self, kind: Kind) {
        self.disabled.insert(kind.base().into(), Self::today());
    }
    fn is_disabled(&self, kind: Kind) -> bool {
        self.disabled.get(kind.base()).is_some_and(|d| *d == Self::today())
    }
    fn save(&self) -> Result<()> {
        let dir = self.path.parent().ok_or("disk")?;
        let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "disk")?;
        serde_json::to_writer(io::BufWriter::new(&mut tmp), self).map_err(|_| "disk")?;
        tmp.as_file().sync_all().map_err(|_| "disk")?;
        tmp.persist(&self.path).map_err(|_| "disk")?;
        Ok(())
    }
}

/// `previousStatus` of a trashed item, if this client trashed it.
pub(super) fn previous_status(root: &Path, account: &str, site: &str, user: &str, kind: Kind, id: u64) -> Option<String> {
    Journal::load(root, account, site, user).previous(kind, id)
}

// ---- trash / restore ---------------------------------------------------------------------

/// The single trash request: `DELETE ?force=false`, which WordPress turns
/// into "move to trash" and never into a permanent deletion. Answers that
/// prove nothing changed get precise errors; anything else after the
/// request may have left is `unconfirmed`.
fn send_trash(wp: &Wp, route: &str) -> Result<Value> {
    let r = wp
        .send(Method::DELETE, wp.url(route, &[("force", "false")])?)
        .send()
        .map_err(|e| if e.is_connect() { "network" } else { "unconfirmed" })?;
    let code = r.status().as_u16();
    let wp_code = |r: reqwest::blocking::Response| -> String {
        let v: Value = serde_json::from_reader(r.take(64 * 1024)).unwrap_or(Value::Null);
        v["code"].as_str().unwrap_or("").to_owned()
    };
    match code {
        200..=299 => serde_json::from_reader(r.take(32 * 1024 * 1024)).map_err(|_| "unconfirmed"),
        400 => Err("rejected"),
        401 => Err("auth"),
        403 => Err(crate::network::denied(r, "forbidden")),
        404 => Err("missing"),
        405 => Err("method"),
        410 => Err(if wp_code(r) == "rest_already_trashed" { "conflict" } else { "missing" }),
        429 => Err("rate_limited"),
        501 => Err(if wp_code(r) == "rest_trash_not_supported" { "trash_disabled" } else { "unconfirmed" }),
        _ => Err("unconfirmed"),
    }
}

/// Errors after which the trash request certainly changed nothing.
fn nothing_changed(e: &str) -> bool {
    matches!(e, "network" | "rejected" | "auth" | "forbidden" | "blocked" | "missing" | "method" | "conflict" | "rate_limited" | "trash_disabled")
}

/// Trash or restore with already-resolved settings.
#[allow(clippy::too_many_arguments)]
pub(crate) fn trash_with(
    root: &Path,
    account: &str,
    c: &Settings,
    kind: Kind,
    id: u64,
    modified: &str,
    restore: bool,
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
    let site = validate(c)?;
    let wp = Wp::new(c, &site)?;
    let dir = root.join(sync::DIR);
    fs::create_dir_all(&dir).map_err(|_| "disk")?;
    // Shared with `bulk_update` / `center_update`: one confirmed write job per account.
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(format!("{account}.bulk.lock")))
        .map_err(|_| "disk")?;
    lock.try_lock().map_err(|_| "busy")?;
    let mut journal = Journal::load(root, account, site.as_str(), &c.user);
    if !restore && journal.is_disabled(kind) {
        return Err("trash_disabled");
    }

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
    let refresh_now = |item: &Value| refresh(root, account, site.as_str(), &c.user, kind, item, None);
    if current != modified {
        let _ = refresh_now(&now);
        return Err("conflict");
    }
    let trashed = status == "trash";
    if trashed != restore {
        // Already where the user wants it: nothing is written.
        return refresh_now(&now);
    }

    if restore {
        // Conservative: always back to a draft, never republished.
        let r = write(&wp, &route, &json!({"status": "draft"}))?;
        if !matches_item(&r, kind.item_type(), id) || !r["modified_gmt"].is_string() {
            return Err("unconfirmed");
        }
        let out = refresh_now(&r).map_err(|_| "unverified")?;
        if r["status"].as_str() != Some("draft") {
            return Err("unverified");
        }
        journal.forget(kind, id);
        let _ = journal.save();
        return Ok(out);
    }

    if !LIVE.contains(&status.as_str()) {
        return Err("status");
    }
    // The previous status is on disk before the request leaves, so a lost
    // answer still leaves it known.
    journal.record(kind, id, &status, "sent");
    journal.save()?;
    // Sent once; never retried.
    let r = match send_trash(&wp, &route) {
        Ok(r) => r,
        Err(e) => {
            if nothing_changed(e) {
                journal.forget(kind, id);
                if e == "trash_disabled" {
                    journal.disable(kind);
                }
                let _ = journal.save();
            }
            return Err(e);
        }
    };
    if r["deleted"] == json!(true) {
        // Never requested; reported loudly and dropped from the cache.
        journal.forget(kind, id);
        let _ = journal.save();
        let (path, lock_path) = files(root, account, kind);
        let held = try_lock(&lock_path);
        let mut cache = sync::load(&path);
        if held.is_some() && cache.site == site.as_str() && cache.user == c.user {
            cache.posts.retain(|p| p.id != id);
            let _ = sync::store_cache(&path, &cache);
        }
        return Err("deleted");
    }
    if !matches_item(&r, kind.item_type(), id) || !r["modified_gmt"].is_string() {
        return Err("unconfirmed");
    }
    let mut out = refresh_now(&r).map_err(|_| "unverified")?;
    if r["status"].as_str() != Some("trash") {
        journal.forget(kind, id);
        let _ = journal.save();
        return Err("unverified");
    }
    journal.record(kind, id, &status, "trashed");
    let _ = journal.save();
    out.previous_status = Some(status);
    Ok(out)
}

#[allow(clippy::too_many_arguments)]
pub fn trash_for(
    root: &Path,
    account: &str,
    kind: &str,
    id: u64,
    modified: &str,
    restore: Option<bool>,
    confirm: bool,
) -> Result<Row> {
    if !confirm {
        return Err("confirm");
    }
    let restore = restore.ok_or("options")?;
    let kind = Kind::parse(kind)?;
    let c = sync::connect(root, account)?;
    trash_with(root, account, &c, kind, id, modified, restore, confirm)
}

#[cfg(test)]
#[path = "center_ops_tests.rs"]
mod tests;
