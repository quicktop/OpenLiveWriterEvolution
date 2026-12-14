//! Optional picture upload engine for Open Live Writer: plain FTP, explicit FTPS (AUTH TLS)
//! and SFTP. The FTP code follows writer-rust/src/network.rs.
//!
//! Rules every transfer keeps:
//! * The chosen protocol is never downgraded. FTPS stops when AUTH TLS, the certificate
//!   (Windows trust store and host name) or PROT P fails; SFTP stops when the host key is not
//!   the pinned SHA-256 fingerprint. Credentials are sent only after those checks.
//! * One write attempt per call. A failed write is reported and never re-sent.
//! * A different remote file is never overwritten: new files get a free name
//!   (`name_1.ext`, ...). An existing path is replaced only when the caller names the size it
//!   last uploaded there and the remote file still has that size.
//! * The password is wiped on drop and never logged or returned.
//!
//! The Rust API ([`execute`]) is platform neutral (x86 or x64). The C ABI uses olw-bridge:
//! `olw_upload_invoke` takes a UTF-8 JSON [`Request`] and returns a JSON [`Response`];
//! free it with `olw_upload_release` from this same DLL.

use serde::{Deserialize, Serialize};
use std::{
    fs,
    io::Read,
    net::{TcpStream, ToSocketAddrs},
    path::Path,
    time::Duration,
};

mod ftp;
mod secret;
mod sftp;

pub use secret::Secret;

/// Largest local file accepted (pictures and attachments).
pub const MAX_FILE_BYTES: u64 = 256 * 1024 * 1024;
const MAX_NAME_ATTEMPTS: u32 = 999;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Protocol {
    Ftp,
    Ftps,
    Sftp,
}

impl Protocol {
    pub fn default_port(self) -> u16 {
        match self {
            Protocol::Ftp | Protocol::Ftps => 21,
            Protocol::Sftp => 22,
        }
    }
    pub fn encrypted(self) -> bool {
        self != Protocol::Ftp
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Op {
    /// Connect, verify TLS / host key, log in and check the folder. Writes nothing.
    Probe,
    /// Upload one local file.
    Put,
}

#[derive(Debug, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct Request {
    pub op: Op,
    pub protocol: Protocol,
    pub host: String,
    /// 0 means the protocol default.
    #[serde(default)]
    pub port: u16,
    pub user: String,
    #[serde(default)]
    pub password: Secret,
    /// Remote folder that must already exist (the account's publish path). Empty: login folder.
    #[serde(default)]
    pub root: String,
    /// Put: path relative to `root`, folders separated by '/'. Missing folders are created.
    #[serde(default)]
    pub path: String,
    /// Put: absolute local path of the file to send.
    #[serde(default)]
    pub file: String,
    /// Put: replace `path` only if the remote file has exactly this size (the size this
    /// attachment had when it was last uploaded there). Otherwise a free name is used.
    #[serde(default)]
    pub replace_size: Option<u64>,
    /// SFTP: pinned host key, "SHA256:<base64>" as OpenSSH prints it.
    #[serde(default)]
    pub host_key: String,
    /// Socket read/write timeout. 0 means 60 seconds.
    #[serde(default)]
    pub timeout_secs: u32,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "snake_case")]
pub enum Failure {
    /// The request itself is unusable (bad host, path, characters...). Nothing was sent.
    Invalid,
    /// The local file cannot be read or is too large. Nothing was sent.
    Local,
    /// Name resolution, TCP connection, timeout or a dropped connection.
    Connect,
    /// FTPS: AUTH TLS refused, certificate not trusted, handshake or PROT P failed.
    Tls,
    /// SFTP: no pinned key for this server; `host_key` holds what the server presented.
    HostKeyUnknown,
    /// SFTP: the server presented a different key than the pinned one.
    HostKeyMismatch,
    /// User name or password refused.
    Auth,
    /// The remote folder is missing or cannot be created.
    Path,
    /// No free file name could be found.
    Exists,
    /// The transfer failed. Do not retry automatically.
    Write,
    /// The transfer finished but the remote size differs.
    Verify,
    /// Unexpected server behaviour.
    Protocol,
}

#[derive(Debug, Default, Serialize)]
pub struct Response {
    pub ok: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub error: Option<Failure>,
    /// Put: the path actually written, relative to `root`.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub path: String,
    pub bytes: u64,
    /// Put: an existing file of this attachment was replaced.
    pub replaced: bool,
    /// A write was started: the remote side may hold the file or part of it.
    pub written: bool,
    /// A partial new file was removed again after a failed write.
    pub cleaned: bool,
    /// SFTP: the fingerprint the server presented.
    #[serde(skip_serializing_if = "String::is_empty")]
    pub host_key: String,
    /// The control and data channels were encrypted.
    pub encrypted: bool,
}

pub(crate) type Step<T> = Result<T, Failure>;

/// What a protocol driver needs, validated.
pub(crate) struct Job<'a> {
    pub req: &'a Request,
    pub port: u16,
    pub timeout: Duration,
    /// Put: folders below root, then the file name.
    pub dirs: Vec<&'a str>,
    pub name: &'a str,
    pub bytes: Vec<u8>,
}

/// Runs one request. Never panics on bad input; every failure is a [`Response`].
pub fn execute(req: &Request) -> Response {
    let mut out = Response {
        encrypted: req.protocol.encrypted(),
        ..Response::default()
    };
    let result = prepare(req).and_then(|job| match req.protocol {
        Protocol::Ftp | Protocol::Ftps => ftp::run(&job, &mut out),
        Protocol::Sftp => sftp::run(&job, &mut out),
    });
    match result {
        Ok(()) => out.ok = true,
        Err(e) => {
            out.ok = false;
            out.error = Some(e);
        }
    }
    out
}

fn prepare(req: &Request) -> Step<Job<'_>> {
    if !valid_host(&req.host)
        || !valid_text(&req.user, 256)
        || req.user.is_empty()
        || !valid_text(req.password.expose(), 1024)
        || !valid_text(&req.root, 1024)
        || !valid_text(&req.host_key, 128)
        || req.timeout_secs > 600
    {
        return Err(Failure::Invalid);
    }
    let port = if req.port == 0 { req.protocol.default_port() } else { req.port };
    let secs = if req.timeout_secs == 0 { 60 } else { req.timeout_secs.max(5) };
    let mut job = Job {
        req,
        port,
        timeout: Duration::from_secs(secs as u64),
        dirs: Vec::new(),
        name: "",
        bytes: Vec::new(),
    };
    if req.op == Op::Put {
        let mut parts = split_relative(&req.path).ok_or(Failure::Invalid)?;
        job.name = parts.pop().ok_or(Failure::Invalid)?;
        job.dirs = parts;
        job.bytes = read_local(&req.file)?;
    }
    Ok(job)
}

fn read_local(file: &str) -> Step<Vec<u8>> {
    let path = Path::new(file);
    if file.is_empty() || !path.is_absolute() {
        return Err(Failure::Invalid);
    }
    let f = fs::File::open(path).map_err(|_| Failure::Local)?;
    let meta = f.metadata().map_err(|_| Failure::Local)?;
    if !meta.is_file() || meta.len() > MAX_FILE_BYTES {
        return Err(Failure::Local);
    }
    let mut bytes = Vec::with_capacity(meta.len() as usize);
    f.take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| Failure::Local)?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err(Failure::Local);
    }
    Ok(bytes)
}

/// No control characters: CR/LF would inject FTP commands, NUL truncates C strings.
fn valid_text(s: &str, max: usize) -> bool {
    s.len() <= max && !s.chars().any(|c| c.is_control())
}

fn valid_host(host: &str) -> bool {
    let h = host_for_socket(host);
    !h.is_empty()
        && h.len() <= 253
        && h.chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | ':' | '_'))
}

fn host_for_socket(host: &str) -> &str {
    let h = host.trim();
    h.strip_prefix('[')
        .and_then(|v| v.strip_suffix(']'))
        .unwrap_or(h)
}

/// Splits "a/b/c.jpg" into checked segments. Rejects absolute paths, "." / "..", empty
/// segments, backslashes, drive letters and control characters.
pub fn split_relative(path: &str) -> Option<Vec<&str>> {
    if path.is_empty() || path.len() > 1024 || path.starts_with('/') {
        return None;
    }
    let parts: Vec<&str> = path.split('/').collect();
    let ok = parts.iter().all(|p| {
        !p.is_empty()
            && *p != "."
            && *p != ".."
            && p.len() <= 255
            && !p.trim().is_empty()
            && !p.chars().any(|c| c.is_control() || matches!(c, '\\' | ':' | '*' | '?' | '"' | '<' | '>' | '|'))
    });
    if ok { Some(parts) } else { None }
}

/// "photo.jpg", "photo_1.jpg", ... "photo_999.jpg".
pub fn candidate_names(name: &str) -> impl Iterator<Item = String> + '_ {
    let (stem, ext) = match name.rfind('.') {
        Some(i) if i > 0 => name.split_at(i),
        _ => (name, ""),
    };
    std::iter::once(name.to_owned())
        .chain((1..=MAX_NAME_ATTEMPTS).map(move |i| format!("{stem}_{i}{ext}")))
}

/// OpenSSH style "SHA256:<base64 without padding>".
pub fn fingerprint(sha256: &[u8]) -> String {
    use base64::{engine::general_purpose::STANDARD_NO_PAD, Engine};
    format!("SHA256:{}", STANDARD_NO_PAD.encode(sha256))
}

/// Compares a pinned fingerprint with the presented one. Accepts the pin with or without
/// the "SHA256:" prefix and base64 padding.
pub fn check_host_key(pinned: &str, presented: &str) -> Step<()> {
    fn norm(s: &str) -> &str {
        let s = s.trim();
        let s = if s.len() >= 7 && s[..7].eq_ignore_ascii_case("SHA256:") { &s[7..] } else { s };
        s.trim_end_matches('=')
    }
    if pinned.trim().is_empty() {
        Err(Failure::HostKeyUnknown)
    } else if norm(pinned) == norm(presented) && !norm(presented).is_empty() {
        Ok(())
    } else {
        Err(Failure::HostKeyMismatch)
    }
}

pub(crate) fn connect(job: &Job<'_>) -> Step<TcpStream> {
    let addrs = (host_for_socket(&job.req.host), job.port)
        .to_socket_addrs()
        .map_err(|_| Failure::Connect)?;
    for addr in addrs {
        if let Ok(s) = socket(addr, job.timeout) {
            return Ok(s);
        }
    }
    Err(Failure::Connect)
}

pub(crate) fn socket(addr: std::net::SocketAddr, timeout: Duration) -> std::io::Result<TcpStream> {
    let s = TcpStream::connect_timeout(&addr, Duration::from_secs(15))?;
    s.set_read_timeout(Some(timeout))?;
    s.set_write_timeout(Some(timeout))?;
    let _ = s.set_nodelay(true);
    Ok(s)
}

/// JSON in, JSON out. Status 0 with a [`Response`] for every request that parses; 1 when
/// the input is not a valid request (nothing is contacted). Negative codes come from
/// olw-bridge (bad arguments, panic). Never retry a write based on any of these.
///
/// # Safety
/// See [`olw_bridge::invoke`].
#[no_mangle]
pub unsafe extern "C" fn olw_upload_invoke(
    input: *const u8,
    len: usize,
    output: *mut olw_bridge::Buffer,
) -> i32 {
    unsafe {
        olw_bridge::invoke(input, len, output, |bytes| {
            let req: Request = serde_json::from_slice(bytes).map_err(|_| 1)?;
            let resp = execute(&req);
            drop(req);
            serde_json::to_vec(&resp).map_err(|_| 1)
        })
    }
}

/// # Safety
/// See [`olw_bridge::release`].
#[no_mangle]
pub unsafe extern "C" fn olw_upload_release(output: *mut olw_bridge::Buffer) {
    unsafe { olw_bridge::release(output) }
}

#[cfg(test)]
mod tests;
