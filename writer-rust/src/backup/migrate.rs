//! Opt-in migration packages for moving Writer to another computer (alpha 39 #7).
//!
//! A package (`*.olwmig`) uses the verified, optionally AES-256-GCM encrypted
//! container of ordinary backups with its own magic, so a package can never
//! be mistaken for a backup and ordinary backups keep refusing every account
//! file. On top of the backup content (drafts database snapshot, history,
//! image blobs, attachments, publish state, organizer labels, maintenance
//! policy) it may carry, only when the user explicitly opts in:
//!
//! * `portable/settings.json` — the portable settings allowlist (the same keys
//!   as `portable-settings.js`); unknown keys and malformed values are dropped.
//! * `portable/accounts.json` — sanitised account *profiles*: display name,
//!   site, user, route, host, port, login, folders and the pinned SFTP host
//!   key. Never passwords, secrets, DPAPI blobs, the remember flag or ids.
//!   DPAPI blobs are bound to the old Windows user anyway; the new computer
//!   prompts for every password again.
//!
//! Creating and restoring both need explicit consent. Restoring always makes
//! a new, independent folder (`<data>/Restored/writer-migration-*` or a new
//! subfolder of a chosen folder outside the live library); live data, live
//! settings and live accounts are never touched. Every package is read back
//! and verified before it is reported, and both portable files are validated
//! again on restore — nothing in a package is trusted.
//!
//! 選用的移轉套件：內容與一般備份相同，另可在使用者明確同意後加入可攜設定
//! （白名單）與去除所有密碼／金鑰的帳號設定檔；新電腦上需重新輸入密碼。
//! 還原一律建立新的獨立資料夾，不碰目前的文章、設定與帳號。
use super::*;
use serde_json::{json, Map, Value};

pub const MAGIC: &[u8; 8] = b"OLWMIG\0\x01";
pub const EXTENSION: &str = "olwmig";
/// Largest `portable/...` entry.
pub(crate) const MAX_PORTABLE: u64 = 8 << 20;
/// Largest single setting value (a logo data URL is the biggest expected).
const MAX_SETTING: usize = 4 << 20;
const SETTINGS: &str = "portable/settings.json";
const ACCOUNTS: &str = "portable/accounts.json";
const RECORD: &str = "migration.json";
const MAX_PROFILES: usize = 200;

/// Portable settings allowlist; must equal `keys` in `portable-settings.js`
/// (checked by `tests/migration.test.js`). Credentials, recovery journals and
/// per-post publishing data are deliberately absent.
pub const PORTABLE_KEYS: [&str; 19] = [
    "olw.articleImages.cache",
    "olw.articleBatch",
    "writer.articleCenter.counts",
    "olw.ribbon.layout",
    "olw.editor.experience",
    "writer.image-workflows",
    "writer.preferences",
    "lang",
    "olw.theme",
    "olw.ribbon.qat",
    "olw.ribbon.density",
    "olw.ribbon.collapsed",
    "olw.toolbar.layout",
    "olw.picture.presets",
    "olw.picture.autopaste",
    "olw.picture.logo",
    "writer-rust.writing-shortcuts.v1",
    "writer.articleTemplates",
    "writer.related.snippets.v1",
];

/// Non-secret profile fields carried over (`verify` is added as a bool).
const PROFILE_FIELDS: [&str; 9] = [
    "site", "user", "route", "host", "port", "login", "folder", "public", "fingerprint",
];
/// Keys that must never appear anywhere in `portable/accounts.json`.
const FORBIDDEN: [&str; 7] = ["password", "secret", "remember", "stored", "id", "token", "key"];

/// What the `portable/` entries of a package hold (also in its manifest).
#[derive(Serialize, Deserialize, Clone, Debug, Default, PartialEq, Eq)]
pub struct Portable {
    /// Settings keys included.
    pub settings: u64,
    /// Sanitised account profiles included.
    pub accounts: u64,
    /// Display names of those profiles (their passwords must be re-entered).
    #[serde(default)]
    pub names: Vec<String>,
}

/// Options of [`create`]. `consent` must be true.
#[derive(Deserialize, Clone, Debug, Default)]
pub struct Options {
    /// Settings collected by `collectSettings()`; `None` leaves them out.
    #[serde(default)]
    pub settings: Option<Map<String, Value>>,
    /// Include sanitised account profiles.
    #[serde(default)]
    pub accounts: bool,
    #[serde(default)]
    pub consent: bool,
}

/// Options of [`restore`]. `consent` must be true; `dest` is an existing
/// folder outside the live library that receives a *new* subfolder.
#[derive(Deserialize, Clone, Debug, Default)]
pub struct RestoreOptions {
    #[serde(default)]
    pub settings: bool,
    #[serde(default)]
    pub accounts: bool,
    #[serde(default)]
    pub consent: bool,
    #[serde(default)]
    pub dest: Option<PathBuf>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Created {
    pub info: Info,
    pub portable: Portable,
    /// Settings keys left out (not on the allowlist or malformed).
    pub dropped: u64,
}

/// Manifest-only view of a package.
#[derive(Serialize, Clone, Debug)]
pub struct PackagePreview {
    pub encrypted: bool,
    pub created: u64,
    pub app: String,
    pub drafts: u64,
    pub history: u64,
    pub attachments: u64,
    pub remotes: u64,
    /// Organizer labels and maintenance policy files.
    pub settings: u64,
    pub bytes: u64,
    pub size: u64,
    pub portable: Portable,
    pub completeness: Completeness,
    /// Content recorded as left out.
    pub problems: Vec<String>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Migrated {
    /// The new independent folder (`settings.json`, `migration.json`, `Drafts/`).
    pub folder: String,
    /// Its `Drafts` folder: point Writer's drafts location here to use it.
    pub drafts: String,
    /// `<folder>/settings.json` when portable settings were restored.
    pub settings_file: Option<String>,
    pub settings: u64,
    /// Profiles recreated without any password.
    pub accounts: u64,
    /// Profiles that failed validation and were left out.
    pub skipped: u64,
    /// Profile names whose passwords must be entered again.
    pub reenter: Vec<String>,
    pub check: Check,
}

fn kind(name: &str) -> Option<Kind> {
    match name {
        SETTINGS | ACCOUNTS => Some(Kind::Portable),
        _ => kind_of(name),
    }
}

// ---- sanitising ----------------------------------------------------------------------------

fn prefix_ci(s: &str, p: &str) -> bool {
    s.get(..p.len()).is_some_and(|h| h.eq_ignore_ascii_case(p))
}

/// Same acceptance rules as `restoreSettings` in `portable-settings.js`, so a
/// restored `settings.json` always loads on the new computer.
fn setting_ok(key: &str, v: &str) -> bool {
    if v.len() > MAX_SETTING || v.contains('\0') {
        return false;
    }
    match key {
        "lang" => matches!(v, "zh" | "en"),
        "olw.theme" => matches!(v, "system" | "dark" | "light"),
        "olw.picture.logo" => ["data:image/jpeg;base64,", "data:image/png;base64,", "data:image/webp;base64,"]
            .iter()
            .any(|p| prefix_ci(v, p)),
        _ => serde_json::from_str::<Value>(v).is_ok_and(|j| j.is_object() || j.is_array()),
    }
}

/// Keeps allowlisted, well-formed string settings; returns them and the
/// number of entries dropped.
pub fn portable_settings(input: &Map<String, Value>) -> (Map<String, Value>, u64) {
    let mut out = Map::new();
    let mut dropped = 0;
    for (k, v) in input {
        match v.as_str() {
            Some(s) if PORTABLE_KEYS.contains(&k.as_str()) && setting_ok(k, s) => {
                out.insert(k.clone(), Value::String(s.to_owned()));
            }
            _ => dropped += 1,
        }
    }
    (out, dropped)
}

fn clean_text(s: &str, max: usize) -> bool {
    s.len() <= max && !s.contains(['\0', '\r', '\n'])
}

/// A credential-free profile `{name, settings}` built only from allowlisted
/// fields, or `None` when the input is unusable.
pub fn sanitize_profile(name: &Value, settings: &Value) -> Option<Value> {
    let name = name.as_str()?.trim();
    if name.is_empty() || !clean_text(name, 200) {
        return None;
    }
    let src = settings.as_object()?;
    let mut s = Map::new();
    for k in PROFILE_FIELDS {
        match src.get(k) {
            Some(Value::String(v)) if clean_text(v, 2048) => {
                s.insert(k.into(), Value::String(v.clone()));
            }
            Some(Value::Number(n)) if k == "port" && n.as_u64().is_some_and(|p| p <= 65_535) => {
                s.insert(k.into(), Value::Number(n.clone()));
            }
            None => {}
            _ => return None,
        }
    }
    s.insert("verify".into(), Value::Bool(src.get("verify").and_then(Value::as_bool).unwrap_or(false)));
    Some(json!({"name": name, "settings": s}))
}

/// True when any object anywhere in `v` has a key that may hold a secret.
fn has_forbidden(v: &Value) -> bool {
    match v {
        Value::Object(m) => m
            .iter()
            .any(|(k, x)| FORBIDDEN.contains(&k.to_ascii_lowercase().as_str()) || has_forbidden(x)),
        Value::Array(a) => a.iter().any(has_forbidden),
        _ => false,
    }
}

/// Sanitised profiles of the live library plus their names.
fn profiles(root: &Path) -> Result<(Vec<Value>, Vec<String>)> {
    let mut out = Vec::new();
    let mut names = Vec::new();
    // `accounts::list` already blanks secrets; only allowlisted fields are copied anyway.
    for a in crate::accounts::list(root)? {
        if let Some(p) = sanitize_profile(&a["name"], &a["settings"]) {
            names.push(p["name"].as_str().unwrap_or_default().to_owned());
            out.push(p);
        }
    }
    Ok((out, names))
}

/// Parses `portable/accounts.json` and re-sanitises every profile.
fn read_profiles(bytes: &[u8]) -> Result<Vec<Option<Value>>> {
    let doc: Value = serde_json::from_slice(bytes).map_err(|_| "format")?;
    let list = doc.get("profiles").and_then(Value::as_array).ok_or("format")?;
    if list.len() > MAX_PROFILES {
        return Err("format");
    }
    Ok(list.iter().map(|p| sanitize_profile(&p["name"], &p["settings"])).collect())
}

// ---- create --------------------------------------------------------------------------------

/// Writes a JSON document into the work folder and returns its archive source.
fn stage(work: &Path, file: &str, name: &str, value: &Value) -> Result<Source> {
    let bytes = serde_json::to_vec(value).map_err(|_| "disk")?;
    if bytes.len() as u64 > MAX_PORTABLE {
        return Err("too-large");
    }
    let path = work.join(file);
    fs::write(&path, &bytes).map_err(code)?;
    let (size, sha256) = hash_file(&path, MAX_PORTABLE)?;
    Ok(Source { entry: Entry { name: name.into(), size, sha256 }, path })
}

/// Creates a verified migration package in `dest` (default: the backup folder).
pub fn create(root: &Path, password: Option<&str>, dest: Option<&Path>, opts: &Options) -> Result<Created> {
    if !opts.consent {
        return Err("consent");
    }
    let _guard = BUSY.lock().map_err(|_| "busy")?;
    let target = match dest {
        Some(d) => {
            if !plain(d)?.is_dir() {
                return Err("path");
            }
            d.to_path_buf()
        }
        None => {
            let d = folder(root)?;
            ensure_dir(&d)?;
            d
        }
    };
    let need = estimate(root).saturating_mul(2).saturating_add(MARGIN);
    if crate::store::health::disk_space(&target).is_some_and(|(free, _)| free < need) {
        return Err("space");
    }
    let work = tempfile::Builder::new().prefix(".migration-").tempdir_in(&target).map_err(code)?;
    let db_copy = work.path().join(DATABASE);
    let (drafts, history) = snapshot(root, &db_copy)?;
    let (size, sha256) = hash_file(&db_copy, MAX_DATABASE)?;
    let mut skipped = Vec::new();
    let mut sources = vec![Source { entry: Entry { name: DATABASE.into(), size, sha256 }, path: db_copy }];
    sources.extend(collect(root, &mut skipped)?);
    let problems = status::assess(&sources[0].path, &sources, skipped)?;
    let mut portable = Portable::default();
    let mut dropped = 0;
    if let Some(input) = &opts.settings {
        let (clean, d) = portable_settings(input);
        dropped = d;
        if !clean.is_empty() {
            portable.settings = clean.len() as u64;
            sources.push(stage(work.path(), "settings.json", SETTINGS, &Value::Object(clean))?);
        }
    }
    if opts.accounts {
        let (list, names) = profiles(root)?;
        if !list.is_empty() {
            let doc = json!({"version": 1, "profiles": list});
            if has_forbidden(&doc) {
                return Err("secret");
            }
            portable.accounts = names.len() as u64;
            portable.names = names;
            sources.push(stage(work.path(), "accounts.json", ACCOUNTS, &doc)?);
        }
    }
    if sources.len() > MAX_ENTRIES {
        return Err("too-large");
    }
    let manifest = Manifest {
        format: FORMAT,
        created: now(),
        app: format!("writer-rust {}", env!("CARGO_PKG_VERSION")),
        drafts,
        history,
        entries: sources.iter().map(|s| s.entry.clone()).collect(),
        portable: Some(portable.clone()),
        incomplete: Some(problems.clone()),
    };
    let mut tmp = tempfile::NamedTempFile::new_in(work.path()).map_err(code)?;
    write_archive_as(MAGIC, tmp.as_file_mut(), password, &manifest, &sources)?;
    let check = verify(tmp.path(), password)?;
    if !check.ok {
        return Err("integrity");
    }
    let suffix = Uuid::new_v4().simple().to_string();
    let name = format!(
        "writer-migration-{}-{}-{}.{EXTENSION}",
        stamp(manifest.created),
        Completeness::tag(&problems),
        &suffix[..6]
    );
    let path = target.join(&name);
    tmp.persist_noclobber(&path).map_err(|e| code(e.error))?;
    Ok(Created { info: Info { problems, ..package_info(&path)? }, portable, dropped })
}

// ---- reading -------------------------------------------------------------------------------

fn valid_package(name: &str) -> Result<()> {
    if name.is_empty()
        || name.len() > 200
        || name.starts_with('.')
        || !name.ends_with(&format!(".{EXTENSION}"))
        || !name.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b, b'-' | b'_' | b'.'))
    {
        return Err("path");
    }
    Ok(())
}

/// A bare package name means the backup folder; otherwise a checked absolute path.
pub fn resolve(root: &Path, raw: &str) -> Result<PathBuf> {
    let raw = raw.trim();
    let p = if !raw.contains(['/', '\\', ':']) {
        valid_package(raw)?;
        folder(root)?.join(raw)
    } else {
        let p = user_path(raw)?;
        if !p.extension().is_some_and(|e| e.eq_ignore_ascii_case(EXTENSION)) {
            return Err("path");
        }
        p
    };
    if !plain(&p)?.is_file() {
        return Err("path");
    }
    Ok(p)
}

fn package_info(path: &Path) -> Result<Info> {
    let m = plain(path)?;
    let name = path.file_name().and_then(|n| n.to_str()).ok_or("path")?.to_owned();
    Ok(Info {
        scheduled: false,
        completeness: Completeness::of_name(&name),
        problems: Vec::new(),
        encrypted: header_as(MAGIC, path)?,
        size: m.len(),
        modified: m
            .modified()
            .ok()
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64),
        path: path.to_string_lossy().into_owned(),
        name,
    })
}

/// Packages in the backup folder, newest first.
pub fn list(root: &Path) -> Result<Vec<Info>> {
    let Ok(items) = fs::read_dir(folder(root)?) else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    for item in items.flatten() {
        let ok = item.file_name().to_str().is_some_and(|n| valid_package(n).is_ok());
        if ok && plain(&item.path()).is_ok_and(|m| m.is_file()) {
            if let Ok(info) = package_info(&item.path()) {
                out.push(info);
            }
        }
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| b.name.cmp(&a.name)));
    Ok(out)
}

/// Reads only the header and manifest.
pub fn preview(path: &Path, password: Option<&str>) -> Result<PackagePreview> {
    let size = plain(path)?.len();
    let (encrypted, mut body) = open_body_as(MAGIC, path, password)?;
    let m = read_manifest_as(&mut body, kind)?;
    let mut check = Check::default();
    for e in &m.entries {
        check.bytes += e.size;
        tally(&mut check, &e.name);
    }
    Ok(PackagePreview {
        completeness: Completeness::of(&m),
        problems: m.incomplete.unwrap_or_default(),
        encrypted,
        created: m.created,
        app: m.app,
        drafts: m.drafts,
        history: m.history,
        attachments: check.attachments,
        remotes: check.remotes,
        settings: check.settings,
        bytes: check.bytes,
        size,
        portable: m.portable.unwrap_or_default(),
    })
}

/// Validates the extracted `portable/` files against the manifest; adds
/// problem codes to `check`.
fn check_portable(drafts: &Path, m: &Manifest, check: &mut Check) {
    let declared = m.portable.clone().unwrap_or_default();
    let mut bad = |code: &str| {
        check.ok = false;
        check.problems.push(code.into());
    };
    match fs::read(drafts.join(SETTINGS)) {
        Ok(bytes) => match serde_json::from_slice::<Map<String, Value>>(&bytes) {
            Ok(map) => {
                let (clean, dropped) = portable_settings(&map);
                if dropped > 0 || clean.len() as u64 != declared.settings {
                    bad("portable-settings");
                }
            }
            Err(_) => bad("portable-settings"),
        },
        Err(_) if declared.settings > 0 => bad("portable-settings"),
        Err(_) => {}
    }
    match fs::read(drafts.join(ACCOUNTS)) {
        Ok(bytes) => {
            let forbidden = serde_json::from_slice::<Value>(&bytes).map_or(true, |v| has_forbidden(&v));
            match read_profiles(&bytes) {
                Ok(list) if !forbidden && list.iter().all(Option::is_some) && list.len() as u64 == declared.accounts => {}
                _ => bad("portable-accounts"),
            }
        }
        Err(_) if declared.accounts > 0 => bad("portable-accounts"),
        Err(_) => {}
    }
}

/// Reads and checks the whole package without keeping anything.
pub fn verify(path: &Path, password: Option<&str>) -> Result<Check> {
    let parent = path.parent().ok_or("path")?;
    let need = plain(path)?.len().saturating_add(MARGIN);
    let roomy = |dir: &Path| crate::store::health::disk_space(dir).map_or(true, |(free, _)| free >= need);
    let made = if roomy(parent) {
        tempfile::Builder::new().prefix(".verify-").tempdir_in(parent).or_else(|_| tempfile::tempdir())
    } else if roomy(&std::env::temp_dir()) {
        tempfile::tempdir()
    } else {
        return Err("space");
    };
    let work = made.map_err(code)?;
    let (mut check, m) = extract_as(MAGIC, kind, path, password, work.path())?;
    check_portable(work.path(), &m, &mut check);
    Ok(check)
}

// ---- restore -------------------------------------------------------------------------------

/// Refuses a destination inside the live drafts library.
fn independent(parent: &Path, root: &Path) -> Result<()> {
    let p = fs::canonicalize(parent).map_err(code)?;
    if let Ok(r) = fs::canonicalize(root) {
        if p.starts_with(&r) {
            return Err("path");
        }
    }
    Ok(())
}

/// Restores a package into a new independent folder. Never touches the live
/// library, live settings or live accounts. Profiles are recreated without
/// any password (`remember` off) so each must be entered again.
pub fn restore(root: &Path, path: &Path, password: Option<&str>, opts: &RestoreOptions) -> Result<Migrated> {
    if !opts.consent {
        return Err("consent");
    }
    let _guard = BUSY.lock().map_err(|_| "busy")?;
    let parent = match &opts.dest {
        Some(d) => {
            if !plain(d)?.is_dir() {
                return Err("path");
            }
            d.clone()
        }
        None => {
            let d = restored_folder(root)?;
            ensure_dir(&d)?;
            d
        }
    };
    independent(&parent, root)?;
    let need = plain(path)?.len().saturating_add(MARGIN);
    if crate::store::health::disk_space(&parent).is_some_and(|(free, _)| free < need) {
        return Err("space");
    }
    let work = tempfile::Builder::new().prefix(".migrating-").tempdir_in(&parent).map_err(code)?;
    let drafts = work.path().join("Drafts");
    fs::create_dir(&drafts).map_err(code)?;
    let (mut check, m) = extract_as(MAGIC, kind, path, password, &drafts)?;
    check_portable(&drafts, &m, &mut check);
    if !check.ok {
        return Err("integrity");
    }
    let mut settings_file = None;
    let mut settings = 0;
    if opts.settings {
        if let Ok(bytes) = fs::read(drafts.join(SETTINGS)) {
            let map: Map<String, Value> = serde_json::from_slice(&bytes).map_err(|_| "format")?;
            let (clean, _) = portable_settings(&map);
            settings = clean.len() as u64;
            let to = work.path().join("settings.json");
            fs::write(&to, serde_json::to_vec_pretty(&clean).map_err(|_| "disk")?).map_err(code)?;
            settings_file = Some("settings.json");
        }
    }
    let (mut accounts, mut skipped, mut reenter) = (0, 0, Vec::new());
    if opts.accounts {
        if let Ok(bytes) = fs::read(drafts.join(ACCOUNTS)) {
            for p in read_profiles(&bytes)? {
                let Some(p) = p else {
                    skipped += 1;
                    continue;
                };
                let mut s = p["settings"].as_object().cloned().unwrap_or_default();
                s.insert("password".into(), Value::String(String::new()));
                s.insert("secret".into(), Value::String(String::new()));
                let input = json!({"name": p["name"], "settings": s, "remember": false});
                let made = serde_json::from_value::<crate::accounts::Input>(input)
                    .map_err(|_| "settings")
                    .and_then(|i| crate::accounts::save(&drafts, i));
                match made {
                    Ok(_) => {
                        accounts += 1;
                        reenter.push(p["name"].as_str().unwrap_or_default().to_owned());
                    }
                    Err(_) => skipped += 1,
                }
            }
        }
    }
    // Our own freshly extracted copies; never part of the restored library.
    let portable_dir = drafts.join("portable");
    if portable_dir.exists() {
        fs::remove_dir_all(&portable_dir).map_err(code)?;
    }
    let record = json!({
        "format": 1,
        "created": m.created,
        "restored": now(),
        "app": m.app,
        "settings": settings,
        "accounts": accounts,
        "reenter": reenter,
    });
    fs::write(work.path().join(RECORD), serde_json::to_vec_pretty(&record).map_err(|_| "disk")?).map_err(code)?;
    let suffix = Uuid::new_v4().simple().to_string();
    let target = parent.join(format!("writer-migration-{}-{}", stamp(now()), &suffix[..6]));
    if target.exists() {
        return Err("exists");
    }
    let kept = work.keep();
    if let Err(e) = fs::rename(&kept, &target) {
        let _ = fs::remove_dir_all(&kept); // our own fresh temporary folder
        return Err(code(e));
    }
    Ok(Migrated {
        folder: target.to_string_lossy().into_owned(),
        drafts: target.join("Drafts").to_string_lossy().into_owned(),
        settings_file: settings_file.map(|f| target.join(f).to_string_lossy().into_owned()),
        settings,
        accounts,
        skipped,
        reenter,
        check,
    })
}

// ---- Tauri commands ------------------------------------------------------------------------

fn dest_of(raw: Option<String>) -> Result<Option<PathBuf>> {
    raw.filter(|d| !d.trim().is_empty()).map(|d| user_path(&d)).transpose()
}

/// `invoke('migration_list')` → `[Info]` of `.olwmig` packages in the backup folder.
#[tauri::command]
pub async fn migration_list(dir: tauri::State<'_, crate::Directory>) -> Result<Vec<Info>> {
    let root = dir.0.clone();
    blocking(move || list(&root)).await
}

/// `invoke('migration_create', {password, dest, settings, accounts, consent})` → `Created`.
/// `settings` is the object from `collectSettings()` or null; `consent` must be true.
#[tauri::command]
pub async fn migration_create(
    dir: tauri::State<'_, crate::Directory>,
    password: Option<String>,
    dest: Option<String>,
    settings: Option<Map<String, Value>>,
    accounts: Option<bool>,
    consent: bool,
) -> Result<Created> {
    let root = dir.0.clone();
    blocking(move || {
        let dest = dest_of(dest)?;
        let pw = password.filter(|p| !p.is_empty());
        let opts = Options { settings, accounts: accounts.unwrap_or(false), consent };
        create(&root, pw.as_deref(), dest.as_deref(), &opts)
    })
    .await
}

/// `invoke('migration_inspect', {path, password})` → `PackagePreview`.
#[tauri::command]
pub async fn migration_inspect(
    dir: tauri::State<'_, crate::Directory>,
    path: String,
    password: Option<String>,
) -> Result<PackagePreview> {
    let root = dir.0.clone();
    blocking(move || preview(&resolve(&root, &path)?, password.as_deref())).await
}

/// `invoke('migration_verify', {path, password})` → `Check`.
#[tauri::command]
pub async fn migration_verify(
    dir: tauri::State<'_, crate::Directory>,
    path: String,
    password: Option<String>,
) -> Result<Check> {
    let root = dir.0.clone();
    blocking(move || verify(&resolve(&root, &path)?, password.as_deref())).await
}

/// `invoke('migration_restore', {path, password, settings, accounts, consent, dest})` → `Migrated`.
#[tauri::command]
#[allow(clippy::too_many_arguments)]
pub async fn migration_restore(
    dir: tauri::State<'_, crate::Directory>,
    path: String,
    password: Option<String>,
    settings: Option<bool>,
    accounts: Option<bool>,
    consent: bool,
    dest: Option<String>,
) -> Result<Migrated> {
    let root = dir.0.clone();
    blocking(move || {
        let opts = RestoreOptions {
            settings: settings.unwrap_or(false),
            accounts: accounts.unwrap_or(false),
            consent,
            dest: dest_of(dest)?,
        };
        restore(&root, &resolve(&root, &path)?, password.as_deref(), &opts)
    })
    .await
}

#[cfg(test)]
#[path = "migrate_tests.rs"]
mod tests;
