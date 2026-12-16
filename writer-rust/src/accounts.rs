//! Multi-site account manager.
//!
//! Account profiles live in `<Drafts>/accounts.json`. Passwords (WordPress
//! application password, FTP secret) are stored only when the user explicitly
//! ticks "remember", and only as Windows DPAPI (CurrentUser) blobs whose
//! optional entropy binds each blob to its account id, its kind and the exact
//! endpoint / user / route it was entered for. A blob copied to another
//! account, or an account whose endpoint changed, therefore cannot be
//! decrypted, and `resolve` refuses to fill a secret unless the request matches
//! the stored binding exactly (no cross-site reuse, no FTPS→FTP downgrade).
//! For SFTP the binding also holds the pinned host key, so a changed pin needs
//! the password again. Secrets are never returned to the front end and never
//! written in clear.
use base64::{engine::general_purpose::STANDARD, Engine};
use reqwest::Url;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Path, PathBuf},
    sync::Mutex,
};

type Result<T> = std::result::Result<T, &'static str>;

const FILE: &str = "accounts.json";
const MAX_ACCOUNTS: usize = 200;
/// Non-secret text keys persisted in clear (same names as `network::Settings`).
/// `verify` (bool) is kept as well.
const PLAIN: [&str; 9] = [
    "site", "user", "route", "host", "port", "login", "folder", "public", "fingerprint",
];
static LOCK: Mutex<()> = Mutex::new(());

#[derive(Serialize, Deserialize, Clone, Default)]
struct Stored {
    id: String,
    name: String,
    settings: Map<String, Value>,
    #[serde(default)]
    remember: bool,
    /// Base64 DPAPI blob of the WordPress application password.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    password: Option<String>,
    /// Base64 DPAPI blob of the FTP/FTPS/SFTP password.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    secret: Option<String>,
}

#[derive(Serialize, Deserialize, Default)]
struct Book {
    #[serde(default)]
    accounts: Vec<Stored>,
}

/// What the front end sends when saving. `password` / `secret` may be blank
/// to keep a previously remembered value (only if its binding is unchanged).
#[derive(Deserialize)]
pub struct Input {
    #[serde(default)]
    id: String,
    name: String,
    settings: Value,
    #[serde(default)]
    remember: bool,
}

fn text(v: &Map<String, Value>, k: &str) -> String {
    match v.get(k) {
        Some(Value::String(s)) => s.trim().to_owned(),
        Some(Value::Number(n)) => n.to_string(),
        _ => String::new(),
    }
}
fn secret_text(v: &Value, k: &str) -> String {
    v.get(k).and_then(Value::as_str).unwrap_or("").to_owned()
}
fn port(v: &Map<String, Value>) -> u16 {
    match v.get("port") {
        Some(Value::Number(n)) => n.as_u64().and_then(|p| u16::try_from(p).ok()).unwrap_or(0),
        Some(Value::String(s)) => s.trim().parse().unwrap_or(0),
        _ => 0,
    }
}
/// Same normalisation rules as `network::endpoint` (HTTPS only, no userinfo,
/// query or fragment, trailing slash).
fn site(raw: &str) -> Result<String> {
    let mut url = Url::parse(raw.trim()).map_err(|_| "url")?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.query().is_some()
        || url.fragment().is_some()
    {
        return Err("url");
    }
    if !url.path().ends_with('/') {
        url.path_segments_mut().map_err(|_| "url")?.push("");
    }
    Ok(url.into())
}
/// Routes that send pictures to a file server instead of WordPress media.
fn file_route(route: &str) -> bool {
    matches!(route, "ftp" | "ftps" | "sftp")
}
/// Pinned SFTP host key in OpenSSH form ("SHA256:<43 base64 chars>"), "" if blank.
fn fingerprint(raw: &str) -> Result<String> {
    let s = raw.trim();
    if s.is_empty() {
        return Ok(String::new());
    }
    let s = if s.len() >= 7 && s[..7].eq_ignore_ascii_case("SHA256:") { &s[7..] } else { s };
    let s = s.trim_end_matches('=');
    if s.len() != 43 || !s.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/') {
        return Err("hostkey");
    }
    Ok(format!("SHA256:{s}"))
}
fn flag(v: &Map<String, Value>, k: &str) -> bool {
    matches!(v.get(k), Some(Value::Bool(true)))
        || matches!(v.get(k), Some(Value::String(s)) if s == "true")
}
/// Binding of the WordPress password: exact site endpoint + user.
fn password_binding(s: &Map<String, Value>) -> Result<String> {
    Ok(json!(["wp-password", site(&text(s, "site"))?, text(s, "user")]).to_string())
}
/// Binding of the file-server secret: exact site + user + route + host + port +
/// login, and for SFTP the pinned host key. `route` is part of it, so a secret
/// saved for FTPS never fills plain FTP. FTP/FTPS bindings are unchanged from
/// earlier versions, so their remembered secrets stay usable.
fn secret_binding(s: &Map<String, Value>) -> Result<String> {
    let route = text(s, "route");
    if !file_route(&route) {
        return Err("settings");
    }
    let mut bind = vec![
        json!("ftp-secret"),
        json!(site(&text(s, "site"))?),
        json!(text(s, "user")),
        json!(route),
        json!(text(s, "host").to_ascii_lowercase()),
        json!(port(s)),
        json!(text(s, "login")),
    ];
    if route == "sftp" {
        bind.push(json!(fingerprint(&text(s, "fingerprint"))?));
    }
    Ok(Value::Array(bind).to_string())
}
fn entropy(id: &str, binding: &str) -> Vec<u8> {
    format!("OpenLiveWriterEvolution/writer-rust/accounts/v1\0{id}\0{binding}").into_bytes()
}

/// Validates and returns the non-secret part of a settings object.
fn clean(settings: &Value) -> Result<Map<String, Value>> {
    let src = settings.as_object().ok_or("settings")?;
    let mut out = Map::new();
    let route = text(src, "route");
    for k in PLAIN {
        let v = if k == "port" {
            json!(match port(src) {
                0 if route == "sftp" => 22,
                0 => 21,
                p => p,
            })
        } else {
            Value::String(text(src, k))
        };
        out.insert(k.to_owned(), v);
    }
    if !matches!(route.as_str(), "wp" | "ftp" | "ftps" | "sftp") {
        return Err("settings");
    }
    // Only meaningful for file routes; never kept for WordPress media.
    out.insert("verify".into(), Value::Bool(file_route(&route) && flag(src, "verify")));
    let pin = if route == "sftp" { fingerprint(&text(src, "fingerprint"))? } else { String::new() };
    out.insert("fingerprint".into(), Value::String(pin));
    let user = text(&out, "user");
    if user.is_empty() || user.contains(':') {
        return Err("settings");
    }
    out.insert("site".into(), Value::String(site(&text(&out, "site"))?));
    if file_route(&route) {
        let host = text(&out, "host");
        if host.is_empty() || host.contains(['@', '/', '\r', '\n', '\0']) || port(&out) == 0 {
            return Err("ftp");
        }
        if !text(&out, "public").is_empty() {
            site(&text(&out, "public"))?;
        }
    }
    if PLAIN
        .iter()
        .any(|k| text(&out, k).contains(['\r', '\n', '\0']) || text(&out, k).len() > 2048)
    {
        return Err("settings");
    }
    Ok(out)
}

fn path(root: &Path) -> PathBuf {
    root.join(FILE)
}
fn load(root: &Path) -> Result<Book> {
    match File::open(path(root)) {
        Ok(f) => serde_json::from_reader(io::BufReader::new(f)).map_err(|_| "disk"),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(Book::default()),
        Err(_) => Err("disk"),
    }
}
fn store(root: &Path, book: &Book) -> Result<()> {
    fs::create_dir_all(root).map_err(|_| "disk")?;
    let mut tmp = tempfile::NamedTempFile::new_in(root).map_err(|_| "disk")?;
    serde_json::to_writer_pretty(&mut tmp, book).map_err(|_| "disk")?;
    tmp.flush().map_err(|_| "disk")?;
    tmp.as_file().sync_all().map_err(|_| "disk")?;
    tmp.persist(path(root)).map_err(|_| "disk")?;
    Ok(())
}
/// Stored settings with defaults for keys older files lack, secrets blank.
fn blank_settings(a: &Stored) -> Map<String, Value> {
    let mut settings = a.settings.clone();
    settings.entry("fingerprint").or_insert_with(|| Value::String(String::new()));
    settings.entry("verify").or_insert(Value::Bool(false));
    settings.insert("password".into(), Value::String(String::new()));
    settings.insert("secret".into(), Value::String(String::new()));
    settings
}
fn public(a: &Stored) -> Value {
    let settings = blank_settings(a);
    json!({
        "id": a.id,
        "name": a.name,
        "settings": settings,
        "remember": a.remember,
        "stored": {"password": a.password.is_some(), "secret": a.secret.is_some()}
    })
}
fn valid_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|u| u.to_string() == id)
}

/// All accounts, secrets always blank.
pub fn list(root: &Path) -> Result<Vec<Value>> {
    let _g = LOCK.lock().map_err(|_| "busy")?;
    Ok(load(root)?.accounts.iter().map(public).collect())
}

/// Saved settings of one account with blank `password` / `secret`, ready to be
/// passed with the same id to [`resolve`] (which fills remembered secrets only
/// for the identical binding). Errors: `account` (malformed or unknown id),
/// `busy`, `disk`.
pub(crate) fn settings_for(root: &Path, id: &str) -> Result<Value> {
    if !valid_id(id) {
        return Err("account");
    }
    let _g = LOCK.lock().map_err(|_| "busy")?;
    let book = load(root)?;
    let a = book.accounts.iter().find(|a| a.id == id).ok_or("account")?;
    Ok(Value::Object(blank_settings(a)))
}

/// Creates or updates an account. Secrets are encrypted only when
/// `remember` is true; unticking it deletes any stored secret.
pub fn save(root: &Path, input: Input) -> Result<Value> {
    let settings = clean(&input.settings)?;
    let name = input.name.trim().to_owned();
    if name.is_empty() || name.chars().count() > 120 || name.contains(['\r', '\n', '\0']) {
        return Err("name");
    }
    let _g = LOCK.lock().map_err(|_| "busy")?;
    let mut book = load(root)?;
    let index = if input.id.is_empty() {
        if book.accounts.len() >= MAX_ACCOUNTS {
            return Err("full");
        }
        book.accounts.push(Stored {
            id: uuid::Uuid::new_v4().to_string(),
            ..Default::default()
        });
        book.accounts.len() - 1
    } else {
        if !valid_id(&input.id) {
            return Err("account");
        }
        book.accounts
            .iter()
            .position(|a| a.id == input.id)
            .ok_or("account")?
    };
    let old = book.accounts[index].clone();
    let id = old.id.clone();
    let mut next = Stored {
        id: id.clone(),
        name,
        settings,
        remember: input.remember,
        password: None,
        secret: None,
    };
    if input.remember {
        let pw_bind = password_binding(&next.settings)?;
        let typed = secret_text(&input.settings, "password");
        next.password = if !typed.is_empty() {
            Some(STANDARD.encode(vault::protect(typed.as_bytes(), &entropy(&id, &pw_bind))?))
        } else if old.remember && password_binding(&old.settings).ok().as_ref() == Some(&pw_bind) {
            old.password.clone()
        } else {
            None
        };
        if file_route(&text(&next.settings, "route")) {
            let ftp_bind = secret_binding(&next.settings)?;
            let typed = secret_text(&input.settings, "secret");
            next.secret = if !typed.is_empty() {
                Some(STANDARD.encode(vault::protect(typed.as_bytes(), &entropy(&id, &ftp_bind))?))
            } else if old.remember && secret_binding(&old.settings).ok().as_ref() == Some(&ftp_bind)
            {
                old.secret.clone()
            } else {
                None
            };
        }
    }
    book.accounts[index] = next;
    store(root, &book)?;
    Ok(public(&book.accounts[index]))
}

/// Removes an account and its encrypted secrets.
pub fn delete(root: &Path, id: &str) -> Result<()> {
    if !valid_id(id) {
        return Err("account");
    }
    let _g = LOCK.lock().map_err(|_| "busy")?;
    let mut book = load(root)?;
    let before = book.accounts.len();
    book.accounts.retain(|a| a.id != id);
    if book.accounts.len() == before {
        return Err("account");
    }
    store(root, &book)
}

fn reveal(id: &str, blob: &str, binding: &str) -> Result<String> {
    let bytes = STANDARD.decode(blob).map_err(|_| "vault")?;
    let plain = vault::unprotect(&bytes, &entropy(id, binding))?;
    String::from_utf8(plain).map_err(|_| "vault")
}

/// Fills a blank `password` / `secret` in `settings` from the remembered
/// account, only when the request targets exactly the same endpoint, user and
/// (for the FTP secret) route/host/port/login. Values the user typed are kept.
/// Errors: `account` (unknown id or binding mismatch), `vault` (cannot
/// decrypt), `disk`, `url`, `settings`.
pub fn resolve(root: &Path, account_id: &str, settings: Value) -> Result<Value> {
    let mut settings = settings;
    let obj = settings.as_object_mut().ok_or("settings")?;
    if account_id.is_empty() {
        return Ok(settings);
    }
    if !valid_id(account_id) {
        return Err("account");
    }
    let need_pw = secret_text(&Value::Object(obj.clone()), "password").is_empty();
    let route = text(obj, "route");
    let need_secret =
        file_route(&route) && secret_text(&Value::Object(obj.clone()), "secret").is_empty();
    if !need_pw && !need_secret {
        return Ok(settings);
    }
    let account = {
        let _g = LOCK.lock().map_err(|_| "busy")?;
        load(root)?
            .accounts
            .into_iter()
            .find(|a| a.id == account_id)
            .ok_or("account")?
    };
    if !account.remember {
        return Ok(settings);
    }
    if need_pw {
        if let Some(blob) = &account.password {
            let want = password_binding(obj)?;
            if password_binding(&account.settings)? != want {
                return Err("account");
            }
            let pw = reveal(&account.id, blob, &want)?;
            obj.insert("password".into(), Value::String(pw));
        }
    }
    if need_secret {
        if let Some(blob) = &account.secret {
            let want = secret_binding(obj)?;
            if secret_binding(&account.settings).ok().as_ref() != Some(&want) {
                return Err("account");
            }
            let s = reveal(&account.id, blob, &want)?;
            obj.insert("secret".into(), Value::String(s));
        }
    }
    Ok(settings)
}

#[cfg(windows)]
mod vault {
    use std::{ffi::c_void, ptr, slice};

    #[repr(C)]
    struct Blob {
        len: u32,
        data: *mut u8,
    }
    const CRYPTPROTECT_UI_FORBIDDEN: u32 = 0x1;
    #[link(name = "crypt32")]
    extern "system" {
        fn CryptProtectData(
            input: *const Blob,
            description: *const u16,
            entropy: *const Blob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            output: *mut Blob,
        ) -> i32;
        fn CryptUnprotectData(
            input: *const Blob,
            description: *mut *mut u16,
            entropy: *const Blob,
            reserved: *mut c_void,
            prompt: *mut c_void,
            flags: u32,
            output: *mut Blob,
        ) -> i32;
    }
    #[link(name = "kernel32")]
    extern "system" {
        fn LocalFree(mem: *mut c_void) -> *mut c_void;
    }
    fn blob(bytes: &[u8]) -> super::Result<Blob> {
        Ok(Blob {
            len: u32::try_from(bytes.len()).map_err(|_| "vault")?,
            data: bytes.as_ptr() as *mut u8,
        })
    }
    fn take(out: Blob, wipe: bool) -> Vec<u8> {
        // SAFETY: DPAPI returned a LocalAlloc'd buffer of `len` bytes.
        unsafe {
            let v = slice::from_raw_parts(out.data, out.len as usize).to_vec();
            if wipe {
                ptr::write_bytes(out.data, 0, out.len as usize);
            }
            LocalFree(out.data as *mut c_void);
            v
        }
    }
    pub fn protect(plain: &[u8], entropy: &[u8]) -> super::Result<Vec<u8>> {
        let (input, ent) = (blob(plain)?, blob(entropy)?);
        let mut out = Blob { len: 0, data: ptr::null_mut() };
        // SAFETY: all pointers are valid for the duration of the call.
        let ok = unsafe {
            CryptProtectData(
                &input,
                ptr::null(),
                &ent,
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 || out.data.is_null() {
            return Err("vault");
        }
        Ok(take(out, false))
    }
    pub fn unprotect(sealed: &[u8], entropy: &[u8]) -> super::Result<Vec<u8>> {
        let (input, ent) = (blob(sealed)?, blob(entropy)?);
        let mut out = Blob { len: 0, data: ptr::null_mut() };
        // SAFETY: all pointers are valid for the duration of the call.
        let ok = unsafe {
            CryptUnprotectData(
                &input,
                ptr::null_mut(),
                &ent,
                ptr::null_mut(),
                ptr::null_mut(),
                CRYPTPROTECT_UI_FORBIDDEN,
                &mut out,
            )
        };
        if ok == 0 || out.data.is_null() {
            return Err("vault");
        }
        Ok(take(out, true))
    }
}

#[cfg(not(windows))]
mod vault {
    pub fn protect(_: &[u8], _: &[u8]) -> super::Result<Vec<u8>> {
        Err("vault")
    }
    pub fn unprotect(_: &[u8], _: &[u8]) -> super::Result<Vec<u8>> {
        Err("vault")
    }
}

// ---- Tauri wrappers (root = app_local_data_dir/Drafts, same as main.rs) ----

fn root(app: &tauri::AppHandle) -> Result<PathBuf> {
    use tauri::Manager;
    Ok(app.state::<crate::Directory>().0.clone())
}

#[tauri::command]
pub async fn accounts(app: tauri::AppHandle) -> Result<Vec<Value>> {
    let root = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || list(&root))
        .await
        .map_err(|_| "busy")?
}

#[tauri::command]
pub async fn account_save(app: tauri::AppHandle, account: Input) -> Result<Value> {
    let root = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || save(&root, account))
        .await
        .map_err(|_| "busy")?
}

#[tauri::command]
pub async fn account_delete(app: tauri::AppHandle, id: String) -> Result<()> {
    let root = root(&app)?;
    tauri::async_runtime::spawn_blocking(move || delete(&root, &id))
        .await
        .map_err(|_| "busy")?
}

#[cfg(test)]
#[path = "accounts_tests.rs"]
mod tests;

#[cfg(test)]
#[path = "accounts_sftp_tests.rs"]
mod sftp_tests;

#[path = "account_transfer.rs"]
mod transfer_file;
#[tauri::command]
pub async fn account_transfer(dir: tauri::State<'_, crate::Directory>, password: String, id: Option<String>, file: Option<String>) -> Result<String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || transfer_file::run(&root, &password, id, file)).await.map_err(|_|"vault")?
}
