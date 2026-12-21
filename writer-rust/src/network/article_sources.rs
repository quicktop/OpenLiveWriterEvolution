//! Reverse the saved public image prefix, never derive a server or credentials from HTML.
//! `article_original` may keep a confirmed original in the account-scoped disk cache
//! (`image_cache`, source `original`) when the caller passes `cache: true`.
use super::*;
use crate::network::{advanced, endpoint};
use serde::{Deserialize, Serialize};
use reqwest::Url;
use std::io::Read;

pub(super) fn read_picture(reader: impl Read) -> Result<String> {
    const MAX: u64 = 12 * 1024 * 1024;
    let mut bytes = Vec::new();
    reader
        .take(MAX + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| "read")?;
    if bytes.len() as u64 > MAX {
        return Err("size");
    }
    advanced::image_uri(&bytes).ok_or("media")
}

fn relative(base: &Url, raw: &str) -> Option<String> {
    if raw.len() > 4096 || raw.contains('\\') || raw.chars().any(char::is_control) {
        return None;
    }
    let url = Url::parse(raw).ok()?;
    if url.scheme() != "https"
        || url.origin() != base.origin()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return None;
    }
    let path = url.path().strip_prefix(base.path())?;
    let name = percent_encoding::percent_decode_str(path)
        .decode_utf8()
        .ok()?;
    if name.len() > MAX_PATH
        || name.contains('%')
        || path.to_ascii_lowercase().contains("%2f")
        || !name
            .split('/')
            .all(|s| valid_name(s) && !s.starts_with('.'))
    {
        return None;
    }
    match name.rsplit_once('.')?.1.to_ascii_lowercase().as_str() {
        "png" | "jpg" | "jpeg" | "webp" | "gif" | "avif" => Some(name.into_owned()),
        _ => None,
    }
}

// A public upload prefix may roll over monthly. Sibling months are for
// anonymous HTTPS display only, never for mapping a path on a transfer server.
fn monthly_root(base: &Url) -> Option<Url> {
    let mut parts = base.path().trim_end_matches('/').rsplit('/');
    let month = parts.next()?;
    let year = parts.next()?;
    if !is_month(year, month) { return None; }
    base.join("../../").ok()
}

fn is_month(year: &str, month: &str) -> bool {
    year.len() == 4 && year.bytes().all(|b| b.is_ascii_digit())
        && month.len() == 2 && month.bytes().all(|b| b.is_ascii_digit())
        && ("01"..="12").contains(&month)
}

fn monthly_image(root: &Url, raw: &str) -> bool {
    let Some(path) = relative(root, raw) else { return false };
    let mut parts = path.split('/');
    matches!((parts.next(), parts.next(), parts.next()), (Some(y), Some(m), Some(_)) if is_month(y, m))
}

fn bases(root: &Path, id: &str, settings: &Value) -> Vec<Url> {
    if settings["route"] == "wp" {
        return endpoint(settings["site"].as_str().unwrap_or(""))
            .ok()
            .and_then(|u| u.join("wp-content/uploads/").ok())
            .into_iter()
            .collect();
    }
    let cdn = key::upload_options(root, id).ok().and_then(|o| o.cdn);
    let mut urls: Vec<_> = [settings["public"].as_str(), cdn.as_deref()]
        .into_iter()
        .flatten()
        .filter_map(|v| endpoint(v).ok())
        .collect();
    urls.sort_by_key(|u| std::cmp::Reverse(u.path().len()));
    urls
}

#[tauri::command]
pub async fn article_sources(
    app: tauri::AppHandle,
    account_id: Option<String>,
    draft_id: Option<String>,
    urls: Vec<String>,
) -> Result<Value> {
    let root = root(&app);
    blocking(move || {
        let a = if let Some(id) = account_id {
            let settings = crate::accounts::settings_for(&root, &id)?;
            json!({"id":id,"settings":settings})
        } else {
            let site = crate::network::state(&root, &draft_id.ok_or("account")?)?.site;
            let site = endpoint(&site)?;
            let mut matches = crate::accounts::list(&root)?.into_iter().filter(|a| {
                endpoint(a["settings"]["site"].as_str().unwrap_or(""))
                    .ok()
                    .as_ref()
                    == Some(&site)
            });
            let a = matches.next().ok_or("account")?;
            if matches.next().is_some() {
                return Err("account");
            }
            a
        };
        let id = a["id"].as_str().ok_or("account")?;
        let settings = &a["settings"];
        let bases = bases(&root, id, settings);
        let roots: Vec<_> = bases.iter().filter_map(monthly_root).collect();
        let mut matched = Vec::new();
        let mut web_only = Vec::new();
        for url in urls.into_iter().take(1000) {
            if bases.iter().any(|b| relative(b, &url).is_some()) {
                matched.push(url);
            } else if roots.iter().any(|root| monthly_image(root, &url)) {
                web_only.push(url);
            }
        }
        Ok(json!({"accountId":id,"route":settings["route"],"urls":matched,"webOnly":web_only}))
    })
    .await
}

pub(in crate::network) fn download(plan: &Plan, name: &str) -> Result<String> {
    match plan.route {
        Route::Sftp => {
            let mut s = sftp::Sftp::connect(plan)?;
            let r = s.download(&plan.folder, name);
            s.quit();
            r
        }
        _ => {
            let mut s = ftp::Ftp::connect(plan)?;
            let r = s.download(&plan.folder, name);
            s.quit();
            r
        }
    }
}

#[tauri::command]
pub async fn article_original(
    app: tauri::AppHandle,
    account_id: String,
    url: String,
    confirm: bool,
    cache: Option<bool>,
    limit_mb: Option<u64>,
) -> Result<String> {
    if !confirm {
        return Err("confirm");
    }
    let root = root(&app);
    blocking(move || {
        let raw = crate::accounts::settings_for(&root, &account_id)?;
        if !matches!(raw["route"].as_str(), Some("ftp" | "ftps" | "sftp")) {
            return Err("settings");
        }
        let name = bases(&root, &account_id, &raw)
            .iter()
            .find_map(|b| relative(b, &url))
            .ok_or("outside")?;
        let c = crate::network::resolve(&root, Some(&account_id), raw)?;
        let key = if c.route == "sftp" {
            key::get(&root, &account_id)?
        } else {
            None
        };
        let uri = download(&plan(&c, key.as_deref(), "")?, &name)?;
        // Only after the confirmed, matched and verified read; a cache failure never fails it.
        if cache == Some(true) {
            let _ = crate::network::image_cache::remember_original(
                &root,
                &account_id,
                &url,
                &uri,
                limit_mb,
            );
        }
        Ok(uri)
    })
    .await
}

// ---- α41 #3: per-account originals policy and whole-article reads ---------------------
//
// Automatic use of originals (`prefer`: read the matched original first; `fallback`: only
// after the HTTPS picture failed) needs an explicit per-account opt-in stored here. The
// opt-in records the route it was given for: if the account later moves to another route
// (for example SFTP or FTPS to plain FTP) the opt-in no longer applies, so a route change
// never silently downgrades. Plain FTP needs its own explicit consent (`plaintext`), both
// for the opt-in and for each manual batch. Only URLs under the account's saved public
// prefix are ever mapped to a remote file (`relative`).
// 原圖自動使用需逐帳號明確啟用；路徑變更即失效，明文 FTP 需另外同意。

const POLICY_FILE: &str = "image-originals.json";
const POLICY_MAX: usize = 500;
/// Most URLs read by one `article_originals` call (one connection).
pub const BATCH_MAX: usize = 40;
static POLICY_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum OriginalMode {
    #[default]
    Off,
    Prefer,
    Fallback,
}

#[derive(Clone, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Policy {
    #[serde(default)]
    pub mode: OriginalMode,
    /// Route the opt-in was given for.
    #[serde(default)]
    pub route: String,
    /// Explicit consent to send credentials unencrypted (plain FTP only).
    #[serde(default)]
    pub plaintext: bool,
    #[serde(default)]
    pub at: u64,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Trigger {
    /// The user clicked (whole-article download, redownload, read originals).
    Manual,
    /// Automatic: the account prefers originals.
    Prefer,
    /// Automatic: the HTTPS picture failed.
    Fallback,
}

fn transfer_route(route: &str) -> bool {
    matches!(route, "ftp" | "ftps" | "sftp")
}

/// Whether a read of originals may happen. Pure: `route` is the account's current route.
pub(in crate::network) fn authorize(
    policy: Option<&Policy>,
    route: &str,
    trigger: Trigger,
    confirm: bool,
    plaintext: bool,
) -> Result<()> {
    if !transfer_route(route) {
        return Err("settings");
    }
    match trigger {
        Trigger::Manual => {
            if !confirm {
                return Err("confirm");
            }
            if route == "ftp" && !plaintext {
                return Err("plaintext");
            }
        }
        Trigger::Prefer | Trigger::Fallback => {
            let p = policy.ok_or("policy")?;
            if p.route != route {
                return Err("policy");
            }
            let allowed = match trigger {
                Trigger::Prefer => p.mode == OriginalMode::Prefer,
                _ => matches!(p.mode, OriginalMode::Prefer | OriginalMode::Fallback),
            };
            if !allowed {
                return Err("policy");
            }
            if route == "ftp" && !p.plaintext {
                return Err("plaintext");
            }
        }
    }
    Ok(())
}

fn policy_path(root: &Path) -> PathBuf {
    root.join(POLICY_FILE)
}
fn load_policies(root: &Path) -> std::collections::BTreeMap<String, Policy> {
    let path = policy_path(root);
    if !std::fs::symlink_metadata(&path).is_ok_and(|m| m.is_file() && m.len() <= 256 * 1024) {
        return Default::default();
    }
    std::fs::read(&path)
        .ok()
        .and_then(|b| serde_json::from_slice::<Value>(&b).ok())
        .and_then(|v| serde_json::from_value(v["accounts"].clone()).ok())
        .unwrap_or_default()
}
pub(in crate::network) fn policy_for(root: &Path, id: &str) -> Option<Policy> {
    let _g = POLICY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    load_policies(root).remove(id)
}
/// Policy as the UI sees it for the account's current route. A stored opt-in for another
/// route is reported as `changed` and treated as off.
pub(in crate::network) fn policy_view(id: &str, route: &str, stored: Option<&Policy>) -> Value {
    let changed = stored.is_some_and(|p| p.route != route);
    let p = stored.filter(|p| p.route == route && transfer_route(route));
    json!({
        "accountId": id,
        "route": route,
        "available": transfer_route(route),
        "mode": p.map(|p| p.mode).unwrap_or_default(),
        "plaintext": p.is_some_and(|p| p.plaintext),
        "plaintextRoute": route == "ftp",
        "changed": changed,
        "at": p.map(|p| p.at),
    })
}
/// Store (or with `Off` delete) an account's opt-in for its current route.
pub(in crate::network) fn set_policy(
    root: &Path,
    id: &str,
    route: &str,
    mode: OriginalMode,
    plaintext: bool,
    now: u64,
) -> Result<Option<Policy>> {
    if id.is_empty() || id.len() > 120 || id.chars().any(char::is_control) {
        return Err("account");
    }
    let _g = POLICY_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut all = load_policies(root);
    let policy = if mode == OriginalMode::Off {
        all.remove(id);
        None
    } else {
        if !transfer_route(route) {
            return Err("settings");
        }
        if route == "ftp" && !plaintext {
            return Err("plaintext");
        }
        let p = Policy { mode, route: route.into(), plaintext: route == "ftp" && plaintext, at: now };
        all.insert(id.into(), p.clone());
        if all.len() > POLICY_MAX {
            return Err("size");
        }
        Some(p)
    };
    let body = serde_json::to_vec_pretty(&json!({"version":1,"accounts":all})).map_err(|_| "disk")?;
    std::fs::create_dir_all(root).map_err(|_| "disk")?;
    let mut part = tempfile::Builder::new().prefix(".originals-").tempfile_in(root).map_err(|_| "disk")?;
    std::io::Write::write_all(&mut part, &body).map_err(|_| "disk")?;
    part.persist(policy_path(root)).map_err(|_| "disk")?;
    Ok(policy)
}

/// Errors after which no further file of the batch is tried.
const FATAL: [&str; 12] = ["auth", "hostkey", "fingerprint", "tls", "secret", "passphrase", "vault", "key", "network", "connect", "settings", "busy"];

fn item(url: &str, uri: &str, cached: bool, inline: bool) -> Value {
    let i = crate::network::image_cache::uri_info(uri);
    let src = inline.then_some(uri);
    json!({"url":url,"ok":true,"cached":cached,"error":null,"src":src,
        "format":i.format,"width":i.width,"height":i.height,"bytes":i.bytes,"source":"original"})
}
fn failed(url: &str, error: &str) -> Value {
    json!({"url":url,"ok":false,"cached":false,"error":error,"src":null,"source":"original"})
}

/// Read a batch. `names` maps each URL to its remote name (or the matching error). Cached
/// originals are reused unless `refresh`; `read` connects lazily, so a fully cached batch
/// never touches the network. Returns the items and the first fatal error.
pub(in crate::network) fn gather(
    names: Vec<(String, Result<String>)>,
    refresh: bool,
    inline: bool,
    cached: impl Fn(&str) -> Option<String>,
    mut read: impl FnMut(&str) -> Result<String>,
    mut store: impl FnMut(&str, &str) -> bool,
) -> (Vec<Value>, Option<&'static str>) {
    let mut fatal = None;
    let out = names
        .into_iter()
        .map(|(url, name)| {
            let name = match name {
                Ok(n) => n,
                Err(e) => return failed(&url, e),
            };
            if !refresh {
                if let Some(uri) = cached(&url) {
                    return item(&url, &uri, true, inline);
                }
            }
            if let Some(e) = fatal {
                return failed(&url, e);
            }
            match read(&name) {
                Ok(uri) => {
                    let stored = store(&url, &uri);
                    let mut v = item(&url, &uri, false, inline);
                    v["stored"] = json!(stored);
                    v
                }
                Err(e) => {
                    if FATAL.contains(&e) {
                        fatal = Some(e);
                    }
                    failed(&url, e)
                }
            }
        })
        .collect();
    (out, fatal)
}

enum Session {
    Ftp(ftp::Ftp),
    Sftp(sftp::Sftp),
}
impl Session {
    fn open(p: &Plan) -> Result<Self> {
        Ok(match p.route {
            Route::Sftp => Session::Sftp(sftp::Sftp::connect(p)?),
            _ => Session::Ftp(ftp::Ftp::connect(p)?),
        })
    }
    fn get(&mut self, folder: &str, name: &str) -> Result<String> {
        match self {
            Session::Ftp(f) => f.download(folder, name),
            Session::Sftp(s) => s.download(folder, name),
        }
    }
    fn quit(self) {
        match self {
            Session::Ftp(f) => f.quit(),
            Session::Sftp(s) => s.quit(),
        }
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Batch {
    account_id: String,
    urls: Vec<String>,
    trigger: Trigger,
    #[serde(default)]
    confirm: bool,
    #[serde(default)]
    plaintext: bool,
    #[serde(default)]
    refresh: bool,
    /// Return the data URLs (display); otherwise only store them (offline download).
    #[serde(default)]
    inline: bool,
    #[serde(default)]
    limit_mb: Option<u64>,
}

/// `invoke('article_originals',{batch:{accountId,urls,trigger,confirm,plaintext,refresh,inline,limitMb}})`
/// → `{accountId,route,error,items:[{url,ok,cached,stored,error,src,format,width,height,bytes}]}`.
/// `trigger`: `manual` (needs `confirm`, plus `plaintext` on FTP), or `prefer` / `fallback`
/// (need the account's stored opt-in for its current route). At most [`BATCH_MAX`] URLs;
/// one connection; originals are always kept in the account's disk cache.
#[tauri::command]
pub async fn article_originals(app: tauri::AppHandle, batch: Batch) -> Result<Value> {
    let root = root(&app);
    if batch.urls.len() > BATCH_MAX {
        return Err("size");
    }
    blocking(move || {
        let id = batch.account_id;
        let raw = crate::accounts::settings_for(&root, &id)?;
        let route = raw["route"].as_str().unwrap_or("").to_owned();
        authorize(policy_for(&root, &id).as_ref(), &route, batch.trigger, batch.confirm, batch.plaintext)?;
        let b = bases(&root, &id, &raw);
        let names = batch
            .urls
            .iter()
            .map(|u| (u.clone(), b.iter().find_map(|x| relative(x, u)).ok_or("outside")))
            .collect();
        let mut session: Option<(Session, String)> = None;
        let mut opened = false;
        let (items, error) = gather(
            names,
            batch.refresh,
            batch.inline,
            |u| crate::network::image_cache::cached_original(&root, &id, u).map(|h| h.uri),
            |name| {
                if !opened {
                    opened = true;
                    let c = crate::network::resolve(&root, Some(&id), raw.clone())?;
                    // Never trust a route other than the one just authorised.
                    if c.route != route {
                        return Err("settings");
                    }
                    let key = if c.route == "sftp" { key::get(&root, &id)? } else { None };
                    let p = plan(&c, key.as_deref(), "")?;
                    session = Some((Session::open(&p)?, p.folder.clone()));
                }
                let (s, folder) = session.as_mut().ok_or("connect")?;
                s.get(folder, name)
            },
            |u, uri| {
                crate::network::image_cache::remember_original(&root, &id, u, uri, batch.limit_mb).is_ok()
            },
        );
        if let Some((s, _)) = session {
            s.quit();
        }
        Ok(json!({"accountId":id,"route":route,"error":error,"items":items}))
    })
    .await
}

/// `invoke('article_original_policy',{accountId})` → `{accountId,route,available,mode,
/// plaintext,plaintextRoute,changed,at}`.
#[tauri::command]
pub async fn article_original_policy(app: tauri::AppHandle, account_id: String) -> Result<Value> {
    let root = root(&app);
    blocking(move || {
        let raw = crate::accounts::settings_for(&root, &account_id)?;
        let route = raw["route"].as_str().unwrap_or("");
        Ok(policy_view(&account_id, route, policy_for(&root, &account_id).as_ref()))
    })
    .await
}

/// `invoke('article_original_policy_set',{accountId,mode,plaintext})` → same as
/// `article_original_policy`. `mode`: `off` | `prefer` | `fallback`; plain FTP requires
/// `plaintext: true` (explicit consent).
#[tauri::command]
pub async fn article_original_policy_set(
    app: tauri::AppHandle,
    account_id: String,
    mode: OriginalMode,
    plaintext: Option<bool>,
) -> Result<Value> {
    let root = root(&app);
    blocking(move || {
        let raw = crate::accounts::settings_for(&root, &account_id)?;
        let route = raw["route"].as_str().unwrap_or("").to_owned();
        let now = crate::network::image_cache::now();
        let p = set_policy(&root, &account_id, &route, mode, plaintext == Some(true), now)?;
        Ok(policy_view(&account_id, &route, p.as_ref()))
    })
    .await
}

#[test]
fn originals_need_explicit_opt_in_and_never_downgrade() {
    let sftp = Policy { mode: OriginalMode::Prefer, route: "sftp".into(), plaintext: false, at: 1 };
    let fallback = Policy { mode: OriginalMode::Fallback, ..sftp.clone() };
    // Manual reads: confirmation, and plaintext consent on FTP.
    assert_eq!(authorize(None, "sftp", Trigger::Manual, false, false), Err("confirm"));
    assert_eq!(authorize(None, "sftp", Trigger::Manual, true, false), Ok(()));
    assert_eq!(authorize(None, "ftp", Trigger::Manual, true, false), Err("plaintext"));
    assert_eq!(authorize(None, "ftp", Trigger::Manual, true, true), Ok(()));
    assert_eq!(authorize(None, "wp", Trigger::Manual, true, true), Err("settings"));
    // Automatic reads need the stored opt-in for the same route.
    assert_eq!(authorize(None, "sftp", Trigger::Fallback, true, true), Err("policy"));
    assert_eq!(authorize(Some(&sftp), "sftp", Trigger::Prefer, false, false), Ok(()));
    assert_eq!(authorize(Some(&fallback), "sftp", Trigger::Prefer, false, false), Err("policy"));
    assert_eq!(authorize(Some(&fallback), "sftp", Trigger::Fallback, false, false), Ok(()));
    // An account moved from SFTP to FTP (or FTPS) loses the opt-in: no silent downgrade.
    assert_eq!(authorize(Some(&sftp), "ftp", Trigger::Prefer, true, true), Err("policy"));
    assert_eq!(authorize(Some(&sftp), "ftps", Trigger::Fallback, true, true), Err("policy"));
    let ftp = Policy { route: "ftp".into(), ..sftp.clone() };
    assert_eq!(authorize(Some(&ftp), "ftp", Trigger::Prefer, true, true), Err("plaintext"));
    let ftp = Policy { plaintext: true, ..ftp };
    assert_eq!(authorize(Some(&ftp), "ftp", Trigger::Prefer, false, false), Ok(()));
}

#[test]
fn policy_store_round_trip_and_consent() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    assert_eq!(set_policy(root, "a", "ftp", OriginalMode::Prefer, false, 5), Err("plaintext"));
    assert_eq!(set_policy(root, "a", "wp", OriginalMode::Prefer, true, 5), Err("settings"));
    let p = set_policy(root, "a", "sftp", OriginalMode::Fallback, true, 5).unwrap().unwrap();
    assert!(!p.plaintext, "plaintext consent is only kept for plain FTP");
    assert_eq!(policy_for(root, "a"), Some(p.clone()));
    let v = policy_view("a", "sftp", Some(&p));
    assert_eq!((v["mode"].as_str(), v["changed"].as_bool()), (Some("fallback"), Some(false)));
    let v = policy_view("a", "ftp", Some(&p));
    assert_eq!((v["mode"].as_str(), v["changed"].as_bool()), (Some("off"), Some(true)));
    assert!(set_policy(root, "a", "sftp", OriginalMode::Off, false, 6).unwrap().is_none());
    assert_eq!(policy_for(root, "a"), None);
    std::fs::write(root.join(POLICY_FILE), b"{broken").unwrap();
    assert_eq!(policy_for(root, "a"), None);
}

#[test]
fn batches_reuse_cache_connect_lazily_and_stop_on_fatal_errors() {
    let png = advanced::image_uri(&[0x89, b'P', b'N', b'G', 13, 10, 26, 10, 0, 0, 0, 13, b'I', b'H', b'D', b'R', 0, 0, 0, 3, 0, 0, 0, 2]).unwrap();
    let names = |n: &[&str]| n.iter().map(|u| (u.to_string(), Ok(format!("{u}.png")))).collect::<Vec<_>>();
    // Fully cached: the reader is never called.
    let (items, err) = gather(names(&["a", "b"]), false, false, |_| Some(png.clone()), |_| panic!("no network"), |_, _| true);
    assert_eq!(err, None);
    assert!(items.iter().all(|i| i["cached"] == true && i["src"].is_null()));
    assert_eq!((items[0]["format"].as_str(), items[0]["width"].as_u64(), items[0]["height"].as_u64()), (Some("png"), Some(3), Some(2)));
    // Refresh reads again; an auth failure stops the rest without more attempts.
    let mut reads = 0;
    let mut list = names(&["a", "b", "c"]);
    list.push(("d".into(), Err("outside")));
    let (items, err) = gather(list, true, true, |_| Some(png.clone()), |n| {
        reads += 1;
        if n == "a.png" { Ok(png.clone()) } else { Err("auth") }
    }, |_, _| true);
    assert_eq!((reads, err), (2, Some("auth")));
    assert_eq!(items[0]["src"], json!(png));
    assert_eq!(items[0]["stored"], true);
    assert_eq!((items[2]["ok"].as_bool(), items[2]["error"].as_str()), (Some(false), Some("auth")));
    assert_eq!(items[3]["error"], "outside");
}

#[test]
fn sibling_months_are_web_only_and_stay_inside_the_public_archive() {
    let base = endpoint("https://img.example/blog/2026/12/").unwrap();
    let root = monthly_root(&base).unwrap();
    let older = "https://img.example/blog/2025/11/post/cover.png";
    assert!(monthly_image(&root, older));
    assert!(relative(&base, older).is_none());
    assert!(monthly_root(&endpoint("https://img.example/blog/").unwrap()).is_none());
    assert!(monthly_image(&monthly_root(&endpoint("https://img.example/2026/12/").unwrap()).unwrap(),
        "https://img.example/2026/11/cover.png"));
    for url in [
        "https://other.example/blog/2025/11/a.png",
        "https://img.example/other/2025/11/a.png",
        "https://img.example/blog/2026/13/a.png",
        "https://img.example/blog/2026/00/a.png",
        "https://img.example/blog/private/a.png",
        "https://img.example/blog/2025/11/a.txt",
        "http://img.example/blog/2025/11/a.png",
    ] {
        assert!(!monthly_image(&root, url), "{url}");
    }
}

#[test]
fn mapped_files_only() {
    let b = endpoint("https://img.example/blog").unwrap();
    assert_eq!(
        relative(&b, "https://img.example/blog/2026/a%20b.png?v=1").as_deref(),
        Some("2026/a b.png")
    );
    for bad in [
        "http://img.example/blog/a.png",
        "https://img.example.evil/blog/a.png",
        "https://img.example/blog2/a.png",
        "https://img.example/blog/%2e%2e/a.png",
        "https://img.example/blog/a%2Fb.png",
        "https://img.example/blog/%5Ca.png",
        "https://img.example/blog/key.txt",
        "https://img.example/blog/.hidden/a.png",
        "https://user@img.example/blog/a.png",
    ] {
        assert!(relative(&b, bad).is_none(), "{bad}");
    }
    assert_eq!(read_picture(&b"not a picture"[..]), Err("media"));
}
