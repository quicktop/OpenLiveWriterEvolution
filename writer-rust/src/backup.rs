//! Portable backups of the drafts library (alpha 15, section 15).
//!
//! * The live `drafts.sqlite` is copied with the SQLite online backup API, so a
//!   consistent snapshot is taken while Writer keeps saving. The snapshot must
//!   pass `PRAGMA integrity_check` before it is archived.
//! * An archive (`*.olwbak`) holds the snapshot (current drafts, full history,
//!   image blobs, kept originals), every content-addressed file in
//!   `attachments/` and the `<id>.remote` publishing state files. Passwords and
//!   account settings are never part of a backup.
//! * Optional encryption: AES-256-GCM in 1 MiB authenticated chunks, key from
//!   PBKDF2-HMAC-SHA256 (600 000 iterations, random salt), all through the
//!   Windows CNG system library (`bcrypt.dll`); no password is ever stored.
//! * Every new archive is read back and verified before it is reported.
//! * Restore never touches current data: it extracts into a new folder under
//!   `<data>/Restored/`, re-hashes every entry and integrity-checks the
//!   database. Nothing is ever overwritten or deleted automatically; scheduled
//!   backups only add files.
//!
//! * Alpha 27: organizer labels and the maintenance policy (both credential
//!   free) are archived too; free disk space is checked before writing;
//!   archives can be previewed from their manifest alone; opt-in rotation of
//!   scheduled backups only *moves* older `-auto-` archives into
//!   `Backups/Retired/`, where they stay restorable until the user explicitly
//!   purges them. Manual backups are never rotated.
//!
//! 可攜式備份：線上備份 SQLite、附件與發佈狀態，可選 AES-256-GCM 加密；
//! 還原一律解到新資料夾，絕不覆寫或自動刪除任何資料。
//! 自動備份輪替為選用功能，只會把舊的自動備份移到 Retired 資料夾，仍可還原；
//! 只有使用者明確確認才會清除。
//!
//! Archive layout (little endian):
//! `MAGIC(8) mode(1)` then, for mode 1, `salt(16) iterations(u32) prefix(8)`.
//! The body is `manifest_len(u32) manifest_json entry_bytes...` in manifest
//! order. Mode 0 stores the body as is; mode 1 stores frames
//! `last(1) len(u32) ciphertext(len) tag(16)` whose nonce is
//! `prefix || counter(u32 BE)` and whose additional data is
//! `header || counter(u32 BE) || last`, so reordering, truncation and appended
//! data are all detected.
use rusqlite::{Connection, OpenFlags};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    collections::HashSet,
    fmt,
    fs::{self, File},
    io::{self, BufReader, BufWriter, Read, Write},
    path::{Component, Path, PathBuf, Prefix},
    sync::Mutex,
    time::{SystemTime, UNIX_EPOCH},
};
use uuid::Uuid;

type Result<T> = std::result::Result<T, &'static str>;

pub const MAGIC: &[u8; 8] = b"OLWBAK\0\x01";
pub const EXTENSION: &str = "olwbak";
const FORMAT: u32 = 1;
const CHUNK: usize = 1 << 20;
const TAG: usize = 16;
const ITERATIONS: u32 = 600_000;
const MIN_ITERATIONS: u32 = 100_000;
const MAX_ITERATIONS: u32 = 10_000_000;
const MAX_MANIFEST: u32 = 16 << 20;
const MAX_ENTRIES: usize = 1_000_000;
const MAX_ATTACHMENT: u64 = 12 << 20;
const MAX_REMOTE: u64 = 1 << 20;
const MAX_DATABASE: u64 = 1 << 40;
pub const MIN_PASSWORD: usize = 8;
pub const MAX_PASSWORD: usize = 1024;
pub const MIN_HOURS: u32 = 1;
pub const MAX_HOURS: u32 = 24 * 30;
const DATABASE: &str = crate::store::DATABASE;
/// Rotation keeps at least this many newest scheduled backups.
pub const MIN_KEEP: u32 = 3;
pub const MAX_KEEP: u32 = 365;
/// Credential-free settings files that are archived when present.
const ORGANIZER: &str = "organizer.json";
const POLICY: &str = "maintenance/settings.json";
const RETIRED: &str = "Retired";
/// Extra room kept free on top of every space estimate.
const MARGIN: u64 = 16 << 20;

/// Serialises backup, restore and scheduled runs inside this process.
static BUSY: Mutex<()> = Mutex::new(());

// ---- error plumbing ------------------------------------------------------------------------

/// An error code carried inside `io::Error` so stream adapters can report it.
#[derive(Debug)]
struct Code(&'static str);
impl fmt::Display for Code {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        f.write_str(self.0)
    }
}
impl std::error::Error for Code {}
fn fail(code: &'static str) -> io::Error {
    io::Error::new(io::ErrorKind::InvalidData, Code(code))
}
fn code(e: io::Error) -> &'static str {
    if let Some(c) = e.get_ref().and_then(|i| i.downcast_ref::<Code>()) {
        return c.0;
    }
    match e.kind() {
        io::ErrorKind::UnexpectedEof => "truncated",
        io::ErrorKind::AlreadyExists => "exists",
        io::ErrorKind::NotFound => "missing",
        io::ErrorKind::PermissionDenied => "denied",
        _ => "disk",
    }
}
fn db(e: rusqlite::Error) -> &'static str {
    match e {
        rusqlite::Error::SqliteFailure(f, _) => match f.code {
            rusqlite::ErrorCode::DatabaseBusy | rusqlite::ErrorCode::DatabaseLocked => "busy",
            rusqlite::ErrorCode::DatabaseCorrupt | rusqlite::ErrorCode::NotADatabase => "integrity",
            rusqlite::ErrorCode::CannotOpen => "missing",
            _ => "disk",
        },
        _ => "disk",
    }
}

// ---- small helpers -------------------------------------------------------------------------

pub(crate) fn now() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .unwrap_or_default()
        .as_millis() as u64
}

/// `YYYYMMDD-HHMMSS` (UTC) for file names.
pub(crate) fn stamp(ms: u64) -> String {
    let s = ms / 1000;
    let (days, sod) = ((s / 86_400) as i64, s % 86_400);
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
        "{y:04}{m:02}{d:02}-{:02}{:02}{:02}",
        sod / 3600,
        sod / 60 % 60,
        sod % 60
    )
}

fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

fn is_hash(s: &str) -> bool {
    s.len() == 64 && s.bytes().all(|b| matches!(b, b'0'..=b'9' | b'a'..=b'f'))
}

/// Rejects symlinks and other reparse points.
fn plain(path: &Path) -> Result<fs::Metadata> {
    let m = fs::symlink_metadata(path).map_err(|e| code(e))?;
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(&m) & 0x400 != 0 {
        return Err("path");
    }
    if m.file_type().is_symlink() {
        return Err("path");
    }
    Ok(m)
}

/// A user supplied local path: absolute, no `..`, no device or verbatim prefix.
pub(crate) fn user_path(raw: &str) -> Result<PathBuf> {
    let raw = raw.trim();
    if raw.is_empty() || raw.len() > 4096 || raw.contains('\0') {
        return Err("path");
    }
    let path = PathBuf::from(raw);
    if !path.is_absolute() {
        return Err("path");
    }
    for c in path.components() {
        match c {
            Component::ParentDir => return Err("path"),
            Component::Prefix(p) => match p.kind() {
                Prefix::Disk(_) | Prefix::UNC(..) => (),
                _ => return Err("path"),
            },
            _ => (),
        }
    }
    Ok(path)
}

/// Kind of a stored entry name; `None` when the name is not allowed.
#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Database,
    Attachment,
    Remote,
    /// Migration-package only (`portable/...`); never valid in a backup.
    Portable,
}
fn kind_of(name: &str) -> Option<Kind> {
    if name == ORGANIZER || name == POLICY {
        return Some(Kind::Remote);
    }
    if name == DATABASE {
        return Some(Kind::Database);
    }
    if let Some(file) = name.strip_prefix("attachments/") {
        let (stem, ext) = file.split_once('.')?;
        return (is_hash(stem) && matches!(ext, "png" | "jpg" | "webp" | "gif" | "avif"))
            .then_some(Kind::Attachment);
    }
    // Preserve the per-image no-resend guard even across a restore.
    let id = if let Some(stem) = name.strip_suffix(".staging") {
        let (draft, digest) = stem.split_once('.')?;
        if !is_hash(digest) { return None; }
        draft
    } else {
        name.strip_suffix(".remote")?
    };
    Uuid::parse_str(id)
        .is_ok_and(|u| u.to_string() == id)
        .then_some(Kind::Remote)
}
fn limit(kind: Kind) -> u64 {
    match kind {
        Kind::Database => MAX_DATABASE,
        Kind::Attachment => MAX_ATTACHMENT,
        Kind::Remote => MAX_REMOTE,
        Kind::Portable => migrate::MAX_PORTABLE,
    }
}

// ---- public data ---------------------------------------------------------------------------

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    pub size: u64,
    pub sha256: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
pub struct Manifest {
    pub format: u32,
    pub created: u64,
    pub app: String,
    pub drafts: u64,
    pub history: u64,
    pub entries: Vec<Entry>,
    /// Migration packages only: what the `portable/` entries hold. Absent
    /// (and not serialised) in ordinary backups, so their bytes are unchanged.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub portable: Option<migrate::Portable>,
    /// Problem codes of content that could not be archived (empty = complete).
    /// Absent in archives of older builds, which ignore this field.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub incomplete: Option<Vec<String>>,
}

/// One archive in the backup folder.
#[derive(Serialize, Clone, Debug)]
pub struct Info {
    pub name: String,
    pub path: String,
    pub size: u64,
    pub modified: u64,
    pub encrypted: bool,
    pub scheduled: bool,
    pub completeness: Completeness,
    /// What a just created archive had to leave out; empty in listings.
    pub problems: Vec<String>,
}

/// Result of verifying an archive or checking the live library.
#[derive(Serialize, Clone, Debug, Default)]
pub struct Check {
    pub ok: bool,
    pub encrypted: bool,
    pub created: u64,
    pub drafts: u64,
    pub history: u64,
    pub attachments: u64,
    pub remotes: u64,
    /// Credential-free settings files (organizer labels, maintenance policy).
    pub settings: u64,
    pub bytes: u64,
    /// Problem codes (for example `integrity`, `attachment-mismatch:<name>`).
    pub problems: Vec<String>,
    /// Archives only: whether anything was left out. `ok` stays true for an
    /// intact partial archive, which can still be restored.
    pub completeness: Option<Completeness>,
}

#[derive(Serialize, Clone, Debug)]
pub struct Restored {
    /// New `Drafts`-shaped folder holding the recovered library.
    pub folder: String,
    pub check: Check,
}

#[derive(Serialize, Deserialize, Clone, Copy, Debug, PartialEq, Eq)]
pub struct Schedule {
    pub enabled: bool,
    pub hours: u32,
    /// Time (ms) of the last scheduled backup, 0 if none.
    pub last: u64,
    /// Opt-in rotation: newest scheduled backups kept in the backup folder
    /// (`MIN_KEEP..=MAX_KEEP`); older ones move to `Retired/`. 0 = off.
    #[serde(default)]
    pub keep: u32,
}
impl Default for Schedule {
    fn default() -> Self {
        Schedule { enabled: false, hours: 24, last: 0, keep: 0 }
    }
}

#[derive(Serialize, Clone, Debug)]
pub struct Overview {
    pub folder: String,
    pub backups: Vec<Info>,
    pub schedule: Schedule,
    pub due: bool,
    /// Rotated scheduled backups in `Backups/Retired`, still restorable.
    pub retired: Vec<Info>,
    /// Last scheduled run of this session, when it failed.
    pub failed: Option<Failure>,
}

/// Manifest-only view of an archive (`backup_inspect`); nothing is extracted.
#[derive(Serialize, Clone, Debug)]
pub struct Preview {
    pub encrypted: bool,
    pub created: u64,
    pub app: String,
    pub drafts: u64,
    pub history: u64,
    pub attachments: u64,
    pub remotes: u64,
    pub settings: u64,
    /// Bytes a restore extracts.
    pub bytes: u64,
    pub size: u64,
    pub completeness: Completeness,
    /// Content recorded as left out.
    pub problems: Vec<String>,
}

/// One earlier restore under `<data>/Restored`.
#[derive(Serialize, Clone, Debug)]
pub struct RestoredInfo {
    pub name: String,
    /// The `Drafts` folder inside it.
    pub folder: String,
    pub modified: u64,
    pub drafts: u64,
    pub history: u64,
}

/// Disk usage of the library and its backups (`backup_capacity`).
#[derive(Serialize, Clone, Debug, Default)]
pub struct Capacity {
    pub store: crate::store::health::Stats,
    pub attachments: u64,
    pub attachment_bytes: u64,
    pub remotes: u64,
    /// Uncompressed size of the next backup (database, WAL and files).
    pub estimate: u64,
    pub backups: u64,
    pub backup_bytes: u64,
    pub retired: u64,
    pub retired_bytes: u64,
    pub restored: u64,
    /// Free / total bytes of the backup folder's volume (`null` if unknown).
    pub free: Option<u64>,
    pub total: Option<u64>,
    /// Whether a backup to the backup folder is expected to fit.
    pub fits: bool,
}

// ---- locations -----------------------------------------------------------------------------

/// `<data>` = parent of the drafts root (`.../Drafts`).
fn base(root: &Path) -> Result<&Path> {
    root.parent().ok_or("path")
}
pub fn folder(root: &Path) -> Result<PathBuf> {
    Ok(crate::storage::backups(root).unwrap_or(base(root)?.join("Backups")))
}
fn restored_folder(root: &Path) -> Result<PathBuf> {
    Ok(base(root)?.join("Restored"))
}
fn ensure_dir(dir: &Path) -> Result<()> {
    fs::create_dir_all(dir).map_err(code)?;
    if !plain(dir)?.is_dir() {
        return Err("path");
    }
    Ok(())
}

// ---- Windows CNG (bcrypt.dll) --------------------------------------------------------------

#[cfg(windows)]
pub(crate) mod cng {
    use std::ffi::c_void;
    type Handle = *mut c_void;

    #[repr(C)]
    struct AuthInfo {
        cb_size: u32,
        version: u32,
        nonce: *mut u8,
        cb_nonce: u32,
        auth: *mut u8,
        cb_auth: u32,
        tag: *mut u8,
        cb_tag: u32,
        mac: *mut u8,
        cb_mac: u32,
        cb_aad: u32,
        cb_data: u64,
        flags: u32,
    }

    #[link(name = "bcrypt")]
    extern "system" {
        fn BCryptOpenAlgorithmProvider(h: *mut Handle, alg: *const u16, imp: *const u16, flags: u32) -> i32;
        fn BCryptCloseAlgorithmProvider(h: Handle, flags: u32) -> i32;
        fn BCryptSetProperty(h: Handle, prop: *const u16, input: *const u8, cb: u32, flags: u32) -> i32;
        fn BCryptGenerateSymmetricKey(h: Handle, key: *mut Handle, obj: *mut u8, cb_obj: u32, secret: *const u8, cb_secret: u32, flags: u32) -> i32;
        fn BCryptDestroyKey(key: Handle) -> i32;
        fn BCryptEncrypt(key: Handle, input: *const u8, cb_in: u32, info: *const c_void, iv: *mut u8, cb_iv: u32, out: *mut u8, cb_out: u32, result: *mut u32, flags: u32) -> i32;
        fn BCryptDecrypt(key: Handle, input: *const u8, cb_in: u32, info: *const c_void, iv: *mut u8, cb_iv: u32, out: *mut u8, cb_out: u32, result: *mut u32, flags: u32) -> i32;
        fn BCryptDeriveKeyPBKDF2(prf: Handle, pass: *const u8, cb_pass: u32, salt: *const u8, cb_salt: u32, iterations: u64, out: *mut u8, cb_out: u32, flags: u32) -> i32;
        fn BCryptGenRandom(alg: Handle, buf: *mut u8, cb: u32, flags: u32) -> i32;
    }

    const HMAC_FLAG: u32 = 0x8;
    const SYSTEM_RNG: u32 = 0x2;
    const TAG_MISMATCH: i32 = 0xC000_A002_u32 as i32;

    fn wide(s: &str) -> Vec<u16> {
        s.encode_utf16().chain(Some(0)).collect()
    }

    struct Provider(Handle);
    impl Provider {
        fn open(alg: &str, flags: u32) -> super::Result<Self> {
            let mut h: Handle = std::ptr::null_mut();
            let w = wide(alg);
            if unsafe { BCryptOpenAlgorithmProvider(&mut h, w.as_ptr(), std::ptr::null(), flags) } < 0 {
                return Err("crypto");
            }
            Ok(Provider(h))
        }
    }
    impl Drop for Provider {
        fn drop(&mut self) {
            unsafe { BCryptCloseAlgorithmProvider(self.0, 0) };
        }
    }

    pub fn random(buf: &mut [u8]) -> super::Result<()> {
        let st = unsafe { BCryptGenRandom(std::ptr::null_mut(), buf.as_mut_ptr(), buf.len() as u32, SYSTEM_RNG) };
        if st < 0 { Err("crypto") } else { Ok(()) }
    }

    pub fn pbkdf2(password: &[u8], salt: &[u8], iterations: u32, out: &mut [u8]) -> super::Result<()> {
        let prf = Provider::open("SHA256", HMAC_FLAG)?;
        // CNG rejects a null password pointer even with length 0.
        let dummy = [0u8; 1];
        let pass = if password.is_empty() { dummy.as_ptr() } else { password.as_ptr() };
        let st = unsafe {
            BCryptDeriveKeyPBKDF2(prf.0, pass, password.len() as u32, salt.as_ptr(), salt.len() as u32, u64::from(iterations), out.as_mut_ptr(), out.len() as u32, 0)
        };
        if st < 0 { Err("crypto") } else { Ok(()) }
    }

    /// AES-256-GCM key.
    pub struct Aes {
        key: Handle,
        _alg: Provider,
    }
    impl Drop for Aes {
        fn drop(&mut self) {
            unsafe { BCryptDestroyKey(self.key) };
        }
    }
    impl Aes {
        pub fn new(secret: &[u8; 32]) -> super::Result<Self> {
            let alg = Provider::open("AES", 0)?;
            let prop = wide("ChainingMode");
            let gcm = wide("ChainingModeGCM");
            let st = unsafe { BCryptSetProperty(alg.0, prop.as_ptr(), gcm.as_ptr().cast(), (gcm.len() * 2) as u32, 0) };
            if st < 0 {
                return Err("crypto");
            }
            let mut key: Handle = std::ptr::null_mut();
            let st = unsafe { BCryptGenerateSymmetricKey(alg.0, &mut key, std::ptr::null_mut(), 0, secret.as_ptr(), 32, 0) };
            if st < 0 {
                return Err("crypto");
            }
            Ok(Aes { key, _alg: alg })
        }
        fn info(nonce: &mut [u8; 12], aad: &mut [u8], tag: &mut [u8; 16]) -> AuthInfo {
            AuthInfo {
                cb_size: std::mem::size_of::<AuthInfo>() as u32,
                version: 1,
                nonce: nonce.as_mut_ptr(),
                cb_nonce: 12,
                auth: aad.as_mut_ptr(),
                cb_auth: aad.len() as u32,
                tag: tag.as_mut_ptr(),
                cb_tag: 16,
                mac: std::ptr::null_mut(),
                cb_mac: 0,
                cb_aad: 0,
                cb_data: 0,
                flags: 0,
            }
        }
        /// Returns ciphertext followed by the 16 byte tag.
        pub fn seal(&self, nonce: &[u8; 12], aad: &[u8], data: &[u8]) -> super::Result<Vec<u8>> {
            let (mut n, mut a, mut tag) = (*nonce, aad.to_vec(), [0u8; 16]);
            let info = Self::info(&mut n, &mut a, &mut tag);
            // Never pass a null output pointer: CNG would treat it as a size query.
            let mut out = vec![0u8; data.len().max(1)];
            let input = if data.is_empty() { out.as_ptr() } else { data.as_ptr() };
            let mut done = 0u32;
            let st = unsafe {
                BCryptEncrypt(self.key, input, data.len() as u32, (&info as *const AuthInfo).cast(), std::ptr::null_mut(), 0, out.as_mut_ptr(), data.len() as u32, &mut done, 0)
            };
            if st < 0 || done as usize != data.len() {
                return Err("crypto");
            }
            out.truncate(data.len());
            out.extend_from_slice(&tag);
            Ok(out)
        }
        pub fn open(&self, nonce: &[u8; 12], aad: &[u8], sealed: &[u8]) -> super::Result<Vec<u8>> {
            let n_data = sealed.len().checked_sub(16).ok_or("corrupt")?;
            let (mut n, mut a, mut tag) = (*nonce, aad.to_vec(), [0u8; 16]);
            tag.copy_from_slice(&sealed[n_data..]);
            let info = Self::info(&mut n, &mut a, &mut tag);
            let mut out = vec![0u8; n_data.max(1)];
            let input = if n_data == 0 { out.as_ptr() } else { sealed.as_ptr() };
            let mut done = 0u32;
            let st = unsafe {
                BCryptDecrypt(self.key, input, n_data as u32, (&info as *const AuthInfo).cast(), std::ptr::null_mut(), 0, out.as_mut_ptr(), n_data as u32, &mut done, 0)
            };
            if st == TAG_MISMATCH {
                return Err("password");
            }
            if st < 0 || done as usize != n_data {
                return Err("crypto");
            }
            out.truncate(n_data);
            Ok(out)
        }
    }
}

#[cfg(not(windows))]
pub(crate) mod cng {
    pub fn random(_: &mut [u8]) -> super::Result<()> {
        Err("crypto")
    }
    pub fn pbkdf2(_: &[u8], _: &[u8], _: u32, _: &mut [u8]) -> super::Result<()> {
        Err("crypto")
    }
    pub struct Aes;
    impl Aes {
        pub fn new(_: &[u8; 32]) -> super::Result<Self> {
            Err("crypto")
        }
        pub fn seal(&self, _: &[u8; 12], _: &[u8], _: &[u8]) -> super::Result<Vec<u8>> {
            Err("crypto")
        }
        pub fn open(&self, _: &[u8; 12], _: &[u8], _: &[u8]) -> super::Result<Vec<u8>> {
            Err("crypto")
        }
    }
}

pub(crate) fn key_from(password: &str, salt: &[u8; 16], iterations: u32) -> Result<cng::Aes> {
    let mut secret = [0u8; 32];
    cng::pbkdf2(password.as_bytes(), salt, iterations, &mut secret)?;
    let aes = cng::Aes::new(&secret);
    secret.fill(0);
    aes
}

pub fn password_problem(password: &str) -> Option<&'static str> {
    let n = password.chars().count();
    if n < MIN_PASSWORD {
        Some("password-short")
    } else if n > MAX_PASSWORD {
        Some("password-long")
    } else {
        None
    }
}

// ---- encrypted stream adapters -------------------------------------------------------------

fn frame_nonce(prefix: &[u8; 8], counter: u32) -> [u8; 12] {
    let mut n = [0u8; 12];
    n[..8].copy_from_slice(prefix);
    n[8..].copy_from_slice(&counter.to_be_bytes());
    n
}
fn frame_aad(header: &[u8], counter: u32, last: bool) -> Vec<u8> {
    let mut a = header.to_vec();
    a.extend_from_slice(&counter.to_be_bytes());
    a.push(u8::from(last));
    a
}

struct Sealer<W: Write> {
    out: W,
    aes: cng::Aes,
    prefix: [u8; 8],
    header: Vec<u8>,
    counter: u32,
    buf: Vec<u8>,
}
impl<W: Write> Sealer<W> {
    fn emit(&mut self, len: usize, last: bool) -> io::Result<()> {
        let nonce = frame_nonce(&self.prefix, self.counter);
        let aad = frame_aad(&self.header, self.counter, last);
        let sealed = self.aes.seal(&nonce, &aad, &self.buf[..len]).map_err(fail)?;
        self.out.write_all(&[u8::from(last)])?;
        self.out.write_all(&(len as u32).to_le_bytes())?;
        self.out.write_all(&sealed)?;
        self.buf.drain(..len);
        self.counter = self.counter.checked_add(1).ok_or_else(|| fail("too-large"))?;
        Ok(())
    }
    fn finish(mut self) -> io::Result<W> {
        let n = self.buf.len();
        self.emit(n, true)?;
        Ok(self.out)
    }
}
impl<W: Write> Write for Sealer<W> {
    fn write(&mut self, data: &[u8]) -> io::Result<usize> {
        self.buf.extend_from_slice(data);
        // Strictly greater: the last chunk is always emitted by `finish`.
        while self.buf.len() > CHUNK {
            self.emit(CHUNK, false)?;
        }
        Ok(data.len())
    }
    fn flush(&mut self) -> io::Result<()> {
        Ok(())
    }
}

struct Opener<R: Read> {
    input: R,
    aes: cng::Aes,
    prefix: [u8; 8],
    header: Vec<u8>,
    counter: u32,
    plain: Vec<u8>,
    pos: usize,
    done: bool,
}
impl<R: Read> Opener<R> {
    fn next_frame(&mut self) -> io::Result<()> {
        let mut head = [0u8; 5];
        self.input.read_exact(&mut head).map_err(|e| {
            if e.kind() == io::ErrorKind::UnexpectedEof { fail("truncated") } else { e }
        })?;
        let last = match head[0] {
            0 => false,
            1 => true,
            _ => return Err(fail("corrupt")),
        };
        let len = u32::from_le_bytes(head[1..].try_into().unwrap()) as usize;
        if len > CHUNK {
            return Err(fail("corrupt"));
        }
        let mut sealed = vec![0u8; len + TAG];
        self.input.read_exact(&mut sealed).map_err(|e| {
            if e.kind() == io::ErrorKind::UnexpectedEof { fail("truncated") } else { e }
        })?;
        let nonce = frame_nonce(&self.prefix, self.counter);
        let aad = frame_aad(&self.header, self.counter, last);
        let opened = self.aes.open(&nonce, &aad, &sealed).map_err(|c| {
            // A later frame failing authentication means tampering, not a wrong password.
            fail(if c == "password" && self.counter > 0 { "corrupt" } else { c })
        })?;
        self.counter = self.counter.checked_add(1).ok_or_else(|| fail("corrupt"))?;
        if last {
            let mut extra = [0u8; 1];
            if self.input.read(&mut extra)? != 0 {
                return Err(fail("corrupt"));
            }
            self.done = true;
        }
        self.plain = opened;
        self.pos = 0;
        Ok(())
    }
}
impl<R: Read> Read for Opener<R> {
    fn read(&mut self, out: &mut [u8]) -> io::Result<usize> {
        while self.pos == self.plain.len() {
            if self.done {
                return Ok(0);
            }
            self.next_frame()?;
        }
        let n = out.len().min(self.plain.len() - self.pos);
        out[..n].copy_from_slice(&self.plain[self.pos..self.pos + n]);
        self.pos += n;
        Ok(n)
    }
}

// ---- snapshot and collection ---------------------------------------------------------------

/// Opens an existing database without creating one.
fn open_existing(path: &Path) -> Result<Connection> {
    plain(path).map_err(|c| if c == "missing" { "empty" } else { c })?;
    let c = Connection::open_with_flags(
        path,
        OpenFlags::SQLITE_OPEN_READ_WRITE | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    )
    .map_err(db)?;
    c.busy_timeout(std::time::Duration::from_secs(10)).map_err(db)?;
    Ok(c)
}

/// `(ok, drafts, history)` of a database file.
fn inspect(path: &Path) -> Result<(bool, u64, u64)> {
    let c = Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(db)?;
    c.busy_timeout(std::time::Duration::from_secs(10)).map_err(db)?;
    let mut ok = true;
    {
        let mut st = c.prepare("PRAGMA integrity_check").map_err(db)?;
        let rows = st.query_map([], |r| r.get::<_, String>(0)).map_err(db)?;
        for r in rows {
            if r.map_err(db)? != "ok" {
                ok = false;
            }
        }
    }
    let count = |table: &str| -> u64 {
        c.query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get::<_, i64>(0))
            .map(|n| n.max(0) as u64)
            .unwrap_or(0)
    };
    Ok((ok, count("drafts"), count("history")))
}

/// Online backup of the live database into `dest` as a single DELETE-journal file.
fn snapshot(root: &Path, dest: &Path) -> Result<(u64, u64)> {
    let src = open_existing(&root.join(DATABASE))?;
    src.backup("main", dest, None).map_err(db)?;
    drop(src);
    {
        let c = Connection::open(dest).map_err(db)?;
        c.pragma_update(None, "journal_mode", "DELETE").map_err(db)?;
    }
    let (ok, drafts, history) = inspect(dest)?;
    if !ok {
        return Err("integrity");
    }
    Ok((drafts, history))
}

fn hash_file(path: &Path, max: u64) -> Result<(u64, String)> {
    let mut f = BufReader::new(File::open(path).map_err(code)?).take(max + 1);
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 64 << 10];
    let mut n = 0u64;
    loop {
        let k = f.read(&mut buf).map_err(code)?;
        if k == 0 {
            break;
        }
        h.update(&buf[..k]);
        n += k as u64;
    }
    if n > max {
        return Err("too-large");
    }
    Ok((n, hex(&h.finalize())))
}

/// Source file of every archived entry, with its manifest record.
struct Source {
    entry: Entry,
    path: PathBuf,
}

/// `Some(true)` for a plain file, `Some(false)` for a link or special file,
/// `None` when it is gone.
fn regular(path: &Path) -> Result<Option<bool>> {
    match plain(path) {
        Ok(m) => Ok(Some(m.is_file())),
        Err("missing") => Ok(None),
        Err("path") => Ok(Some(false)),
        Err(e) => Err(e),
    }
}

/// Current attachments and remote state files. Attachments that are damaged,
/// unreadable, oversized or unsafe are left out and listed in `skipped`, so one
/// bad picture never blocks the backup of everything else.
fn collect(root: &Path, skipped: &mut Vec<String>) -> Result<Vec<Source>> {
    let mut out = Vec::new();
    let dir = crate::storage::images(root);
    // Only a missing folder means "no attachments"; an unreadable one must not
    // end in a backup that silently lacks every picture.
    let list = match fs::read_dir(&dir) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        list => Some(list.map_err(code)?),
    };
    if let Some(list) = list {
        for item in list {
            let item = item.map_err(code)?;
            let Some(file) = item.file_name().to_str().map(str::to_owned) else { continue };
            let name = format!("attachments/{file}");
            let path = item.path();
            if kind_of(&name) != Some(Kind::Attachment) {
                continue;
            }
            let hashed = match regular(&path) {
                Ok(Some(true)) => hash_file(&path, MAX_ATTACHMENT),
                Ok(Some(false)) => Err("path"),
                Ok(None) => Err("missing"),
                Err(e) => Err(e),
            };
            match hashed {
                Ok((size, sha256)) if file.starts_with(&sha256) => {
                    out.push(Source { entry: Entry { name, size, sha256 }, path });
                }
                Ok(_) => skipped.push(format!("attachment-mismatch:{file}")),
                // Removed meanwhile: `status::missing` reports it if it is used.
                Err("missing") => (),
                Err("too-large") => skipped.push(format!("attachment-too-large:{file}")),
                Err("path") => skipped.push(format!("attachment-unsafe:{file}")),
                Err(_) => skipped.push(format!("attachment-unreadable:{file}")),
            }
        }
    }
    let mut states = Vec::new();
    for item in fs::read_dir(root).map_err(code)? {
        let item = item.map_err(code)?;
        let Some(name) = item.file_name().to_str().map(str::to_owned) else { continue };
        if kind_of(&name) == Some(Kind::Remote) {
            states.push((name, item.path()));
        }
    }
    states.push((POLICY.into(), root.join(POLICY)));
    for (name, path) in states {
        match regular(&path)? {
            Some(true) => {
                let (size, sha256) = hash_file(&path, MAX_REMOTE)?;
                out.push(Source { entry: Entry { name, size, sha256 }, path });
            }
            Some(false) => skipped.push(format!("state-unsafe:{name}")),
            None => (),
        }
    }
    out.sort_by(|a, b| a.entry.name.cmp(&b.entry.name));
    Ok(out)
}

fn copy_entry(from: &Path, entry: &Entry, out: &mut dyn Write) -> Result<()> {
    let mut f = BufReader::new(File::open(from).map_err(code)?).take(entry.size + 1);
    let mut h = Sha256::new();
    let mut buf = vec![0u8; 64 << 10];
    let mut n = 0u64;
    loop {
        let k = f.read(&mut buf).map_err(code)?;
        if k == 0 {
            break;
        }
        n += k as u64;
        if n > entry.size {
            return Err("changed");
        }
        h.update(&buf[..k]);
        out.write_all(&buf[..k]).map_err(code)?;
    }
    if n != entry.size || hex(&h.finalize()) != entry.sha256 {
        return Err("changed");
    }
    Ok(())
}

fn tally(check: &mut Check, name: &str) {
    match kind_of(name) {
        Some(Kind::Attachment) => check.attachments += 1,
        Some(Kind::Remote) if name == ORGANIZER || name == POLICY => check.settings += 1,
        Some(Kind::Remote) => check.remotes += 1,
        _ => (),
    }
}

/// File size or 0.
fn size_of(path: &Path) -> u64 {
    plain(path).map(|m| m.len()).unwrap_or(0)
}

/// `(count, bytes)` of the files `kind_of` would archive, without hashing.
fn files(root: &Path) -> (u64, u64, u64, u64) {
    let (mut attachments, mut attachment_bytes, mut remotes, mut remote_bytes) = (0, 0, 0, 0);
    if let Ok(list) = fs::read_dir(crate::storage::images(root)) {
        for item in list.flatten() {
            let name = format!("attachments/{}", item.file_name().to_string_lossy());
            if kind_of(&name) == Some(Kind::Attachment) {
                attachments += 1;
                attachment_bytes += size_of(&item.path());
            }
        }
    }
    if let Ok(list) = fs::read_dir(root) {
        for item in list.flatten() {
            if kind_of(&item.file_name().to_string_lossy()) == Some(Kind::Remote) {
                remotes += 1;
                remote_bytes += size_of(&item.path());
            }
        }
    }
    remote_bytes += size_of(&root.join(POLICY));
    (attachments, attachment_bytes, remotes, remote_bytes)
}

/// Uncompressed size of the next backup.
fn estimate(root: &Path) -> u64 {
    let (_, a, _, r) = files(root);
    size_of(&root.join(DATABASE)) + size_of(&root.join(format!("{DATABASE}-wal"))) + a + r
}

// ---- create --------------------------------------------------------------------------------

fn write_archive(file: &mut File, password: Option<&str>, manifest: &Manifest, sources: &[Source]) -> Result<()> {
    write_archive_as(MAGIC, file, password, manifest, sources)
}

/// [`write_archive`] with another container magic (migration packages).
fn write_archive_as(
    magic: &[u8; 8],
    file: &mut File,
    password: Option<&str>,
    manifest: &Manifest,
    sources: &[Source],
) -> Result<()> {
    let json = serde_json::to_vec(manifest).map_err(|_| "disk")?;
    if json.len() as u64 > u64::from(MAX_MANIFEST) {
        return Err("too-large");
    }
    let mut w = BufWriter::new(file);
    let mut header = magic.to_vec();
    let body = |out: &mut dyn Write| -> Result<()> {
        out.write_all(&(json.len() as u32).to_le_bytes()).map_err(code)?;
        out.write_all(&json).map_err(code)?;
        for s in sources {
            copy_entry(&s.path, &s.entry, out)?;
        }
        Ok(())
    };
    match password {
        None => {
            header.push(0);
            w.write_all(&header).map_err(code)?;
            body(&mut w)?;
        }
        Some(pw) => {
            if let Some(p) = password_problem(pw) {
                return Err(p);
            }
            let (mut salt, mut prefix) = ([0u8; 16], [0u8; 8]);
            cng::random(&mut salt)?;
            cng::random(&mut prefix)?;
            header.push(1);
            header.extend_from_slice(&salt);
            header.extend_from_slice(&ITERATIONS.to_le_bytes());
            header.extend_from_slice(&prefix);
            w.write_all(&header).map_err(code)?;
            let aes = key_from(pw, &salt, ITERATIONS)?;
            let mut s = Sealer { out: &mut w, aes, prefix, header: header.clone(), counter: 0, buf: Vec::with_capacity(CHUNK + 4096) };
            body(&mut s)?;
            s.finish().map_err(code)?;
        }
    }
    let file = w.into_inner().map_err(|_| "disk")?;
    file.sync_all().map_err(code)
}

/// Creates a verified archive in `dest` (default: the backup folder).
pub fn create(root: &Path, password: Option<&str>, dest: Option<&Path>, scheduled: bool) -> Result<Info> {
    let _guard = BUSY.lock().map_err(|_| "busy")?;
    create_locked(root, password, dest, scheduled)
}

fn create_locked(root: &Path, password: Option<&str>, dest: Option<&Path>, scheduled: bool) -> Result<Info> {
    // Alpha 43: never write a backup of (or onto) a removed or swapped disk.
    crate::storage::guard(root).map_err(|_| "volume")?;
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
    // Snapshot plus archive both live in the target folder until renamed.
    let need = estimate(root).saturating_mul(2).saturating_add(MARGIN);
    if crate::store::health::disk_space(&target).is_some_and(|(free, _)| free < need) {
        return Err("space");
    }
    let work = tempfile::Builder::new().prefix(".backup-").tempdir_in(&target).map_err(code)?;
    let db_copy = work.path().join(DATABASE);
    let (drafts, history) = snapshot(root, &db_copy)?;
    let (size, sha256) = hash_file(&db_copy, MAX_DATABASE)?;
    let mut skipped = Vec::new();
    let mut sources = vec![Source { entry: Entry { name: DATABASE.into(), size, sha256 }, path: db_copy }];
    sources.extend(collect(root, &mut skipped)?);
    if sources.len() > MAX_ENTRIES {
        return Err("too-large");
    }
    let problems = status::assess(&sources[0].path, &sources, skipped)?;
    let manifest = Manifest {
        format: FORMAT,
        created: now(),
        app: format!("writer-rust {}", env!("CARGO_PKG_VERSION")),
        drafts,
        history,
        entries: sources.iter().map(|s| s.entry.clone()).collect(),
        portable: None,
        incomplete: Some(problems.clone()),
    };
    let mut tmp = tempfile::NamedTempFile::new_in(work.path()).map_err(code)?;
    write_archive(tmp.as_file_mut(), password, &manifest, &sources)?;
    // Read the whole archive back before it is offered as a backup.
    let check = verify(tmp.path(), password)?;
    if !check.ok {
        return Err("integrity");
    }
    let suffix = Uuid::new_v4().simple().to_string();
    let name = format!(
        "writer-backup-{}{}-{}-{}.{EXTENSION}",
        stamp(manifest.created),
        if scheduled { "-auto" } else { "" },
        Completeness::tag(&problems),
        &suffix[..6]
    );
    let path = target.join(&name);
    tmp.persist_noclobber(&path).map_err(|e| code(e.error))?;
    Ok(Info { problems, ..info_of(&path)? })
}

/// Copies an archive from the backup folder to another folder, never overwriting.
pub fn export(root: &Path, name: &str, dest: &Path) -> Result<String> {
    let from = archive_in_folder(root, name)?;
    if !plain(dest)?.is_dir() {
        return Err("path");
    }
    let to = dest.join(name);
    let mut tmp = tempfile::NamedTempFile::new_in(dest).map_err(code)?;
    io::copy(&mut File::open(&from).map_err(code)?, tmp.as_file_mut()).map_err(code)?;
    tmp.as_file().sync_all().map_err(code)?;
    tmp.persist_noclobber(&to).map_err(|e| code(e.error))?;
    Ok(to.to_string_lossy().into_owned())
}

// ---- reading -------------------------------------------------------------------------------

/// A bare archive file name: `[A-Za-z0-9._-]`, not hidden, `.olwbak`.
fn valid_name(name: &str) -> Result<()> {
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

fn archive_in_folder(root: &Path, name: &str) -> Result<PathBuf> {
    valid_name(name)?;
    let path = folder(root)?.join(name);
    if !plain(&path)?.is_file() {
        return Err("path");
    }
    Ok(path)
}

/// A bare file name means the backup folder; otherwise a checked absolute path.
pub fn resolve(root: &Path, raw: &str) -> Result<PathBuf> {
    if !raw.contains(['/', '\\', ':']) {
        return archive_in_folder(root, raw.trim());
    }
    let p = user_path(raw)?;
    if !p.extension().is_some_and(|e| e.eq_ignore_ascii_case(EXTENSION)) || !plain(&p)?.is_file() {
        return Err("path");
    }
    Ok(p)
}

/// `Some(encrypted)` when the file starts with a valid header.
fn header_of(path: &Path) -> Result<bool> {
    header_as(MAGIC, path)
}
fn header_as(magic: &[u8; 8], path: &Path) -> Result<bool> {
    let mut head = [0u8; 9];
    File::open(path).map_err(code)?.read_exact(&mut head).map_err(|_| "format")?;
    if &head[..8] != magic {
        return Err("format");
    }
    match head[8] {
        0 => Ok(false),
        1 => Ok(true),
        _ => Err("format"),
    }
}

fn info_of(path: &Path) -> Result<Info> {
    let m = plain(path)?;
    let name = path.file_name().and_then(|n| n.to_str()).ok_or("path")?.to_owned();
    Ok(Info {
        scheduled: name.contains("-auto-"),
        completeness: Completeness::of_name(&name),
        problems: Vec::new(),
        encrypted: header_of(path)?,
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

/// Opens an archive for reading its body; returns `(encrypted, body)`.
fn open_body(path: &Path, password: Option<&str>) -> Result<(bool, Box<dyn Read>)> {
    open_body_as(MAGIC, path, password)
}
fn open_body_as(magic: &[u8; 8], path: &Path, password: Option<&str>) -> Result<(bool, Box<dyn Read>)> {
    let mut f = BufReader::new(File::open(path).map_err(code)?);
    let mut head = [0u8; 9];
    f.read_exact(&mut head).map_err(|_| "format")?;
    if &head[..8] != magic {
        return Err("format");
    }
    match head[8] {
        0 => Ok((false, Box::new(f))),
        1 => {
            let pw = password.filter(|p| !p.is_empty()).ok_or("password-required")?;
            let mut rest = [0u8; 28];
            f.read_exact(&mut rest).map_err(|_| "truncated")?;
            let mut salt = [0u8; 16];
            salt.copy_from_slice(&rest[..16]);
            let iterations = u32::from_le_bytes(rest[16..20].try_into().unwrap());
            if !(MIN_ITERATIONS..=MAX_ITERATIONS).contains(&iterations) {
                return Err("format");
            }
            let mut prefix = [0u8; 8];
            prefix.copy_from_slice(&rest[20..]);
            let mut header = head.to_vec();
            header.extend_from_slice(&rest);
            let aes = key_from(pw, &salt, iterations)?;
            Ok((true, Box::new(Opener { input: f, aes, prefix, header, counter: 0, plain: Vec::new(), pos: 0, done: false })))
        }
        _ => Err("format"),
    }
}

fn read_manifest(body: &mut dyn Read) -> Result<Manifest> {
    read_manifest_as(body, kind_of)
}

/// Reads and validates a manifest; `kinds` decides which entry names exist
/// (ordinary backups: [`kind_of`], so account files are always refused).
fn read_manifest_as(body: &mut dyn Read, kinds: fn(&str) -> Option<Kind>) -> Result<Manifest> {
    let mut len = [0u8; 4];
    body.read_exact(&mut len).map_err(|e| code(e))?;
    let len = u32::from_le_bytes(len);
    if len == 0 || len > MAX_MANIFEST {
        return Err("format");
    }
    let mut json = vec![0u8; len as usize];
    body.read_exact(&mut json).map_err(|e| code(e))?;
    let m: Manifest = serde_json::from_slice(&json).map_err(|_| "format")?;
    if m.format != FORMAT {
        return Err("version");
    }
    if m.entries.len() > MAX_ENTRIES {
        return Err("format");
    }
    let mut seen = HashSet::new();
    let mut databases = 0;
    for e in &m.entries {
        let kind = kinds(&e.name).ok_or("format")?;
        if !seen.insert(e.name.as_str()) || !is_hash(&e.sha256) || e.size > limit(kind) {
            return Err("format");
        }
        if kind == Kind::Attachment && !e.name["attachments/".len()..].starts_with(&e.sha256) {
            return Err("format");
        }
        databases += usize::from(kind == Kind::Database);
    }
    if databases != 1 {
        return Err("format");
    }
    Ok(m)
}

/// Extracts every entry into the empty folder `dest`, verifying sizes and hashes.
fn extract(path: &Path, password: Option<&str>, dest: &Path) -> Result<Check> {
    extract_as(MAGIC, kind_of, path, password, dest).map(|(check, _)| check)
}

/// [`extract`] for any container magic and entry rule; also returns the
/// manifest. Entry names are validated by `kinds` before any file is made.
fn extract_as(
    magic: &[u8; 8],
    kinds: fn(&str) -> Option<Kind>,
    path: &Path,
    password: Option<&str>,
    dest: &Path,
) -> Result<(Check, Manifest)> {
    let (encrypted, mut body) = open_body_as(magic, path, password)?;
    let m = read_manifest_as(&mut body, kinds)?;
    fs::create_dir(dest.join("attachments")).map_err(code)?;
    // Only fixed one-level folders can occur (`maintenance/`, `portable/`).
    let mut made = HashSet::new();
    for e in &m.entries {
        if let Some((dir, _)) = e.name.split_once('/') {
            if dir != "attachments" && made.insert(dir.to_owned()) {
                fs::create_dir(dest.join(dir)).map_err(code)?;
            }
        }
    }
    let mut check = Check { encrypted, created: m.created, ..Check::default() };
    let mut buf = vec![0u8; 64 << 10];
    for e in &m.entries {
        let mut out = BufWriter::new(
            fs::OpenOptions::new().write(true).create_new(true).open(dest.join(&e.name)).map_err(code)?,
        );
        let mut h = Sha256::new();
        let mut left = e.size;
        while left > 0 {
            let want = buf.len().min(left as usize);
            body.read_exact(&mut buf[..want]).map_err(|e| code(e))?;
            h.update(&buf[..want]);
            out.write_all(&buf[..want]).map_err(code)?;
            left -= want as u64;
        }
        out.into_inner().map_err(|_| "disk")?.sync_all().map_err(code)?;
        if hex(&h.finalize()) != e.sha256 {
            return Err("corrupt");
        }
        check.bytes += e.size;
        tally(&mut check, &e.name);
    }
    let mut extra = [0u8; 1];
    if body.read(&mut extra).map_err(|e| code(e))? != 0 {
        return Err("corrupt");
    }
    let (ok, drafts, history) = inspect(&dest.join(DATABASE))?;
    check.drafts = drafts;
    check.history = history;
    check.ok = ok;
    if !ok {
        check.problems.push("integrity".into());
    }
    if drafts != m.drafts || history != m.history {
        check.problems.push("count-mismatch".into());
    }
    if let Ok(c) = Connection::open_with_flags(dest.join(DATABASE), OpenFlags::SQLITE_OPEN_READ_ONLY) {
        check.problems.extend(crate::store::health::problems(&c));
        status::report(&c, &m, &mut check);
    }
    Ok((check, m))
}

/// Reads only the header and manifest of an archive (fast; for encrypted
/// archives it also proves the password).
pub fn preview(path: &Path, password: Option<&str>) -> Result<Preview> {
    let size = plain(path)?.len();
    let (encrypted, mut body) = open_body(path, password)?;
    let m = read_manifest(&mut body)?;
    let mut check = Check::default();
    for e in &m.entries {
        check.bytes += e.size;
        tally(&mut check, &e.name);
    }
    Ok(Preview {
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
    })
}

/// Reads and checks the whole archive without keeping anything.
pub fn verify(path: &Path, password: Option<&str>) -> Result<Check> {
    let parent = path.parent().ok_or("path")?;
    // The plaintext is never larger than the archive file.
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
    extract(path, password, work.path())
}

/// Restores into a new folder under `<data>/Restored`; never touches current data.
pub fn restore(root: &Path, path: &Path, password: Option<&str>) -> Result<Restored> {
    let _guard = BUSY.lock().map_err(|_| "busy")?;
    let parent = restored_folder(root)?;
    ensure_dir(&parent)?;
    let need = plain(path)?.len().saturating_add(MARGIN);
    if crate::store::health::disk_space(&parent).is_some_and(|(free, _)| free < need) {
        return Err("space");
    }
    let work = tempfile::Builder::new().prefix(".restoring-").tempdir_in(&parent).map_err(code)?;
    let drafts = work.path().join("Drafts");
    fs::create_dir(&drafts).map_err(code)?;
    let check = extract(path, password, &drafts)?;
    if !check.ok {
        return Err("integrity");
    }
    let suffix = Uuid::new_v4().simple().to_string();
    let target = parent.join(format!("restore-{}-{}", stamp(now()), &suffix[..6]));
    if target.exists() {
        return Err("exists");
    }
    let kept = work.keep();
    if let Err(e) = fs::rename(&kept, &target) {
        let _ = fs::remove_dir_all(&kept); // our own fresh temporary folder
        return Err(code(e));
    }
    Ok(Restored { folder: target.join("Drafts").to_string_lossy().into_owned(), check })
}

/// Read-only integrity check of the live library.
pub fn integrity(root: &Path) -> Result<Check> {
    let (ok, drafts, history) = inspect(&root.join(DATABASE))?;
    let mut problems = Vec::new();
    if !ok {
        problems.push("integrity".into());
    }
    if ok {
        if let Ok(c) = crate::store::health::read_only(root) {
            problems.extend(crate::store::health::problems(&c));
        }
    }
    let sources = collect(root, &mut problems)?;
    if ok {
        if let Ok(c) = crate::store::health::read_only(root) {
            let have = sources.iter().map(|s| s.entry.name.as_str()).collect();
            let gone = status::missing(&c, &have, &problems);
            problems.extend(gone);
            let mut seen = HashSet::new();
            problems.retain(|p| seen.insert(p.clone()));
        }
    }
    let mut check = Check { ok: ok && problems.is_empty(), drafts, history, problems, ..Check::default() };
    for s in &sources {
        check.bytes += s.entry.size;
        tally(&mut check, &s.entry.name);
    }
    Ok(check)
}

// ---- listing and schedule ------------------------------------------------------------------

pub fn list(root: &Path) -> Result<Vec<Info>> {
    list_in(&folder(root)?)
}

fn list_in(dir: &Path) -> Result<Vec<Info>> {
    let Ok(items) = fs::read_dir(dir) else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    for item in items.flatten() {
        let path = item.path();
        let ok_name = item
            .file_name()
            .to_str()
            .is_some_and(|n| !n.starts_with('.') && n.ends_with(&format!(".{EXTENSION}")));
        if ok_name && plain(&path).is_ok_and(|m| m.is_file()) {
            if let Ok(info) = info_of(&path) {
                out.push(info);
            }
        }
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| b.name.cmp(&a.name)));
    Ok(out)
}

fn schedule_path(root: &Path) -> Result<PathBuf> {
    Ok(folder(root)?.join("schedule.json"))
}

pub fn schedule(root: &Path) -> Schedule {
    schedule_path(root)
        .ok()
        .and_then(|p| fs::read(p).ok())
        .and_then(|b| serde_json::from_slice::<Schedule>(&b).ok())
        .filter(|s| (MIN_HOURS..=MAX_HOURS).contains(&s.hours))
        .unwrap_or_default()
}

fn store_schedule(root: &Path, s: &Schedule) -> Result<()> {
    let dir = folder(root)?;
    ensure_dir(&dir)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(code)?;
    tmp.write_all(&serde_json::to_vec_pretty(s).map_err(|_| "disk")?).map_err(code)?;
    tmp.as_file().sync_all().map_err(code)?;
    tmp.persist(schedule_path(root)?).map_err(|e| code(e.error))?;
    Ok(())
}

pub fn set_schedule(root: &Path, enabled: bool, hours: u32) -> Result<Schedule> {
    if !(MIN_HOURS..=MAX_HOURS).contains(&hours) {
        return Err("schedule");
    }
    let s = Schedule { enabled, hours, ..schedule(root) };
    store_schedule(root, &s)?;
    Ok(s)
}

/// Sets opt-in rotation; `0` turns it off, otherwise `MIN_KEEP..=MAX_KEEP`.
/// Nothing is moved until the next scheduled run or [`rotate`].
pub fn set_rotation(root: &Path, keep: u32) -> Result<Schedule> {
    if keep != 0 && !(MIN_KEEP..=MAX_KEEP).contains(&keep) {
        return Err("keep");
    }
    let s = Schedule { keep, ..schedule(root) };
    store_schedule(root, &s)?;
    Ok(s)
}

fn retired_folder(root: &Path) -> Result<PathBuf> {
    Ok(folder(root)?.join(RETIRED))
}

/// Moves scheduled (`-auto-`) archives beyond the newest `keep` into
/// `Retired/`. Partial archives are counted separately and never displace
/// complete ones; nothing moves before enough newer archives pass [`verify`],
/// see [`status::surplus`]. Manual backups, files that cannot be verified and
/// anything when rotation is off stay untouched; nothing is deleted or
/// overwritten. Returns the names moved.
pub fn rotate(root: &Path) -> Result<Vec<String>> {
    let _guard = BUSY.lock().map_err(|_| "busy")?;
    rotate_locked(root, None)
}

/// `fresh`: name of the archive just created and verified under this lock.
fn rotate_locked(root: &Path, fresh: Option<&str>) -> Result<Vec<String>> {
    let keep = schedule(root).keep;
    if keep == 0 {
        return Ok(Vec::new());
    }
    // `list` is newest first and only holds archives with a valid header.
    let auto: Vec<Info> = list(root)?.into_iter().filter(|i| i.scheduled).collect();
    let surplus = status::surplus(auto, keep as usize, fresh, &mut status::sound);
    if surplus.is_empty() {
        return Ok(Vec::new());
    }
    let dir = retired_folder(root)?;
    ensure_dir(&dir)?;
    let mut moved = Vec::new();
    for info in &surplus {
        let to = dir.join(&info.name);
        if to.exists() {
            continue;
        }
        // Same volume: a rename keeps the verified bytes as they are.
        if fs::rename(&info.path, &to).is_ok() {
            moved.push(info.name.clone());
        }
    }
    Ok(moved)
}

fn retired_in_folder(root: &Path, name: &str) -> Result<PathBuf> {
    valid_name(name)?;
    let dir = retired_folder(root)?;
    if !plain(&dir)?.is_dir() { return Err("path"); }
    let path = dir.join(name);
    if !plain(&path)?.is_file() {
        return Err("path");
    }
    Ok(path)
}

/// Moves a retired archive back into the backup folder (never overwrites).
pub fn unretire(root: &Path, name: &str) -> Result<Info> {
    let _guard = BUSY.lock().map_err(|_| "busy")?;
    let from = retired_in_folder(root, name)?;
    let to = folder(root)?.join(name);
    if to.exists() {
        return Err("exists");
    }
    fs::rename(&from, &to).map_err(code)?;
    info_of(&to)
}

/// Permanently deletes the named retired scheduled archives. Only on explicit
/// user request (`confirm` must be true); only `-auto-` archives inside
/// `Retired/` qualify. Returns the names removed.
pub fn purge_retired(root: &Path, names: &[String], confirm: bool) -> Result<Vec<String>> {
    if !confirm {
        return Err("confirm");
    }
    let _guard = BUSY.lock().map_err(|_| "busy")?;
    let mut paths = Vec::new();
    let mut unique = std::collections::HashSet::new();
    for name in names {
        if !unique.insert(name.to_ascii_lowercase()) { return Err("path"); }
        let path = retired_in_folder(root, name)?;
        if !name.contains("-auto-") {
            return Err("path");
        }
        header_of(&path)?;
        paths.push((name.clone(), path));
    }
    let mut removed = Vec::new();
    for (name, path) in paths {
        fs::remove_file(&path).map_err(code)?;
        removed.push(name);
    }
    Ok(removed)
}

/// Earlier restores, newest first, with draft counts (no integrity check).
pub fn restored_list(root: &Path) -> Result<Vec<RestoredInfo>> {
    let Ok(items) = fs::read_dir(restored_folder(root)?) else { return Ok(Vec::new()) };
    let mut out = Vec::new();
    for item in items.flatten() {
        let name = item.file_name().to_string_lossy().into_owned();
        let drafts = item.path().join("Drafts");
        if !name.starts_with("restore-") || !plain(&item.path()).is_ok_and(|m| m.is_dir()) {
            continue;
        }
        let modified = plain(&item.path())
            .ok()
            .and_then(|m| m.modified().ok())
            .and_then(|t| t.duration_since(UNIX_EPOCH).ok())
            .map_or(0, |d| d.as_millis() as u64);
        let (d, h) = crate::store::health::stats(&drafts).map_or((0, 0), |s| (s.drafts, s.history));
        out.push(RestoredInfo {
            name,
            folder: drafts.to_string_lossy().into_owned(),
            modified,
            drafts: d,
            history: h,
        });
    }
    out.sort_by(|a, b| b.modified.cmp(&a.modified).then_with(|| b.name.cmp(&a.name)));
    Ok(out)
}

/// Disk usage of the library, its backups and the backup volume.
pub fn capacity(root: &Path) -> Result<Capacity> {
    let store = crate::store::health::stats(root).unwrap_or_default();
    let (attachments, attachment_bytes, remotes, remote_bytes) = files(root);
    let backups = list(root)?;
    let retired = list_in(&retired_folder(root)?)?;
    let dir = folder(root)?;
    let space = crate::store::health::disk_space(&dir);
    let estimate = store.database + store.wal + attachment_bytes + remote_bytes;
    Ok(Capacity {
        attachments,
        attachment_bytes,
        remotes,
        estimate,
        backups: backups.len() as u64,
        backup_bytes: backups.iter().map(|b| b.size).sum(),
        retired: retired.len() as u64,
        retired_bytes: retired.iter().map(|b| b.size).sum(),
        restored: restored_list(root)?.len() as u64,
        free: space.map(|s| s.0),
        total: space.map(|s| s.1),
        fits: space.map_or(true, |(free, _)| free >= estimate.saturating_mul(2).saturating_add(MARGIN)),
        store,
    })
}

pub fn due(s: &Schedule, at: u64) -> bool {
    s.enabled && at.saturating_sub(s.last) >= u64::from(s.hours) * 3_600_000
}

/// Creates an unencrypted `-auto` backup when the schedule is enabled and due.
/// Older backups are never removed.
pub fn run_scheduled(root: &Path, at: u64) -> Result<Option<Info>> {
    let _guard = BUSY.lock().map_err(|_| "busy")?;
    let mut s = schedule(root);
    if !due(&s, at) {
        return Ok(None);
    }
    // A failure changes nothing: the run stays due and nothing is rotated.
    let info = create_locked(root, None, None, true)
        .inspect_err(|e| status::record(root, Some(Failure { at, code: (*e).into() })))?;
    status::record(root, None);
    s.last = at;
    store_schedule(root, &s)?;
    // Best effort: the new, verified backup is already in place.
    let _ = rotate_locked(root, Some(&info.name));
    Ok(Some(info))
}

pub fn overview(root: &Path) -> Result<Overview> {
    let s = schedule(root);
    Ok(Overview {
        folder: folder(root)?.to_string_lossy().into_owned(),
        backups: list(root)?,
        due: due(&s, now()),
        schedule: s,
        retired: list_in(&retired_folder(root)?)?,
        failed: status::failure(root),
    })
}

// ---- Tauri commands ------------------------------------------------------------------------

async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| "disk")?
}

#[tauri::command]
pub async fn backup_list(dir: tauri::State<'_, crate::Directory>) -> Result<Overview> {
    let root = dir.0.clone();
    blocking(move || overview(&root)).await
}

#[tauri::command]
pub async fn backup_create(
    dir: tauri::State<'_, crate::Directory>,
    password: Option<String>,
    dest: Option<String>,
) -> Result<Info> {
    let root = dir.0.clone();
    blocking(move || {
        let dest = dest.filter(|d| !d.trim().is_empty()).map(|d| user_path(&d)).transpose()?;
        let pw = password.filter(|p| !p.is_empty());
        create(&root, pw.as_deref(), dest.as_deref(), false)
    })
    .await
}

#[tauri::command]
pub async fn backup_export(dir: tauri::State<'_, crate::Directory>, name: String, dest: String) -> Result<String> {
    let root = dir.0.clone();
    blocking(move || export(&root, &name, &user_path(&dest)?)).await
}

#[tauri::command]
pub async fn backup_verify(
    dir: tauri::State<'_, crate::Directory>,
    path: String,
    password: Option<String>,
) -> Result<Check> {
    let root = dir.0.clone();
    blocking(move || verify(&resolve(&root, &path)?, password.as_deref())).await
}

#[tauri::command]
pub async fn backup_restore(
    dir: tauri::State<'_, crate::Directory>,
    path: String,
    password: Option<String>,
) -> Result<Restored> {
    let root = dir.0.clone();
    blocking(move || restore(&root, &resolve(&root, &path)?, password.as_deref())).await
}

#[tauri::command]
pub async fn backup_integrity(dir: tauri::State<'_, crate::Directory>) -> Result<Check> {
    let root = dir.0.clone();
    blocking(move || integrity(&root)).await
}

/// `keep` is optional: omitted keeps the current rotation setting.
#[tauri::command]
pub async fn backup_schedule_set(
    dir: tauri::State<'_, crate::Directory>,
    enabled: bool,
    hours: u32,
    keep: Option<u32>,
) -> Result<Schedule> {
    let root = dir.0.clone();
    blocking(move || {
        if let Some(k) = keep {
            if k != 0 && !(MIN_KEEP..=MAX_KEEP).contains(&k) {
                return Err("keep");
            }
        }
        let s = set_schedule(&root, enabled, hours)?;
        match keep {
            Some(k) if k != s.keep => set_rotation(&root, k),
            _ => Ok(s),
        }
    })
    .await
}

/// `invoke('backup_inspect', {path, password})` → `Preview` (manifest only).
#[tauri::command]
pub async fn backup_inspect(
    dir: tauri::State<'_, crate::Directory>,
    path: String,
    password: Option<String>,
) -> Result<Preview> {
    let root = dir.0.clone();
    blocking(move || preview(&resolve(&root, &path)?, password.as_deref())).await
}

/// `invoke('backup_capacity')` → `Capacity`.
#[tauri::command]
pub async fn backup_capacity(dir: tauri::State<'_, crate::Directory>) -> Result<Capacity> {
    let root = dir.0.clone();
    blocking(move || capacity(&root)).await
}

/// `invoke('backup_restored')` → `[RestoredInfo]`.
#[tauri::command]
pub async fn backup_restored(dir: tauri::State<'_, crate::Directory>) -> Result<Vec<RestoredInfo>> {
    let root = dir.0.clone();
    blocking(move || restored_list(&root)).await
}

/// `invoke('backup_rotate')` → names moved to `Retired/` (rotation must be on).
#[tauri::command]
pub async fn backup_rotate(dir: tauri::State<'_, crate::Directory>) -> Result<Vec<String>> {
    let root = dir.0.clone();
    blocking(move || rotate(&root)).await
}

/// `invoke('backup_unretire', {name})` → `Info` of the archive moved back.
#[tauri::command]
pub async fn backup_unretire(dir: tauri::State<'_, crate::Directory>, name: String) -> Result<Info> {
    let root = dir.0.clone();
    blocking(move || unretire(&root, &name)).await
}

/// `invoke('backup_purge_retired', {names, confirm:true})` → names deleted.
#[tauri::command]
pub async fn backup_purge_retired(
    dir: tauri::State<'_, crate::Directory>,
    names: Vec<String>,
    confirm: bool,
) -> Result<Vec<String>> {
    let root = dir.0.clone();
    blocking(move || purge_retired(&root, &names, confirm)).await
}

#[tauri::command]
pub async fn backup_run_scheduled(dir: tauri::State<'_, crate::Directory>) -> Result<Option<Info>> {
    let root = dir.0.clone();
    blocking(move || run_scheduled(&root, now())).await
}

/// Complete / partial verdicts and the rotation rule built on them.
#[path = "backup/status.rs"]
pub mod status;
use status::{Completeness, Failure};

/// Opt-in migration packages (drafts, images, portable settings, sanitised
/// account profiles) for moving to another computer.
#[path = "backup/migrate.rs"]
pub mod migrate;

/// Alpha 43 #7: damaged database recovery wizard (independent of the store).
#[path = "backup/recover.rs"]
pub mod recover;

#[cfg(test)]
#[path = "backup_tests.rs"]
mod backup_tests;

#[cfg(test)]
#[path = "backup_rotation_tests.rs"]
mod backup_rotation_tests;

#[cfg(test)]
#[path = "backup/status_tests.rs"]
mod status_tests;
