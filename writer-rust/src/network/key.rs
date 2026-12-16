//! SFTP private-key files for the transfer manager (`manager.rs`).
//!
//! Only the *path* of a key file is remembered, per account, in
//! `<Drafts>/transfer-keys.json`. The key itself never leaves the disk through this
//! module: it is read only to classify its format and whether it is passphrase
//! protected, and is handed to libssh2 by path at connection time. Passphrases are
//! never stored. Accepted: local absolute paths (no UNC / device paths, no `..`),
//! regular files up to 64 KiB holding a PEM or OpenSSH private key. PuTTY `.ppk` and
//! public keys are refused with distinct codes so the UI can explain them.
//!
//! Error codes: `key` (missing, unreadable or not a private key), `ppk` (PuTTY format:
//! convert with PuTTYgen → Export OpenSSH key), `public` (a public key was chosen),
//! `account`, `busy`, `disk`.
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{de::DeserializeOwned, Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Component, Path, PathBuf},
    sync::Mutex,
};

type Result<T> = std::result::Result<T, &'static str>;

const FILE: &str = "transfer-keys.json";
const UPLOAD_OPTIONS: &str = "transfer-options.json";
pub const MAX_KEY_BYTES: u64 = 64 * 1024;
static LOCK: Mutex<()> = Mutex::new(());

/// What the UI may know about a key file. Never contains key material.
#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct KeyInfo {
    pub path: String,
    /// `openssh`, `pem` (PKCS#1 / SEC1) or `pkcs8`.
    pub format: &'static str,
    pub encrypted: bool,
}

/// Checks that `raw` is a plain local absolute path. Nothing is read.
pub fn local_path(raw: &str) -> Result<PathBuf> {
    let s = raw.trim();
    if s.is_empty() || s.len() > 1024 || s.chars().any(char::is_control) {
        return Err("key");
    }
    // UNC shares, `\\?\` / `\\.\` device paths and `//host` forms are refused: a key
    // file must be on a local disk the user controls.
    if s.starts_with("\\\\") || s.starts_with("//") || s.starts_with("\\/") || s.starts_with("/\\") {
        return Err("key");
    }
    let p = PathBuf::from(s);
    if !p.is_absolute() || p.components().any(|c| matches!(c, Component::ParentDir | Component::CurDir)) {
        return Err("key");
    }
    #[cfg(windows)]
    {
        let b = s.as_bytes();
        if !(b.len() >= 3 && b[0].is_ascii_alphabetic() && b[1] == b':' && matches!(b[2], b'\\' | b'/')) {
            return Err("key");
        }
    }
    Ok(p)
}

/// Classifies key text: `(format, encrypted)`.
pub fn classify(text: &str) -> Result<(&'static str, bool)> {
    let text = text.trim_start_matches('\u{feff}');
    let first = text.lines().map(str::trim).find(|l| !l.is_empty()).unwrap_or("");
    if first.starts_with("PuTTY-User-Key-File-") {
        return Err("ppk");
    }
    if first.starts_with("ssh-")
        || first.starts_with("ecdsa-")
        || first.starts_with("sk-")
        || first.contains("PUBLIC KEY")
    {
        return Err("public");
    }
    match first {
        "-----BEGIN OPENSSH PRIVATE KEY-----" => {
            let body = pem_body(text, "OPENSSH PRIVATE KEY").ok_or("key")?;
            Ok(("openssh", openssh_encrypted(&body)?))
        }
        "-----BEGIN RSA PRIVATE KEY-----" | "-----BEGIN EC PRIVATE KEY-----" | "-----BEGIN DSA PRIVATE KEY-----" => {
            let label = &first[11..first.len() - 5];
            pem_body(text, label).ok_or("key")?;
            Ok(("pem", text.lines().any(|l| l.trim() == "Proc-Type: 4,ENCRYPTED")))
        }
        "-----BEGIN PRIVATE KEY-----" => {
            pem_body(text, "PRIVATE KEY").ok_or("key")?;
            Ok(("pkcs8", false))
        }
        "-----BEGIN ENCRYPTED PRIVATE KEY-----" => {
            pem_body(text, "ENCRYPTED PRIVATE KEY").ok_or("key")?;
            Ok(("pkcs8", true))
        }
        _ => Err("key"),
    }
}

/// Base64-decoded body between `BEGIN label` and `END label` (header lines skipped).
fn pem_body(text: &str, label: &str) -> Option<Vec<u8>> {
    let begin = format!("-----BEGIN {label}-----");
    let end = format!("-----END {label}-----");
    let mut inside = false;
    let mut b64 = String::new();
    for line in text.lines().map(str::trim) {
        if line == begin {
            inside = true;
        } else if line == end {
            return if inside && !b64.is_empty() { STANDARD.decode(b64).ok() } else { None };
        } else if inside && !line.contains(':') {
            b64.push_str(line);
        }
    }
    None
}

/// `openssh-key-v1\0`, then a length-prefixed cipher name: anything but `none` means
/// the key needs a passphrase.
fn openssh_encrypted(body: &[u8]) -> Result<bool> {
    const MAGIC: &[u8] = b"openssh-key-v1\0";
    let rest = body.strip_prefix(MAGIC).ok_or("key")?;
    let len = u32::from_be_bytes(rest.get(..4).ok_or("key")?.try_into().map_err(|_| "key")?) as usize;
    let cipher = rest.get(4..4 + len).ok_or("key")?;
    if cipher.is_empty() || len > 64 {
        return Err("key");
    }
    Ok(cipher != b"none")
}

/// Validates a key file and describes it. Reads at most [`MAX_KEY_BYTES`].
pub fn inspect(raw: &str) -> Result<KeyInfo> {
    let path = local_path(raw)?;
    let meta = fs::metadata(&path).map_err(|_| "key")?;
    if !meta.is_file() || meta.len() == 0 || meta.len() > MAX_KEY_BYTES {
        return Err("key");
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    File::open(&path)
        .and_then(|f| f.take(MAX_KEY_BYTES + 1).read_to_end(&mut bytes))
        .map_err(|_| "key")?;
    let text = String::from_utf8(bytes).map_err(|_| "key")?;
    let (format, encrypted) = classify(&text)?;
    Ok(KeyInfo { path: path.to_string_lossy().into_owned(), format, encrypted })
}

fn valid_id(id: &str) -> bool {
    uuid::Uuid::parse_str(id).is_ok_and(|u| u.to_string() == id)
}
fn load<T: DeserializeOwned>(root: &Path, file: &str) -> Result<BTreeMap<String, T>> {
    match File::open(root.join(file)) {
        Ok(f) => serde_json::from_reader(io::BufReader::new(f)).map_err(|_| "disk"),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(BTreeMap::new()),
        Err(_) => Err("disk"),
    }
}
fn store<T: Serialize>(root: &Path, file: &str, map: &BTreeMap<String, T>) -> Result<()> {
    fs::create_dir_all(root).map_err(|_| "disk")?;
    let mut tmp = tempfile::NamedTempFile::new_in(root).map_err(|_| "disk")?;
    serde_json::to_writer_pretty(&mut tmp, map).map_err(|_| "disk")?;
    tmp.flush().map_err(|_| "disk")?;
    tmp.as_file().sync_all().map_err(|_| "disk")?;
    tmp.persist(root.join(file)).map_err(|_| "disk")?;
    Ok(())
}

/// Remembered key path of an account, if any (not re-validated).
pub fn get(root: &Path, account: &str) -> Result<Option<String>> {
    if !valid_id(account) {
        return Err("account");
    }
    let _g = LOCK.lock().map_err(|_| "busy")?;
    Ok(load(root, FILE)?.remove(account))
}

/// Remembers (`Some`) or forgets (`None` / blank) the key path of an account. A path is
/// stored only after [`inspect`] accepts it.
pub fn set(root: &Path, account: &str, path: Option<&str>) -> Result<Option<KeyInfo>> {
    if !valid_id(account) {
        return Err("account");
    }
    let info = match path.map(str::trim).filter(|p| !p.is_empty()) {
        Some(p) => Some(inspect(p)?),
        None => None,
    };
    let _g = LOCK.lock().map_err(|_| "busy")?;
    let mut map = load(root, FILE)?;
    match &info {
        Some(i) => map.insert(account.to_owned(), i.path.clone()),
        None => map.remove(account),
    };
    store(root, FILE, &map)?;
    Ok(info)
}

/// Drops entries of accounts that no longer exist. Returns how many were removed.
pub fn prune(root: &Path, keep: &[String]) -> Result<usize> {
    let _g = LOCK.lock().map_err(|_| "busy")?;
    let mut map = load::<String>(root, FILE)?;
    let before = map.len();
    map.retain(|k, _| keep.iter().any(|id| id == k));
    let removed = before - map.len();
    if removed > 0 {
        store(root, FILE, &map)?;
    }
    Ok(removed)
}

#[derive(Default, Deserialize, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Folders {
    #[default]
    Flat,
    Date,
    Post,
    DatePost,
}

#[derive(Default, Deserialize, Serialize)]
#[serde(default)]
pub struct UploadOptions {
    pub folders: Folders,
    pub cdn: Option<String>,
    pub pattern: Option<String>,
}

/// Custom patterns apply only to generated filenames. Never accept absolute paths
/// or arbitrary extensions, even from a manually edited profile.
fn patterned(pattern: &str, name: &str) -> Result<String> {
    let (stem, ext) = name.rsplit_once('.').ok_or("settings")?;
    let mut parts = stem.rsplitn(3, '-');
    let (Some(seq), Some(date), Some(slug)) = (parts.next(), parts.next(), parts.next()) else {
        return Err("settings");
    };
    if pattern.len() > 240 || !pattern.ends_with(".{ext}") || !pattern.contains("{seq}")
        || date.len()!=8 || !date.bytes().all(|b| b.is_ascii_digit())
        || seq.is_empty() || !seq.bytes().all(|b| b.is_ascii_digit())
        || !super::manager::valid_name(slug) || !matches!(ext,"png"|"jpg"|"jpeg"|"gif"|"webp"|"avif") {
        return Err("settings")
    }
    let path = pattern.replace("{day}", &date[6..]).replace("{year}", &date[..4]).replace("{month}", &date[4..6])
        .replace("{date}", date).replace("{slug}", slug).replace("{seq}", seq).replace("{ext}", ext);
    if path.contains(['{','}','%','#']) || !path.split('/').all(super::manager::valid_name)
        || olw_upload::split_relative(&path).is_none() {return Err("settings")}
    Ok(path)
}

impl UploadOptions {
    pub fn target(&self, name: &str) -> Result<String> {
        match self.pattern.as_deref().filter(|s|!s.is_empty()) {
            Some(pattern) => patterned(pattern, name),
            None => Ok(self.path(name)),
        }
    }

    pub fn path(&self, name: &str) -> String {
        // Auto folders apply to generated post-date-index.ext names. Explicit
        // relative paths from callers retain their original directory layout.
        if matches!(self.folders, Folders::Flat) || name.contains('/') {
            return name.to_owned();
        }
        let mut pieces = name.rsplitn(3, '-');
        let (Some(_index), Some(date), Some(post)) =
            (pieces.next(), pieces.next(), pieces.next())
        else {
            return name.to_owned();
        };
        if date.len() != 8 || !date.bytes().all(|b| b.is_ascii_digit())
            || !super::manager::valid_name(post)
        {
            return name.to_owned();
        }
        let month = format!("{}/{}", &date[..4], &date[4..6]);
        match self.folders {
            Folders::Flat => name.to_owned(),
            Folders::Date => format!("{month}/{name}"),
            Folders::Post => format!("{post}/{name}"),
            Folders::DatePost => format!("{month}/{post}/{name}"),
        }
    }
}

pub fn upload_options(root: &Path, account: &str) -> Result<UploadOptions> {
    if !valid_id(account) {
        return Err("account");
    }
    let _g = LOCK.lock().map_err(|_| "busy")?;
    Ok(load(root, UPLOAD_OPTIONS)?.remove(account).unwrap_or_default())
}

pub(super) fn set_upload_options(
    root: &Path, account: &str, mut options: UploadOptions,
) -> Result<()> {
    let raw = crate::accounts::settings_for(root, account)?;
    if !matches!(raw["route"].as_str(), Some("ftp" | "ftps" | "sftp")) {
        return Err("settings");
    }
    options.pattern = options.pattern.map(|v|v.trim().to_owned()).filter(|v|!v.is_empty());
    options.target("sample-post-20261215-01.webp")?;
    options.cdn = options.cdn.as_deref().map(str::trim).filter(|s| !s.is_empty())
        .map(super::endpoint).transpose()?.map(String::from);
    let _g = LOCK.lock().map_err(|_| "busy")?;
    let mut map = load(root, UPLOAD_OPTIONS)?;
    map.insert(account.to_owned(), options);
    store(root, UPLOAD_OPTIONS, &map)
}

#[cfg(test)]
#[path = "key_tests.rs"]
mod tests;
