//! Confirmed bulk edits of WordPress posts (`network::sync::bulk`).
//!
//! `invoke('bulk_update', {accountId, items: [{id, modified}], changes:
//! {categories?, tags?, author?, date_gmt?}, confirm: true})` →
//! `[{id, ok, error?, modified?, unchanged?}]`, one entry per item, in order.
//!
//! * `id` is the numeric post id, `modified` the raw `modified_gmt` (no `Z`)
//!   the user saw (`sync_posts` / `cached_posts` return it as `modified`).
//! * `categories` / `tags` *replace* the post's term ids (`categories` may not
//!   be empty, which WordPress would turn into the default category; `tags:
//!   []` clears tags). `author` is a user id. `date_gmt`
//!   (`YYYY-MM-DDTHH:MM:SS`, UTC, in the future) reschedules and is only
//!   applied to posts whose status is `future`.
//! * Nothing is sent without `confirm: true`. The whole call is refused before
//!   any request when the input is invalid (`confirm`, `options`, `date`) or
//!   another bulk update for the account is running (`busy`).
//! * Per item, the post is re-read first; a changed `modified_gmt` is a
//!   `conflict` and nothing is written. Each write is sent exactly once and
//!   never retried: a lost or unclear response is `unconfirmed` (the change
//!   may or may not have been applied — re-sync before trying again). A
//!   2xx answer whose fields do not show the requested values is
//!   `unverified`. Posts that already have the requested values are not
//!   written (`ok: true, unchanged: true`).
//! * Per-item errors: `conflict`, `status`, `network`, `auth`, `http`,
//!   `response`, `rejected`, `missing`, `unconfirmed`, `unverified`,
//!   `skipped` (not attempted because an earlier item failed with `auth`).
//! * Successful results also update the local sync cache (when no sync is
//!   running), so `cached_posts` reflects them offline.
//!
//! 批次修改：分類、標籤、作者與排程日期。必須明確確認；逐篇寫入前重新讀取並在
//! 已變更時回報衝突；每筆只送出一次、不重試；結果可能部分成功或無法確認。
use super::Cache;
use crate::network::{advanced, site::Site, Settings};
use reqwest::Method;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{fs::File, path::Path};

type Result<T> = std::result::Result<T, &'static str>;

/// Most posts per call.
pub const MAX_ITEMS: usize = 200;
/// Most term ids per taxonomy.
const MAX_TERMS: usize = 100;

#[derive(Debug, Clone, Deserialize)]
pub struct Item {
    pub id: u64,
    pub modified: String,
}

#[derive(Debug, Clone, Default, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Changes {
    #[serde(default)]
    pub categories: Option<Vec<u64>>,
    #[serde(default)]
    pub tags: Option<Vec<u64>>,
    #[serde(default)]
    pub author: Option<u64>,
    #[serde(default)]
    pub date_gmt: Option<String>,
}

#[derive(Debug, Serialize, PartialEq)]
pub struct Outcome {
    pub id: u64,
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<&'static str>,
    /// New `modified_gmt` (raw) after a write that reached the server.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified: Option<String>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub unchanged: bool,
}

impl Outcome {
    fn fail(id: u64, error: &'static str) -> Self {
        Outcome { id, ok: false, error: Some(error), modified: None, unchanged: false }
    }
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

/// Validated change set as the REST body to send.
fn body_of(changes: &Changes) -> Result<Map<String, Value>> {
    let mut body = Map::new();
    if let Some(c) = &changes.categories {
        let c = clean_ids(c)?;
        if c.is_empty() {
            return Err("options");
        }
        body.insert("categories".into(), json!(c));
    }
    if let Some(t) = &changes.tags {
        body.insert("tags".into(), json!(clean_ids(t)?));
    }
    if let Some(a) = changes.author {
        if a == 0 {
            return Err("options");
        }
        body.insert("author".into(), json!(a));
    }
    if let Some(d) = &changes.date_gmt {
        if !advanced::valid_date(d) || d.as_str() <= advanced::now_gmt().as_str() {
            return Err("date");
        }
        body.insert("date_gmt".into(), json!(d));
    }
    if body.is_empty() {
        return Err("options");
    }
    Ok(body)
}

fn clean_items(items: &[Item]) -> Result<Vec<Item>> {
    if items.is_empty() || items.len() > MAX_ITEMS {
        return Err("options");
    }
    let mut seen = std::collections::HashSet::new();
    items
        .iter()
        .map(|i| {
            let modified = i.modified.trim_end_matches('Z');
            if i.id == 0 || !seen.insert(i.id) || !advanced::valid_date(modified) {
                return Err("options");
            }
            Ok(Item { id: i.id, modified: modified.to_owned() })
        })
        .collect()
}

fn ids(v: &Value) -> Option<Vec<u64>> {
    let mut list: Vec<u64> = v.as_array()?.iter().map(Value::as_u64).collect::<Option<_>>()?;
    list.sort_unstable();
    list.dedup();
    Some(list)
}

/// Whether `post` already shows every requested value.
fn applied(post: &Value, body: &Map<String, Value>) -> bool {
    body.iter().all(|(k, want)| match k.as_str() {
        "categories" | "tags" => ids(&post[k.as_str()]).as_ref() == ids(want).as_ref(),
        "date_gmt" => post["date_gmt"] == *want && post["status"] == "future",
        _ => post[k.as_str()] == *want,
    })
}

/// Bulk update with already-resolved settings.
pub(crate) fn bulk_with(
    root: &Path,
    account: &str,
    c: &Settings,
    items: &[Item],
    changes: &Changes,
    confirm: bool,
) -> Result<Vec<Outcome>> {
    if !confirm {
        return Err("confirm");
    }
    if !super::valid_id(account) {
        return Err("account");
    }
    let items = clean_items(items)?;
    let body = body_of(changes)?;
    let site = Site::new(c)?;
    let dir = root.join(super::DIR);
    std::fs::create_dir_all(&dir).map_err(|_| "disk")?;
    let lock = File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(dir.join(format!("{account}.bulk.lock")))
        .map_err(|_| "disk")?;
    lock.try_lock().map_err(|_| "busy")?;

    let body = Value::Object(body);
    let fields = "id,status,modified_gmt,date_gmt,categories,tags,author";
    let mut out = Vec::with_capacity(items.len());
    let mut written: Vec<Value> = Vec::new();
    let mut stop = false;
    for item in &items {
        if stop {
            out.push(Outcome::fail(item.id, "skipped"));
            continue;
        }
        let route = format!("posts/{}", item.id);
        let now = match site.get(&route, &[("context", "edit"), ("_fields", fields)]) {
            Ok((v, _)) if v["id"].as_u64() == Some(item.id) => v,
            Ok(_) => {
                out.push(Outcome::fail(item.id, "response"));
                continue;
            }
            Err(e) => {
                stop = matches!(e, "auth" | "blocked");
                out.push(Outcome::fail(item.id, e));
                continue;
            }
        };
        if now["modified_gmt"].as_str() != Some(item.modified.as_str()) {
            out.push(Outcome::fail(item.id, "conflict"));
            continue;
        }
        if body.get("date_gmt").is_some() && now["status"] != "future" {
            out.push(Outcome::fail(item.id, "status"));
            continue;
        }
        if applied(&now, body.as_object().unwrap()) {
            out.push(Outcome {
                id: item.id,
                ok: true,
                error: None,
                modified: now["modified_gmt"].as_str().map(str::to_owned),
                unchanged: true,
            });
            continue;
        }
        // Sent once; never retried.
        match site.write(Method::POST, &route, &[("context", "edit")], Some(&body)) {
            Ok(r) if r["id"].as_u64() == Some(item.id) => {
                let modified = r["modified_gmt"].as_str().map(str::to_owned);
                if applied(&r, body.as_object().unwrap()) {
                    out.push(Outcome { id: item.id, ok: true, error: None, modified, unchanged: false });
                    written.push(r);
                } else {
                    out.push(Outcome { id: item.id, ok: false, error: Some("unverified"), modified, unchanged: false });
                }
            }
            Ok(_) => out.push(Outcome::fail(item.id, "unconfirmed")),
            Err(e) => {
                stop = matches!(e, "auth" | "blocked");
                out.push(Outcome::fail(item.id, e));
            }
        }
    }
    drop(lock);
    if !written.is_empty() {
        super::update_cache(root, account, site.url.as_str(), &c.user, |cache: &mut Cache| {
            for r in &written {
                let Some(p) = cache.posts.iter_mut().find(|p| Some(p.id) == r["id"].as_u64()) else {
                    continue;
                };
                if let Some(m) = r["modified_gmt"].as_str() {
                    p.modified = m.to_owned();
                }
                if let Some(s) = r["status"].as_str() {
                    p.status = s.to_owned();
                }
                if let Some(d) = r["date_gmt"].as_str() {
                    p.date_gmt = Some(d.to_owned());
                }
                if let Some(v) = r["categories"].as_array() {
                    p.categories = v.iter().filter_map(Value::as_u64).collect();
                }
                if let Some(v) = r["tags"].as_array() {
                    p.tags = v.iter().filter_map(Value::as_u64).collect();
                }
                if let Some(a) = r["author"].as_u64() {
                    p.author = a;
                }
            }
            // The watermark is left alone: the next incremental sync re-reads
            // these posts (newer `modified`) and fills in any new term names.
            cache.posts.sort_by(|a, b| b.modified.cmp(&a.modified).then(b.id.cmp(&a.id)));
        });
    }
    Ok(out)
}

pub fn bulk_update_for(
    root: &Path,
    account: &str,
    items: &[Item],
    changes: &Changes,
    confirm: bool,
) -> Result<Vec<Outcome>> {
    if !confirm {
        return Err("confirm");
    }
    let c = super::connect(root, account)?;
    bulk_with(root, account, &c, items, changes, confirm)
}

/// `invoke('bulk_update',{accountId,items,changes,confirm})`.
#[tauri::command]
pub async fn bulk_update(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    items: Vec<Item>,
    changes: Changes,
    confirm: Option<bool>,
) -> Result<Vec<Outcome>> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        bulk_update_for(&root, &account_id, &items, &changes, confirm == Some(true))
    })
    .await
    .map_err(|_| "unconfirmed")?
}

#[cfg(test)]
#[path = "bulk_tests.rs"]
mod tests;
