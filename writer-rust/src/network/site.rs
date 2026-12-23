//! WordPress site manager (`network::site`): pages, drafts / scheduled /
//! private items, custom post types, revision history, taxonomy management
//! and ACF fields for a saved account.
//!
//! Reads (`GET` only):
//! * `site_types({accountId})`: editable post types and taxonomies.
//! * `site_items({accountId, kind, status?, search?, page?})`: one page (50)
//!   of items of a post type; `status` is `any`, `publish`, `future`, `draft`,
//!   `pending` or `private`.
//! * `site_item({accountId, kind, id})`: one item with raw title / content,
//!   term ids and `acf` fields (when the site exposes them).
//! * `site_revisions({accountId, kind, id})`: revision history (newest first).
//! * `site_terms({accountId, taxonomy, search?, page?})`: one page of terms.
//!
//! Local only (no server write):
//! * `site_import({accountId, kind, id, revision?})` always creates a *new*
//!   local draft. Current items with supported REST routes retain their link.
//!   Historical revisions are imported as local copies.
//!
//! Writes. Every write needs `confirm: true` (set by the UI only after the
//! user confirmed a dialog), first re-reads the target and refuses with
//! `conflict` when it changed since the user looked at it, and is sent exactly
//! once: a lost response is reported as `unconfirmed`, never retried.
//! * `site_status({accountId, kind, id, status, date?, expect, confirm})`
//! * `site_acf({accountId, kind, id, fields, expect, confirm})`: only keys the
//!   item already exposes in `acf` may be changed.
//! * `site_term_save({accountId, taxonomy, term, confirm})`: create or update.
//! * `site_term_delete({accountId, taxonomy, id, expect, confirm})`: permanent
//!   (`force=true`, terms have no trash); `expect` is the term name shown.
//!
//! Auth protections match publishing: HTTPS endpoint without embedded
//! credentials, no redirects, Basic auth only towards the configured site and
//! secrets resolved from the saved (DPAPI) account, never returned.
//!
//! 網站管理：頁面、草稿／排程／私密、自訂文章類型、修訂比較、分類法管理與 ACF。
//! 讀取只用 GET；匯入一律建立新的本機草稿，只有「文章」會連結，頁面／自訂類型／
//! 修訂版一律不連結。所有寫入都需明確確認、寫入前重新檢查衝突、只送出一次。
use super::{advanced, resolve, response, validate, Result, Settings, Wp};
use crate::store;
use reqwest::{Method, Url};
use serde::Deserialize;
use serde_json::{json, Map, Value};
use std::path::Path;

const PER_PAGE: &str = "50";
const STATUSES: [&str; 6] = ["any", "publish", "future", "draft", "pending", "private"];
/// Statuses a user may set through [`set_status`].
const SETTABLE: [&str; 5] = ["publish", "future", "draft", "pending", "private"];
/// Built-in types that are not articles or have their own tools.
const HIDDEN_TYPES: [&str; 9] = [
    "attachment",
    "nav_menu_item",
    "wp_block",
    "wp_template",
    "wp_template_part",
    "wp_navigation",
    "wp_global_styles",
    "wp_font_family",
    "wp_font_face",
];
const HIDDEN_TAXONOMIES: [&str; 3] = ["nav_menu", "wp_pattern_category", "wp_theme"];
/// Encoded ACF payload limit.
const ACF_MAX: usize = 256 * 1024;

fn valid_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|u| u.to_string() == id)
}
/// A REST slug / base: `[a-z0-9_-]{1,64}` (also blocks `..`, `/`, `?`).
pub(crate) fn slug_ok(s: &str) -> bool {
    (1..=64).contains(&s.len())
        && s
            .bytes()
            .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'_' || b == b'-')
}
fn controls(s: &str, lines: bool) -> bool {
    s.chars()
        .any(|c| c.is_control() && !(lines && matches!(c, '\n' | '\r' | '\t')))
}
fn search_ok(s: &str) -> bool {
    s.chars().count() <= 200 && !controls(s, false)
}
/// Decode the few entities WordPress uses in rendered names.
fn plain(s: &str) -> String {
    s.replace("&lt;", "<")
        .replace("&gt;", ">")
        .replace("&quot;", "\"")
        .replace("&#039;", "'")
        .replace("&#39;", "'")
        .replace("&amp;", "&")
}
/// `title.raw`, else the decoded rendered title.
fn title_of(v: &Value) -> String {
    v["title"]["raw"]
        .as_str()
        .map(str::to_owned)
        .or_else(|| v["title"]["rendered"].as_str().map(plain))
        .unwrap_or_default()
}

/// Saved account → settings with remembered secrets. Never touches the network.
fn connect(root: &Path, account: &str) -> Result<Settings> {
    if !valid_id(account) {
        return Err("account");
    }
    let raw = crate::accounts::settings_for(root, account)?;
    resolve(root, Some(account), raw)
}

pub(crate) struct Site<'a> {
    wp: Wp<'a>,
    pub(crate) url: Url,
}
impl<'a> Site<'a> {
    pub(crate) fn new(c: &'a Settings) -> Result<Self> {
        let url = validate(c)?;
        Ok(Site {
            wp: Wp::new(c, &url)?,
            url,
        })
    }
    /// GET `route` with query; body and `X-WP-TotalPages`.
    pub(crate) fn get(&self, route: &str, query: &[(&str, &str)]) -> Result<(Value, u32)> {
        let r = self
            .wp
            .send(Method::GET, self.wp.url(route, query)?)
            .send()
            .map_err(|_| "network")?;
        let pages = r
            .headers()
            .get("x-wp-totalpages")
            .and_then(|v| v.to_str().ok())
            .and_then(|v| v.trim().parse().ok())
            .unwrap_or(1);
        Ok((response(r)?, pages))
    }
    /// Look up a post type and return its REST base. Rejects hidden types and
    /// types outside `wp/v2` (they would not be reachable below the base).
    fn kind(&self, kind: &str) -> Result<String> {
        self.kind_info(kind).map(|(base, _)| base)
    }
    /// [`Self::kind`] plus the `types/<slug>` object.
    fn kind_info(&self, kind: &str) -> Result<(String, Value)> {
        if !slug_ok(kind) || HIDDEN_TYPES.contains(&kind) {
            return Err("kind");
        }
        let (v, _) = self.get(&format!("types/{kind}"), &[("context", "edit")])?;
        Ok((base_of(&v, kind).ok_or("kind")?, v))
    }
    fn taxonomy(&self, taxonomy: &str) -> Result<(String, bool)> {
        if !slug_ok(taxonomy) || HIDDEN_TAXONOMIES.contains(&taxonomy) {
            return Err("taxonomy");
        }
        let (v, _) = self.get(&format!("taxonomies/{taxonomy}"), &[("context", "edit")])?;
        let base = base_of(&v, taxonomy).ok_or("taxonomy")?;
        Ok((base, v["hierarchical"] == true))
    }
    pub(crate) fn item(&self, base: &str, id: u64) -> Result<Value> {
        let (v, _) = self.get(&format!("{base}/{id}"), &[("context", "edit")])?;
        if v["id"].as_u64() != Some(id) {
            return Err("response");
        }
        Ok(v)
    }
    /// Send one write. Any failure after the request may have reached the
    /// server is `unconfirmed`, except a definite auth / validation refusal.
    pub(crate) fn write(&self, method: Method, route: &str, query: &[(&str, &str)], body: Option<&Value>) -> Result<Value> {
        let mut req = self.wp.send(method, self.wp.url(route, query)?);
        if let Some(b) = body {
            req = req.json(b);
        }
        let r = req.send().map_err(|_| "unconfirmed")?;
        match r.status().as_u16() {
            200..=299 => response(r).map_err(|_| "unconfirmed"),
            401 => Err("auth"),
            403 => Err(super::denied(r, "auth")),
            400 => Err("rejected"),
            404 | 410 => Err("missing"),
            _ => Err("unconfirmed"),
        }
    }
}
/// `rest_base` of a `types/<slug>` or `taxonomies/<slug>` object.
fn base_of(v: &Value, slug: &str) -> Option<String> {
    if v["slug"].as_str() != Some(slug) {
        return None;
    }
    if !matches!(v["rest_namespace"].as_str(), None | Some("wp/v2")) {
        return None;
    }
    let base = v["rest_base"].as_str().filter(|b| !b.is_empty()).unwrap_or(slug);
    slug_ok(base).then(|| base.to_owned())
}
fn changed(item: &Value, expect: &str) -> bool {
    expect.is_empty() || item["modified_gmt"].as_str() != Some(expect)
}

/// Post types and taxonomies the user can manage.
pub(crate) fn types_with(c: &Settings) -> Result<Value> {
    let s = Site::new(c)?;
    let (types, _) = s.get("types", &[("context", "edit")])?;
    let (taxes, _) = s.get("taxonomies", &[("context", "edit")])?;
    let mut kinds: Vec<Value> = types
        .as_object()
        .ok_or("response")?
        .iter()
        .filter(|(k, _)| !HIDDEN_TYPES.contains(&k.as_str()))
        .filter_map(|(k, v)| {
            let base = base_of(v, k)?;
            Some(json!({
                "slug": k,
                "base": base,
                "name": plain(v["name"].as_str().unwrap_or(k)),
                "hierarchical": v["hierarchical"] == true,
                "taxonomies": v["taxonomies"].as_array().cloned().unwrap_or_default(),
                "revisions": v["supports"]["revisions"] == true,
                "linkable": publish_route_ok(k, &base),
            }))
        })
        .collect();
    // Posts first, then pages, then custom types by name.
    kinds.sort_by_key(|k| {
        let slug = k["slug"].as_str().unwrap_or("");
        (
            match slug {
                "post" => 0,
                "page" => 1,
                _ => 2,
            },
            k["name"].as_str().unwrap_or("").to_lowercase(),
        )
    });
    let mut taxonomies: Vec<Value> = taxes
        .as_object()
        .ok_or("response")?
        .iter()
        .filter(|(k, _)| !HIDDEN_TAXONOMIES.contains(&k.as_str()))
        .filter_map(|(k, v)| {
            let base = base_of(v, k)?;
            Some(json!({
                "slug": k,
                "base": base,
                "name": plain(v["name"].as_str().unwrap_or(k)),
                "hierarchical": v["hierarchical"] == true,
                "types": v["types"].as_array().cloned().unwrap_or_default(),
            }))
        })
        .collect();
    taxonomies.sort_by_key(|t| t["name"].as_str().unwrap_or("").to_lowercase());
    Ok(json!({"site": s.url.as_str(), "types": kinds, "taxonomies": taxonomies}))
}

/// One page of items of a post type.
pub(crate) fn items_with(c: &Settings, kind: &str, status: &str, search: &str, page: u32) -> Result<Value> {
    let status = if status.is_empty() { "any" } else { status };
    if !STATUSES.contains(&status) || !search_ok(search) {
        return Err("options");
    }
    let s = Site::new(c)?;
    let base = s.kind(kind)?;
    let p = page.clamp(1, 1000).to_string();
    let mut q = vec![
        ("context", "edit"),
        ("status", status),
        ("orderby", "modified"),
        ("order", "desc"),
        ("per_page", PER_PAGE),
        ("page", p.as_str()),
        ("_fields", "id,title,status,modified_gmt,date_gmt,link,parent,slug,type"),
    ];
    let search = search.trim();
    if !search.is_empty() {
        q.push(("search", search));
    }
    let (v, pages) = s.get(&base, &q)?;
    let items: Vec<Value> = v
        .as_array()
        .ok_or("response")?
        .iter()
        .filter_map(|i| {
            let id = i["id"].as_u64().filter(|v| *v > 0)?;
            Some(json!({
                "id": id,
                "title": title_of(i),
                "status": i["status"],
                "modified": i["modified_gmt"],
                "date": i["date_gmt"],
                "slug": i["slug"],
                "parent": i["parent"],
                "link": i["link"].as_str().filter(|l| l.starts_with("https://")),
            }))
        })
        .collect();
    Ok(json!({"kind": kind, "items": items, "page": page.clamp(1, 1000), "pages": pages}))
}

/// One item with raw content, term ids and ACF fields.
pub(crate) fn item_with(c: &Settings, kind: &str, id: u64) -> Result<Value> {
    if id == 0 {
        return Err("post");
    }
    let s = Site::new(c)?;
    let (base, types) = s.kind_info(kind)?;
    let v = s.item(&base, id)?;
    let mut terms = Map::new();
    for t in types["taxonomies"].as_array().into_iter().flatten() {
        let Some(t) = t.as_str() else { continue };
        // Term ids live under the taxonomy's REST base (`category` → `categories`).
        let key = match t {
            "category" => "categories",
            "post_tag" => "tags",
            other => other,
        };
        if let Some(ids) = v[key].as_array() {
            terms.insert(t.into(), json!(ids));
        }
    }
    Ok(json!({
        "kind": kind,
        "id": id,
        "title": title_of(&v),
        "html": v["content"]["raw"].as_str().unwrap_or(""),
        "excerpt": v["excerpt"]["raw"],
        "status": v["status"],
        "modified": v["modified_gmt"],
        "date": v["date_gmt"],
        "slug": v["slug"],
        "parent": v["parent"],
        "link": v["link"].as_str().filter(|l| l.starts_with("https://")),
        "terms": terms,
        "acf": if v["acf"].is_object() { v["acf"].clone() } else { Value::Null },
    }))
}

/// Revision history, newest first.
pub(crate) fn revisions_with(c: &Settings, kind: &str, id: u64) -> Result<Value> {
    if id == 0 {
        return Err("post");
    }
    let s = Site::new(c)?;
    let base = s.kind(kind)?;
    let (v, _) = s.get(
        &format!("{base}/{id}/revisions"),
        &[
            ("context", "edit"),
            ("per_page", "100"),
            ("_fields", "id,author,date_gmt,modified_gmt,parent,title,content,excerpt"),
        ],
    )?;
    let mut list: Vec<Value> = v
        .as_array()
        .ok_or("response")?
        .iter()
        .filter(|r| r["parent"].as_u64().is_none_or(|p| p == id))
        .filter_map(|r| {
            let id = r["id"].as_u64().filter(|v| *v > 0)?;
            Some(json!({
                "id": id,
                "author": r["author"],
                "date": r["date_gmt"].as_str().or(r["modified_gmt"].as_str()).unwrap_or(""),
                "title": title_of(r),
                "html": r["content"]["raw"].as_str().unwrap_or(""),
            }))
        })
        .collect();
    list.sort_by(|a, b| {
        b["date"]
            .as_str()
            .cmp(&a["date"].as_str())
            .then(b["id"].as_u64().cmp(&a["id"].as_u64()))
    });
    Ok(json!({"kind": kind, "id": id, "revisions": list}))
}

fn publish_route_ok(kind: &str, base: &str) -> bool {
    match kind {
        "post" => base == "posts",
        "page" => base == "pages",
        _ => !matches!(base, "posts" | "pages" | "media" | "users" | "types" | "taxonomies"
            | "categories" | "tags" | "comments" | "settings" | "search" | "plugins" | "themes"
            | "blocks" | "menus" | "menu-items" | "templates" | "template-parts"),
    }
}

pub(crate) fn publish_base(c: &Settings, kind: &str) -> Result<String> {
    let base = Site::new(c)?.kind(kind)?;
    publish_route_ok(kind, &base).then_some(base).ok_or("kind")
}

/// Import the current item as a linked draft or copy a historical revision.
pub(crate) fn import_with(root: &Path, c: &Settings, kind: &str, id: u64, revision: Option<u64>) -> Result<Value> {
    if id == 0 || revision == Some(0) {
        return Err("post");
    }
    if kind == "post" && revision.is_none() {
        let draft = super::sync::import_with(root, c, id)?;
        return Ok(json!({"draft": draft, "linked": true}));
    }
    let s = Site::new(c)?;
    let base = s.kind(kind)?;
    if revision.is_none() {
        let item = s.item(&base, id)?;
        if !super::matches_item(&item, kind, id) {
            return Err("response");
        }
        if publish_route_ok(kind, &base) {
            let draft = super::sync::import_linked(root, &s.url, kind, &base, &item)?;
            return Ok(json!({"draft": draft, "linked": true}));
        }
        return import_copy(root, &item);
    }
    let r = revision.unwrap();
    let (v, _) = s.get(&format!("{base}/{id}/revisions/{r}"), &[("context", "edit")])?;
    if v["id"].as_u64() != Some(r) || v["parent"].as_u64().is_some_and(|p| p != id) {
        return Err("response");
    }
    import_copy(root, &v)
}

fn import_copy(root: &Path, v: &Value) -> Result<Value> {
    std::fs::create_dir_all(root).map_err(|_| "disk")?;
    let draft = store::save(root, store::Draft {
        id: String::new(),
        title: title_of(v),
        html: v["content"]["raw"].as_str().ok_or("response")?.to_owned(),
        revision: 0,
        updated: 0,
    }).map_err(|_| "disk")?;
    Ok(json!({"draft": draft, "linked": false}))
}

/// Change the status of an item (or schedule it with `date`, UTC).
pub(crate) fn status_with(
    c: &Settings,
    kind: &str,
    id: u64,
    status: &str,
    date: Option<&str>,
    expect: &str,
    confirm: bool,
) -> Result<Value> {
    if !confirm {
        return Err("confirm");
    }
    if id == 0 {
        return Err("post");
    }
    if !SETTABLE.contains(&status) {
        return Err("options");
    }
    let date = date.filter(|d| !d.is_empty());
    match (status, date) {
        ("future", None) => return Err("date"),
        ("future", Some(d)) if !advanced::valid_date(d) || d <= advanced::now_gmt().as_str() => {
            return Err("date")
        }
        (_, Some(d)) if !advanced::valid_date(d) => return Err("date"),
        _ => {}
    }
    let s = Site::new(c)?;
    let base = s.kind(kind)?;
    let now = s.item(&base, id)?;
    if changed(&now, expect) {
        return Err("conflict");
    }
    let mut body = json!({ "status": status });
    if let Some(d) = date {
        body["date_gmt"] = json!(d);
    }
    let r = s.write(Method::POST, &format!("{base}/{id}"), &[("context", "edit")], Some(&body))?;
    if r["id"].as_u64() != Some(id) {
        return Err("unconfirmed");
    }
    Ok(json!({"id": id, "status": r["status"], "modified": r["modified_gmt"], "date": r["date_gmt"]}))
}

fn acf_value_ok(v: &Value, depth: u8) -> bool {
    match v {
        Value::String(s) => !s.chars().any(|c| c == '\0'),
        Value::Array(a) => depth < 3 && a.len() <= 1000 && a.iter().all(|x| acf_value_ok(x, depth + 1)),
        Value::Object(o) => depth < 3 && o.len() <= 200 && o.values().all(|x| acf_value_ok(x, depth + 1)),
        _ => true,
    }
}
/// Update existing ACF fields of an item.
pub(crate) fn acf_with(c: &Settings, kind: &str, id: u64, fields: &Value, expect: &str, confirm: bool) -> Result<Value> {
    if !confirm {
        return Err("confirm");
    }
    if id == 0 {
        return Err("post");
    }
    let f = fields.as_object().filter(|f| !f.is_empty() && f.len() <= 200).ok_or("fields")?;
    if fields.to_string().len() > ACF_MAX
        || f.iter().any(|(k, v)| k.is_empty() || k.len() > 200 || controls(k, false) || !acf_value_ok(v, 0))
    {
        return Err("fields");
    }
    let s = Site::new(c)?;
    let base = s.kind(kind)?;
    let now = s.item(&base, id)?;
    if changed(&now, expect) {
        return Err("conflict");
    }
    let current = now["acf"].as_object().ok_or("acf")?;
    if f.keys().any(|k| !current.contains_key(k)) {
        return Err("fields");
    }
    let r = s.write(
        Method::POST,
        &format!("{base}/{id}"),
        &[("context", "edit")],
        Some(&json!({ "acf": fields })),
    )?;
    if r["id"].as_u64() != Some(id) {
        return Err("unconfirmed");
    }
    Ok(json!({"id": id, "acf": r["acf"], "modified": r["modified_gmt"]}))
}

/// Term input for [`term_save_with`]; absent fields are not sent.
#[derive(Debug, Default, Deserialize)]
#[serde(default)]
pub struct Term {
    pub id: Option<u64>,
    pub name: Option<String>,
    pub slug: Option<String>,
    pub description: Option<String>,
    pub parent: Option<u64>,
}
impl Term {
    pub fn check(&self) -> Result<()> {
        if self.id == Some(0) {
            return Err("term");
        }
        match &self.name {
            Some(n) if n.trim().is_empty() || n.chars().count() > 200 || controls(n, false) => return Err("term"),
            None if self.id.is_none() => return Err("term"),
            _ => {}
        }
        if let Some(s) = &self.slug {
            if s.chars().count() > 200 || controls(s, false) || s.contains(['/', '?', '#']) {
                return Err("term");
            }
        }
        if let Some(d) = &self.description {
            if d.len() > 64 * 1024 || controls(d, true) {
                return Err("term");
            }
        }
        if self.id.is_some() && self.id == self.parent {
            return Err("term");
        }
        Ok(())
    }
    fn body(&self, hierarchical: bool) -> Value {
        let mut o = Map::new();
        if let Some(v) = &self.name {
            o.insert("name".into(), json!(v.trim()));
        }
        if let Some(v) = &self.slug {
            o.insert("slug".into(), json!(v.trim()));
        }
        if let Some(v) = &self.description {
            o.insert("description".into(), json!(v));
        }
        if let (true, Some(v)) = (hierarchical, self.parent) {
            o.insert("parent".into(), json!(v));
        }
        Value::Object(o)
    }
}
fn term_out(t: &Value) -> Option<Value> {
    let id = t["id"].as_u64().filter(|v| *v > 0)?;
    Some(json!({
        "id": id,
        "name": plain(t["name"].as_str().unwrap_or("")),
        "slug": t["slug"],
        "description": t["description"],
        "parent": t["parent"],
        "count": t["count"],
    }))
}

/// One page (100) of terms.
pub(crate) fn terms_with(c: &Settings, taxonomy: &str, search: &str, page: u32) -> Result<Value> {
    if !search_ok(search) {
        return Err("options");
    }
    let s = Site::new(c)?;
    let (base, hierarchical) = s.taxonomy(taxonomy)?;
    let p = page.clamp(1, 1000).to_string();
    let mut q = vec![
        ("context", "edit"),
        ("per_page", "100"),
        ("page", p.as_str()),
        ("orderby", "name"),
        ("hide_empty", "false"),
        ("_fields", "id,name,slug,description,parent,count"),
    ];
    let search = search.trim();
    if !search.is_empty() {
        q.push(("search", search));
    }
    let (v, pages) = s.get(&base, &q)?;
    let terms: Vec<Value> = v.as_array().ok_or("response")?.iter().filter_map(term_out).collect();
    Ok(json!({"taxonomy": taxonomy, "hierarchical": hierarchical, "terms": terms, "page": page.clamp(1, 1000), "pages": pages}))
}

/// Create (`term.id` absent) or update a term.
pub(crate) fn term_save_with(c: &Settings, taxonomy: &str, term: &Term, confirm: bool) -> Result<Value> {
    if !confirm {
        return Err("confirm");
    }
    term.check()?;
    let s = Site::new(c)?;
    let (base, hierarchical) = s.taxonomy(taxonomy)?;
    if term.parent.is_some_and(|p| p != 0) && !hierarchical {
        return Err("term");
    }
    let route = match term.id {
        Some(id) => format!("{base}/{id}"),
        None => base,
    };
    let r = s.write(Method::POST, &route, &[], Some(&term.body(hierarchical)))?;
    let out = term_out(&r).ok_or("unconfirmed")?;
    if term.id.is_some_and(|id| out["id"].as_u64() != Some(id)) {
        return Err("unconfirmed");
    }
    Ok(out)
}

/// Permanently delete a term after checking it still has the expected name.
pub(crate) fn term_delete_with(c: &Settings, taxonomy: &str, id: u64, expect: &str, confirm: bool) -> Result<Value> {
    if !confirm {
        return Err("confirm");
    }
    if id == 0 || expect.is_empty() {
        return Err("term");
    }
    let s = Site::new(c)?;
    let (base, _) = s.taxonomy(taxonomy)?;
    if taxonomy == "category" && id == 1 {
        // WordPress refuses to delete the default category; do not even try.
        return Err("rejected");
    }
    let (now, _) = s.get(&format!("{base}/{id}"), &[("context", "edit"), ("_fields", "id,name")])?;
    if now["id"].as_u64() != Some(id) || now["name"].as_str().map(plain).as_deref() != Some(expect) {
        return Err("conflict");
    }
    let r = s.write(Method::DELETE, &format!("{base}/{id}"), &[("force", "true")], None)?;
    if r["deleted"] != true {
        return Err("unconfirmed");
    }
    Ok(json!({"id": id, "deleted": true}))
}

// ---- Tauri commands ---------------------------------------------------------------------

async fn run<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| "network")?
}

/// `invoke('site_types',{accountId})`.
#[tauri::command]
pub async fn site_types(dir: tauri::State<'_, crate::Directory>, account_id: String) -> Result<Value> {
    let root = dir.0.clone();
    run(move || types_with(&connect(&root, &account_id)?)).await
}
/// `invoke('site_items',{accountId,kind,status?,search?,page?})`.
#[tauri::command]
pub async fn site_items(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    kind: String,
    status: Option<String>,
    search: Option<String>,
    page: Option<u32>,
) -> Result<Value> {
    let root = dir.0.clone();
    run(move || {
        let c = connect(&root, &account_id)?;
        items_with(&c, &kind, status.as_deref().unwrap_or(""), search.as_deref().unwrap_or(""), page.unwrap_or(1))
    })
    .await
}
/// `invoke('site_item',{accountId,kind,id})`.
#[tauri::command]
pub async fn site_item(dir: tauri::State<'_, crate::Directory>, account_id: String, kind: String, id: u64) -> Result<Value> {
    let root = dir.0.clone();
    run(move || item_with(&connect(&root, &account_id)?, &kind, id)).await
}
/// `invoke('site_revisions',{accountId,kind,id})`.
#[tauri::command]
pub async fn site_revisions(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    kind: String,
    id: u64,
) -> Result<Value> {
    let root = dir.0.clone();
    run(move || revisions_with(&connect(&root, &account_id)?, &kind, id)).await
}
/// `invoke('site_import',{accountId,kind,id,revision?})` → `{draft, linked}`.
#[tauri::command]
pub async fn site_import(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    kind: String,
    id: u64,
    revision: Option<u64>,
) -> Result<Value> {
    let root = dir.0.clone();
    run(move || {
        let c = connect(&root, &account_id)?;
        import_with(&root, &c, &kind, id, revision)
    })
    .await
}
/// `invoke('site_status',{accountId,kind,id,status,date?,expect,confirm})`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn site_status(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    kind: String,
    id: u64,
    status: String,
    date: Option<String>,
    expect: String,
    confirm: bool,
) -> Result<Value> {
    let root = dir.0.clone();
    run(move || {
        let c = connect(&root, &account_id)?;
        status_with(&c, &kind, id, &status, date.as_deref(), &expect, confirm)
    })
    .await
}
/// `invoke('site_acf',{accountId,kind,id,fields,expect,confirm})`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn site_acf(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    kind: String,
    id: u64,
    fields: Value,
    expect: String,
    confirm: bool,
) -> Result<Value> {
    let root = dir.0.clone();
    run(move || acf_with(&connect(&root, &account_id)?, &kind, id, &fields, &expect, confirm)).await
}
/// `invoke('site_terms',{accountId,taxonomy,search?,page?})`.
#[tauri::command]
pub async fn site_terms(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    taxonomy: String,
    search: Option<String>,
    page: Option<u32>,
) -> Result<Value> {
    let root = dir.0.clone();
    run(move || {
        terms_with(&connect(&root, &account_id)?, &taxonomy, search.as_deref().unwrap_or(""), page.unwrap_or(1))
    })
    .await
}
/// `invoke('site_term_save',{accountId,taxonomy,term,confirm})`.
#[tauri::command]
pub async fn site_term_save(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    taxonomy: String,
    term: Term,
    confirm: bool,
) -> Result<Value> {
    let root = dir.0.clone();
    run(move || term_save_with(&connect(&root, &account_id)?, &taxonomy, &term, confirm)).await
}
/// `invoke('site_term_delete',{accountId,taxonomy,id,expect,confirm})`.
#[tauri::command]
pub async fn site_term_delete(
    dir: tauri::State<'_, crate::Directory>,
    account_id: String,
    taxonomy: String,
    id: u64,
    expect: String,
    confirm: bool,
) -> Result<Value> {
    let root = dir.0.clone();
    run(move || term_delete_with(&connect(&root, &account_id)?, &taxonomy, id, &expect, confirm)).await
}

#[cfg(test)]
#[path = "site_tests.rs"]
mod tests;
