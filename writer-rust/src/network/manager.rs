//! Transfer manager: browse and create folders on an account's FTP / explicit FTPS /
//! SFTP server, with optional SFTP private-key authentication (`key.rs`).
//!
//! Connection profiles are the file-route accounts of `accounts.rs` (no second copy of
//! hosts or secrets): a remembered DPAPI secret is filled by `accounts::resolve` under
//! its exact binding, a typed one lives only for the call. SFTP key files are
//! remembered by path only; passphrases are never stored.
//!
//! The rules of `transfer.rs` hold here too:
//! * No downgrade. FTPS stops when AUTH TLS, the certificate (TLS 1.2+) or the session
//!   fails; SFTP is refused without a valid pinned SHA-256 host key *before* connecting
//!   and stops when the server key differs. Credentials are sent only after those checks.
//! * Data connections go to the control connection's peer only (no FTP bounce).
//! * Reads are side-effect free. The only write is [`create`], one `MKD` / `mkdir` of a
//!   single new folder name, inside the account folder, after explicit confirmation; an
//!   existing entry with that name (case-insensitively) is never touched.
//! * Secrets are `olw_upload::Secret` (wiped on drop), never logged or returned.
//!
//! Error codes: `settings`, `account`, `secret` (no password and no key), `passphrase`
//! (encrypted key without passphrase), `key`/`ppk`/`public` (see `key.rs`), `hostkey`,
//! `fingerprint`, `tls`, `auth`, `ftp`, `sftp`, `path` (missing / unreadable folder),
//! `name` (invalid folder name), `exists`, `outside` (not below the account folder),
//! `confirm`, `busy`, `disk`.
//!
//! Saved key publishing uses the same pinned SFTP connection as the file browser.
use super::{key, Settings};
use olw_upload::{check_host_key, fingerprint, Failure, Secret};
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::{
    net::{TcpStream, ToSocketAddrs},
    path::{Path, PathBuf},
    time::{Duration, UNIX_EPOCH},
};

type Result<T> = std::result::Result<T, &'static str>;

const TIMEOUT: Duration = Duration::from_secs(30);
/// Listings longer than this are cut (and flagged `truncated`).
pub const MAX_ENTRIES: usize = 2000;
const MAX_PATH: usize = 1024;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Route {
    Ftp,
    Ftps,
    Sftp,
}

impl Route {
    fn parse(s: &str) -> Result<Self> {
        match s {
            "ftp" => Ok(Route::Ftp),
            "ftps" => Ok(Route::Ftps),
            "sftp" => Ok(Route::Sftp),
            _ => Err("settings"),
        }
    }
    fn code(self) -> &'static str {
        if self == Route::Sftp {
            "sftp"
        } else {
            "ftp"
        }
    }
    fn default_port(self) -> u16 {
        if self == Route::Sftp {
            22
        } else {
            21
        }
    }
}

/// One validated connection: nothing has been contacted yet.
pub(crate) struct Plan {
    pub route: Route,
    pub host: String,
    pub port: u16,
    pub login: String,
    pub secret: Secret,
    /// SFTP: pinned "SHA256:..." (always present for SFTP).
    pub pin: String,
    /// SFTP: private key file, already checked by `key::inspect`.
    pub key: Option<PathBuf>,
    pub passphrase: Secret,
    /// The account's folder ("" = login folder), normalised.
    pub folder: String,
}

fn valid_host(host: &str) -> bool {
    let h = host.trim();
    let h = h.strip_prefix('[').and_then(|v| v.strip_suffix(']')).unwrap_or(h);
    !h.is_empty()
        && h.len() <= 253
        && h.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '_'))
}
fn socket_host(host: &str) -> &str {
    let h = host.trim();
    h.strip_prefix('[').and_then(|v| v.strip_suffix(']')).unwrap_or(h)
}

/// Validates settings (+ optional key) into a [`Plan`]. Performs no network I/O; reads
/// the key file only to classify it.
pub(crate) fn plan(c: &Settings, key_path: Option<&str>, passphrase: &str) -> Result<Plan> {
    let route = Route::parse(c.route.as_str())?;
    let pin = if route == Route::Sftp {
        super::transfer::pin(c.fingerprint.as_deref()).ok_or("hostkey")?
    } else {
        String::new()
    };
    if !valid_host(&c.host)
        || c.login.trim().is_empty()
        || c.login.len() > 256
        || c.secret.len() > 1024
        || passphrase.len() > 1024
        || [&c.login, &c.secret].iter().any(|v| v.chars().any(char::is_control))
        || passphrase.chars().any(char::is_control)
    {
        return Err(route.code());
    }
    let key = match key_path.map(str::trim).filter(|p| !p.is_empty()) {
        Some(_) if route != Route::Sftp => return Err("settings"),
        Some(p) => {
            let info = key::inspect(p)?;
            if info.encrypted && passphrase.is_empty() {
                return Err("passphrase");
            }
            Some(PathBuf::from(info.path))
        }
        None => None,
    };
    if key.is_none() && c.secret.is_empty() {
        return Err("secret");
    }
    Ok(Plan {
        route,
        host: c.host.trim().to_owned(),
        port: if c.port == 0 { route.default_port() } else { c.port },
        login: c.login.trim().to_owned(),
        secret: Secret::new(c.secret.clone()),
        pin,
        key,
        passphrase: Secret::new(passphrase.to_owned()),
        folder: normalize(&c.folder).map_err(|_| "settings")?,
    })
}

// ---- Remote paths ---------------------------------------------------------------------

/// Normalises a remote path: '/' separators, `.` dropped, `..` resolved, no trailing
/// '/'. Keeps a leading '/' (absolute); "" is the login folder. Refuses backslashes,
/// control characters and `..` above the start.
pub fn normalize(raw: &str) -> Result<String> {
    if raw.len() > MAX_PATH || raw.chars().any(|c| c.is_control() || c == '\\') {
        return Err("path");
    }
    let absolute = raw.starts_with('/');
    let mut out: Vec<&str> = Vec::new();
    for seg in raw.split('/') {
        match seg {
            "" | "." => {}
            ".." => {
                out.pop().ok_or("path")?;
            }
            s => out.push(s),
        }
    }
    let joined = out.join("/");
    Ok(if absolute { format!("/{joined}") } else { joined })
}

/// `base` joined with `rel` (absolute `rel` wins), normalised.
pub fn join(base: &str, rel: &str) -> Result<String> {
    if rel.starts_with('/') || base.is_empty() {
        normalize(rel)
    } else if rel.is_empty() {
        normalize(base)
    } else {
        normalize(&format!("{}/{}", base.trim_end_matches('/'), rel))
    }
}

/// Whether `path` is `base` or below it (both normalised, same kind).
pub fn inside(base: &str, path: &str) -> bool {
    if base == "/" {
        return path.starts_with('/');
    }
    if base.is_empty() {
        return !path.starts_with('/');
    }
    path == base || path.strip_prefix(base).is_some_and(|r| r.starts_with('/'))
}

/// One new folder name: a single segment, no reserved Windows/FTP characters, no
/// leading '-' (option-like) and no trailing dot or space.
pub fn valid_name(name: &str) -> bool {
    !name.is_empty()
        && name.len() <= 255
        && name != "."
        && name != ".."
        && !name.starts_with('-')
        && !name.starts_with(' ')
        && !name.ends_with('.')
        && !name.ends_with(' ')
        && !name
            .chars()
            .any(|c| c.is_control() || matches!(c, '/' | '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
}

/// The relative path `transfer::upload` expects for `file` written into `chosen` (an
/// absolute folder from a listing), given the account folder's absolute path `base`.
/// Refuses folders outside `base` (their public URL would not follow).
#[cfg(test)]
pub fn upload_path(base: &str, chosen: &str, file: &str) -> Result<String> {
    let base = normalize(base)?;
    let chosen = normalize(chosen)?;
    if !valid_name(file) {
        return Err("name");
    }
    if !inside(&base, &chosen) {
        return Err("outside");
    }
    let rest = chosen[base.len()..].trim_start_matches('/');
    Ok(if rest.is_empty() { file.to_owned() } else { format!("{rest}/{file}") })
}

/// Upload hook for the existing picture route: same as `transfer::upload`, into a
/// folder picked in the manager. Key-only SFTP profiles are refused (`secret`).
#[cfg(test)]
pub fn upload(c: &Settings, base: &str, chosen: &str, file: &str, bytes: &[u8]) -> Result<String> {
    let rel = upload_path(base, chosen, file)?;
    if c.secret.is_empty() {
        return Err("secret");
    }
    super::transfer::upload(c, &rel, bytes)
}

// ---- Listing --------------------------------------------------------------------------

#[derive(Serialize, Clone, Debug, PartialEq, Eq)]
pub struct Entry {
    pub name: String,
    /// `dir`, `file` or `link`.
    pub kind: &'static str,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub size: Option<u64>,
    /// Seconds since 1970, when the server says.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub modified: Option<u64>,
}

#[derive(Serialize, Debug, PartialEq, Eq)]
pub struct Listing {
    /// Absolute path of the account folder.
    pub base: String,
    /// Absolute path listed.
    pub path: String,
    /// `path` is the account folder or below it (folders may be created / uploaded to).
    pub inside: bool,
    pub entries: Vec<Entry>,
    pub truncated: bool,
}

/// Drops `.`/`..` and unsafe names, sorts folders first then by name, caps the size.
pub fn tidy(mut entries: Vec<Entry>) -> (Vec<Entry>, bool) {
    entries.retain(|e| {
        e.name != "." && e.name != ".." && !e.name.is_empty() && !e.name.contains('/') && !e.name.chars().any(char::is_control)
    });
    entries.sort_by(|a, b| {
        (a.kind != "dir")
            .cmp(&(b.kind != "dir"))
            .then_with(|| a.name.to_lowercase().cmp(&b.name.to_lowercase()))
            .then_with(|| a.name.cmp(&b.name))
    });
    let truncated = entries.len() > MAX_ENTRIES;
    entries.truncate(MAX_ENTRIES);
    (entries, truncated)
}

/// Protocol driver. `open` changes to a folder and returns its absolute path.
pub(crate) trait Remote {
    fn open(&mut self, dir: &str) -> Result<String>;
    fn entries(&mut self) -> Result<Vec<Entry>>;
    /// Creates `name` in the current folder.
    fn make(&mut self, name: &str) -> Result<()>;
}

/// Opens the account folder (→ `base`), then `path` (relative to `base`, or absolute).
pub(crate) fn browse(r: &mut dyn Remote, folder: &str, path: &str) -> Result<Listing> {
    let base = r.open(folder)?;
    let target = join(&base, path)?;
    let abs = if target == base { base.clone() } else { r.open(&target)? };
    let (entries, truncated) = tidy(r.entries()?);
    Ok(Listing { inside: inside(&base, &abs), base, path: abs, entries, truncated })
}

/// Creates one folder `name` in `parent` (below the account folder). Refuses when any
/// entry of that name exists; confirms the folder afterwards.
pub(crate) fn create(r: &mut dyn Remote, folder: &str, parent: &str, name: &str) -> Result<Listing> {
    if !valid_name(name) {
        return Err("name");
    }
    let before = browse(r, folder, parent)?;
    if !before.inside {
        return Err("outside");
    }
    if before.truncated || before.entries.iter().any(|e| e.name.eq_ignore_ascii_case(name)) {
        return Err("exists");
    }
    r.make(name)?;
    let (entries, truncated) = tidy(r.entries()?);
    if !entries.iter().any(|e| e.name == name && e.kind == "dir") {
        return Err("path");
    }
    Ok(Listing { entries, truncated, ..before })
}

// ---- Drivers --------------------------------------------------------------------------

fn connect(p: &Plan) -> Result<TcpStream> {
    let addrs = (socket_host(&p.host), p.port).to_socket_addrs().map_err(|_| p.route.code())?;
    for addr in addrs {
        if let Ok(s) = socket(addr) {
            return Ok(s);
        }
    }
    Err(p.route.code())
}
fn socket(addr: std::net::SocketAddr) -> std::io::Result<TcpStream> {
    let s = TcpStream::connect_timeout(&addr, Duration::from_secs(15))?;
    s.set_read_timeout(Some(TIMEOUT))?;
    s.set_write_timeout(Some(TIMEOUT))?;
    let _ = s.set_nodelay(true);
    Ok(s)
}

mod ftp {
    use super::*;
    use suppaftp::{
        list::{File, ListParser},
        native_tls::{self, TlsConnector},
        types::FileType,
        FtpError, Mode, NativeTlsConnector, NativeTlsFtpStream, Status,
    };

    pub(crate) struct Ftp(NativeTlsFtpStream);

    fn auth(e: FtpError) -> &'static str {
        match e {
            FtpError::UnexpectedResponse(r)
                if matches!(
                    r.status,
                    Status::NotLoggedIn | Status::InvalidCredentials | Status::LoginNeedAccount
                ) =>
            {
                "auth"
            }
            _ => "ftp",
        }
    }
    fn path(e: FtpError) -> &'static str {
        match e {
            FtpError::UnexpectedResponse(_) => "path",
            _ => "ftp",
        }
    }

    impl Ftp {
        pub(crate) fn connect(p: &Plan) -> Result<Self> {
            let stream = super::connect(p)?;
            let ipv6 = stream.peer_addr().map(|a| a.is_ipv6()).unwrap_or(false);
            let mut f = NativeTlsFtpStream::connect_with_stream(stream).map_err(|_| "ftp")?;
            if p.route == Route::Ftps {
                // No fallback: stop before USER/PASS when TLS cannot be established.
                let tls = TlsConnector::builder()
                    .min_protocol_version(Some(native_tls::Protocol::Tlsv12))
                    .build()
                    .map_err(|_| "tls")?;
                f = f
                    .into_secure(NativeTlsConnector::from(tls), socket_host(&p.host))
                    .map_err(|_| "tls")?;
            }
            f.set_passive_nat_workaround(true);
            if ipv6 {
                f.set_mode(Mode::ExtendedPassive);
            }
            f = f.passive_stream_builder(|a| socket(a).map_err(FtpError::ConnectionError));
            f.login(p.login.as_str(), p.secret.expose()).map_err(auth)?;
            f.transfer_type(FileType::Binary).map_err(|_| "ftp")?;
            Ok(Ftp(f))
        }
        pub(super) fn download(&mut self, folder: &str, name: &str) -> Result<String> {
            let base = self.open(folder)?;
            if let Some((dir, _)) = name.rsplit_once('/') {
                let cwd = self.open(dir)?;
                if !inside(&base, &cwd) { return Err("outside"); }
            }
            let file = name.rsplit('/').next().ok_or("name")?;
            self.0.retr(file, |stream| Ok(read_picture(stream))).map_err(path)?
        }
        pub(crate) fn quit(mut self) {
            let _ = self.0.quit();
        }
    }

    fn entry(f: &File) -> Entry {
        let modified = f.modified().duration_since(UNIX_EPOCH).ok().map(|d| d.as_secs()).filter(|s| *s > 0);
        let kind = if f.is_directory() { "dir" } else if f.is_symlink() { "link" } else { "file" };
        Entry {
            name: f.name().to_owned(),
            kind,
            size: (kind == "file").then_some(f.size() as u64),
            modified,
        }
    }

    impl Remote for Ftp {
        fn open(&mut self, dir: &str) -> Result<String> {
            if !dir.is_empty() {
                self.0.cwd(dir).map_err(path)?;
            }
            let pwd = self.0.pwd().map_err(|_| "ftp")?;
            normalize(&pwd).map_err(|_| "ftp")
        }
        fn entries(&mut self) -> Result<Vec<Entry>> {
            // MLSD is machine readable; fall back to LIST for older servers.
            if let Ok(lines) = self.0.mlsd(None) {
                return Ok(lines.iter().filter_map(|l| ListParser::parse_mlsd(l).ok()).map(|f| entry(&f)).collect());
            }
            let lines = self.0.list(None).map_err(path)?;
            Ok(lines.iter().filter_map(|l| l.parse::<File>().ok()).map(|f| entry(&f)).collect())
        }
        fn make(&mut self, name: &str) -> Result<()> {
            self.0.mkdir(name).map_err(path)
        }
    }
}

mod sftp {
    use super::*;
    use ssh2::{ErrorCode, HashType, KeyboardInteractivePrompt, OpenFlags, OpenType, Prompt, Session};
    use std::io::Write;

    pub(crate) struct Sftp {
        session: Session,
        sftp: ssh2::Sftp,
        cwd: String,
    }

    fn fail(e: ssh2::Error) -> &'static str {
        match e.code() {
            ErrorCode::SFTP(_) => "path",
            ErrorCode::Session(_) => "sftp",
        }
    }

    fn authenticate(session: &Session, p: &Plan) -> Result<()> {
        let user = p.login.as_str();
        let methods = session.auth_methods(user).unwrap_or("").to_owned();
        let has = |m: &str| methods.split(',').any(|x| x == m);
        if let Some(key) = &p.key {
            if has("publickey") {
                let pass = Some(p.passphrase.expose()).filter(|s| !s.is_empty());
                let _ = session.userauth_pubkey_file(user, None, key, pass);
            }
        }
        if !session.authenticated() && !p.secret.expose().is_empty() {
            if has("password") {
                let _ = session.userauth_password(user, p.secret.expose());
            }
            if !session.authenticated() && has("keyboard-interactive") {
                struct Answer<'a>(&'a str);
                impl KeyboardInteractivePrompt for Answer<'_> {
                    fn prompt<'b>(&mut self, _: &str, _: &str, prompts: &[Prompt<'b>]) -> Vec<String> {
                        prompts.iter().map(|q| if q.echo { String::new() } else { self.0.to_owned() }).collect()
                    }
                }
                let _ = session.userauth_keyboard_interactive(user, &mut Answer(p.secret.expose()));
            }
        }
        if session.authenticated() {
            Ok(())
        } else {
            Err("auth")
        }
    }

    impl Sftp {
        pub(crate) fn connect(p: &Plan) -> Result<Self> {
            let tcp = super::connect(p)?;
            let mut session = Session::new().map_err(|_| "sftp")?;
            session.set_timeout(TIMEOUT.as_millis() as u32);
            session.set_tcp_stream(tcp);
            session.handshake().map_err(|_| "sftp")?;
            let presented = session.host_key_hash(HashType::Sha256).map(fingerprint).ok_or("sftp")?;
            // Credentials only after the pinned key matched.
            check_host_key(&p.pin, &presented).map_err(|e| match e {
                Failure::HostKeyUnknown => "hostkey",
                _ => "fingerprint",
            })?;
            authenticate(&session, p)?;
            let sftp = session.sftp().map_err(|_| "sftp")?;
            Ok(Sftp { session, sftp, cwd: String::new() })
        }
        pub(super) fn download(&mut self, folder: &str, name: &str) -> Result<String> {
            let base = self.open(folder)?;
            let path = join(&base, name)?;
            let real = self.sftp.realpath(Path::new(&path)).map_err(fail)?;
            let normalized = normalize(&real.to_string_lossy().replace('\\', "/"))?;
            if normalized != path || !inside(&base, &normalized) { return Err("outside"); }
            if !self.sftp.lstat(&real).map_err(fail)?.is_file() { return Err("path"); }
            read_picture(self.sftp.open(&real).map_err(fail)?)
        }
        pub(crate) fn quit(self) {
            drop(self.sftp);
            let _ = self.session.disconnect(None, "bye", None);
        }

        fn prepare_put(&mut self, root: &str, name: &str) -> Result<(String, String)> {
            let parts = olw_upload::split_relative(name).ok_or("settings")?;
            let (file, dirs) = parts.split_last().ok_or("settings")?;
            let mut folder = self.open(root)?;
            for dir in dirs {
                let child = join(&folder, dir)?;
                let path = Path::new(&child);
                match self.sftp.lstat(path) {
                    Ok(stat) if stat.is_dir() => {}
                    Err(e) if e.code() == ErrorCode::SFTP(2) => {
                        let _ = self.sftp.mkdir(path, 0o755);
                        if !self.sftp.lstat(path).is_ok_and(|stat| stat.is_dir()) {
                            return Err("path");
                        }
                    }
                    _ => return Err("path"),
                }
                if self.open(&child)? != child {
                    return Err("path");
                }
                folder = child;
            }
            for candidate in olw_upload::candidate_names(file) {
                let full = join(&folder, &candidate)?;
                let path = Path::new(&full);
                match self.sftp.lstat(path) {
                    Ok(_) => continue,
                    Err(e) if e.code() == ErrorCode::SFTP(2) => {}
                    Err(_) => return Err("path"),
                }
                let mut relative = dirs.join("/");
                if !relative.is_empty() {
                    relative.push('/');
                }
                relative.push_str(&candidate);
                return Ok((full, relative));
            }
            Err("exists")
        }

        pub(crate) fn put(&mut self, root: &str, name: &str, bytes: &[u8]) -> Result<String> {
            let (full, relative) = self.prepare_put(root, name).map_err(super::super::transfer::before_open)?;
            let path = Path::new(&full);
            // OPEN may create the file even if its reply never arrives.
            let mut remote = self.sftp.open_mode(
                path,
                OpenFlags::WRITE | OpenFlags::CREATE | OpenFlags::EXCLUSIVE,
                0o644,
                OpenType::File,
            ).map_err(|_| "upload")?;
            let written = remote.write_all(bytes).and_then(|_| remote.flush());
            let closed = remote.close();
            written.map_err(|_| "upload")?;
            closed.map_err(|_| "upload")?;
            if !self.sftp.lstat(path).is_ok_and(|st| st.is_file() && st.size == Some(bytes.len() as u64)) {
                return Err("upload");
            }
            Ok(relative)
        }
    }

    impl Remote for Sftp {
        fn open(&mut self, dir: &str) -> Result<String> {
            let target = if dir.is_empty() { "." } else { dir };
            let real = self.sftp.realpath(Path::new(target)).map_err(fail)?;
            let real = normalize(&real.to_string_lossy().replace('\\', "/")).map_err(|_| "sftp")?;
            let st = self.sftp.stat(Path::new(&real)).map_err(fail)?;
            if !st.is_dir() {
                return Err("path");
            }
            self.cwd = real.clone();
            Ok(real)
        }
        fn entries(&mut self) -> Result<Vec<Entry>> {
            let list = self.sftp.readdir(Path::new(&self.cwd)).map_err(fail)?;
            Ok(list
                .into_iter()
                .filter_map(|(p, st)| {
                    let name = p.file_name()?.to_string_lossy().into_owned();
                    let kind = if st.is_dir() {
                        "dir"
                    } else if st.file_type().is_symlink() {
                        "link"
                    } else {
                        "file"
                    };
                    Some(Entry { name, kind, size: if kind == "file" { st.size } else { None }, modified: st.mtime })
                })
                .collect())
        }
        fn make(&mut self, name: &str) -> Result<()> {
            let full = join(&self.cwd, name)?;
            self.sftp.mkdir(Path::new(&full), 0o755).map_err(fail)
        }
    }
}

pub(super) fn put_sftp(plan: &Plan, name: &str, bytes: &[u8]) -> Result<String> {
    let mut remote = sftp::Sftp::connect(plan).map_err(super::transfer::before_open)?;
    let result = remote.put(&plan.folder, name, bytes);
    remote.quit();
    result
}

pub(super) fn probe_sftp(plan: &Plan) -> Result<()> {
    let mut remote = sftp::Sftp::connect(plan)?;
    let result = remote.open(&plan.folder).map(|_| ());
    remote.quit();
    result
}

/// Connects (after all checks), runs `f`, disconnects.
fn session<T>(p: &Plan, f: impl FnOnce(&mut dyn Remote) -> Result<T>) -> Result<T> {
    match p.route {
        Route::Sftp => {
            let mut s = sftp::Sftp::connect(p)?;
            let r = f(&mut s);
            s.quit();
            r
        }
        _ => {
            let mut s = ftp::Ftp::connect(p)?;
            let r = f(&mut s);
            s.quit();
            r
        }
    }
}

// ---- Front-end API --------------------------------------------------------------------

/// Request from `TransferManager.jsx`. `secret` / `passphrase` are typed values used for
/// this call only (blank secret: the remembered one, if its binding still matches).
/// Deliberately not `Debug`.
#[derive(Deserialize, Default)]
#[serde(default, rename_all = "camelCase")]
pub struct Ask {
    pub account: String,
    pub path: String,
    pub name: String,
    pub secret: String,
    pub passphrase: String,
    pub confirm: bool,
}

/// Resolved settings for an account + this call's typed secret.
fn resolve(root: &Path, ask: &Ask) -> Result<Settings> {
    let mut raw = crate::accounts::settings_for(root, &ask.account)?;
    if !ask.secret.is_empty() {
        raw["secret"] = Value::String(ask.secret.clone());
    }
    super::resolve(root, Some(&ask.account), raw)
}
fn prepare(root: &Path, ask: &Ask) -> Result<Plan> {
    let c = resolve(root, ask)?;
    let key = if c.route == "sftp" { key::get(root, &ask.account)? } else { None };
    plan(&c, key.as_deref(), &ask.passphrase)
}

/// File-route accounts as transfer profiles (no secrets), with their key file state.
pub fn profiles(root: &Path) -> Result<Vec<Value>> {
    let all = crate::accounts::list(root)?;
    let ids: Vec<String> = all.iter().filter_map(|a| a["id"].as_str().map(str::to_owned)).collect();
    let _ = key::prune(root, &ids);
    let mut out = Vec::new();
    for a in all {
        let s = &a["settings"];
        let route = s["route"].as_str().unwrap_or("");
        if !matches!(route, "ftp" | "ftps" | "sftp") {
            continue;
        }
        let id = a["id"].as_str().unwrap_or("").to_owned();
        let (key, key_error) = match (route == "sftp").then(|| key::get(root, &id)).transpose()?.flatten() {
            Some(p) => match key::inspect(&p) {
                Ok(i) => (json!(i), Value::Null),
                Err(e) => (json!({"path": p}), json!(e)),
            },
            None => (Value::Null, Value::Null),
        };
        out.push(json!({
            "id": id,
            "name": a["name"],
            "route": route,
            "host": s["host"],
            "port": s["port"],
            "login": s["login"],
            "folder": s["folder"],
            "pinned": !s["fingerprint"].as_str().unwrap_or("").is_empty(),
            "stored": a["stored"]["secret"].as_bool().unwrap_or(false),
            "key": key,
            "keyError": key_error,
            "uploadOptions": key::upload_options(root, &id)?,
        }));
    }
    Ok(out)
}

pub fn list(root: &Path, ask: &Ask) -> Result<Listing> {
    let p = prepare(root, ask)?;
    let folder = p.folder.clone();
    session(&p, |r| browse(r, &folder, &ask.path))
}

pub fn mkdir(root: &Path, ask: &Ask) -> Result<Listing> {
    if !ask.confirm {
        return Err("confirm");
    }
    if !valid_name(&ask.name) {
        return Err("name");
    }
    let p = prepare(root, ask)?;
    let folder = p.folder.clone();
    session(&p, |r| create(r, &folder, &ask.path, &ask.name))
}

// ---- Tauri commands (parent registers them in main.rs) ---------------------------------

fn root(app: &tauri::AppHandle) -> PathBuf {
    use tauri::Manager;
    app.state::<crate::Directory>().0.clone()
}
async fn blocking<T: Send + 'static>(f: impl FnOnce() -> Result<T> + Send + 'static) -> Result<T> {
    tauri::async_runtime::spawn_blocking(f).await.map_err(|_| "busy")?
}

/// `invoke('transfer_profiles')` → `[{id,name,route,host,port,login,folder,pinned,stored,key,keyError}]`.
#[tauri::command]
pub async fn transfer_profiles(app: tauri::AppHandle) -> Result<Vec<Value>> {
    let root = root(&app);
    blocking(move || profiles(&root)).await
}

/// `invoke('transfer_key',{account,path})`: remembers an SFTP key path (blank/null forgets).
/// Returns `{path,format,encrypted}` or null.
#[tauri::command]
pub async fn transfer_key(
    app: tauri::AppHandle, account: String, path: Option<String>, options: Option<key::UploadOptions>,
) -> Result<Option<key::KeyInfo>> {
    let root = root(&app);
    blocking(move || {
        if let Some(options) = options {
            key::set_upload_options(&root, &account, options)?;
            return Ok(None);
        }
        key::set(&root, &account, path.as_deref())
    }).await
}

/// `invoke('transfer_list',{ask:{account,path,secret?,passphrase?}})` → [`Listing`].
#[tauri::command]
pub async fn transfer_list(app: tauri::AppHandle, ask: Ask) -> Result<Listing> {
    let root = root(&app);
    blocking(move || list(&root, &ask)).await
}

/// `invoke('transfer_mkdir',{ask:{account,path,name,confirm:true,secret?,passphrase?}})`.
#[tauri::command]
pub async fn transfer_mkdir(app: tauri::AppHandle, ask: Ask) -> Result<Listing> {
    let root = root(&app);
    blocking(move || mkdir(&root, &ask)).await
}

#[cfg(test)]
#[path = "manager_tests.rs"]
mod tests;

#[path = "article_sources.rs"]
mod originals;
use originals::read_picture;
pub use originals::*;
#[cfg(test)]
pub(super) use originals::download;
