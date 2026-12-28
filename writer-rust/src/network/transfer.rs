//! File routes for pictures: plain FTP, explicit FTPS and SFTP, all through the shared
//! `olw-upload` engine (`../src/rust/upload`).
//!
//! Rules kept on every call:
//! * No downgrade. FTPS stops when AUTH TLS, the certificate or PROT P fails; SFTP stops
//!   when the server's host key is not the pinned SHA-256 fingerprint. Credentials are sent
//!   only after those checks, and SFTP is refused without a pin before anything connects.
//! * One write attempt. A failed write is reported, never re-sent here; a different remote
//!   file is never overwritten (taken names get `_1`, `_2`, ... from the engine).
//! * The FTP/SFTP password is held in an `olw_upload::Secret` (wiped on drop) and is never
//!   logged or returned.
//! * Optional public URL verification (`Settings::verify`) is one HTTPS GET of the public
//!   URL, without credentials or redirects, compared byte for byte (SHA-256).
//!
//! Error codes (for the UI): `settings`, `image`, `url`, `ftp`, `sftp`, `tls`, `hostkey`
//! (no or invalid pin), `fingerprint` (server key differs from the pin), `upload` (the write
//! failed or could not be confirmed: do not retry automatically) and `verify` (uploaded, but
//! the public URL does not serve the same bytes).
use super::{client, endpoint, key, manager, Result, Settings};
use olw_upload::{execute, split_relative, Failure, Op, Protocol, Request, Response, Secret};
use reqwest::Url;
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::io::{Read, Write};
use std::path::Path;

/// Socket timeout handed to the engine.
const TIMEOUT_SECS: u32 = 60;

fn protocol(route: &str) -> Result<Protocol> {
    match route {
        "ftp" => Ok(Protocol::Ftp),
        "ftps" => Ok(Protocol::Ftps),
        "sftp" => Ok(Protocol::Sftp),
        _ => Err("settings"),
    }
}

/// Effective and default ports, using the same protocol as the upload engine.
pub(super) fn file_ports(c: &Settings) -> Option<(u16, u16)> {
    let default = protocol(&c.route).ok()?.default_port();
    Some((if c.port == 0 { default } else { c.port }, default))
}

/// Internal marker signal, consumed by staging. Only use on the pre-open side
/// of the SFTP write boundary. A bare "sftp" or "path" carries no such proof.
pub(super) fn before_open(code: &'static str) -> &'static str {
    match code {
        "disk" => "disk_preflight",
        "busy" => "busy_preflight",
        "sftp" | "path" | "exists" => "sftp_preflight",
        _ => code,
    }
}

/// Generic failure code of a route.
fn route_code(p: Protocol) -> &'static str {
    if p == Protocol::Sftp {
        "sftp"
    } else {
        "ftp"
    }
}

/// Normalises a pinned host key to OpenSSH's "SHA256:<43 base64 chars>" form.
/// `None` for a missing, blank or malformed pin.
pub fn pin(raw: Option<&str>) -> Option<String> {
    let s = raw?.trim();
    let s = if s.get(..7).is_some_and(|p| p.eq_ignore_ascii_case("SHA256:")) {
        &s[7..]
    } else {
        s
    };
    let s = s.trim_end_matches('=');
    let ok = s.len() == 43
        && s
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'+' || b == b'/');
    ok.then(|| format!("SHA256:{s}"))
}

/// Builds the engine request. Nothing is contacted. SFTP without a valid pin is refused.
fn request(c: &Settings, op: Op) -> Result<Request> {
    let protocol = protocol(c.route.as_str())?;
    let host_key = if protocol == Protocol::Sftp {
        pin(c.fingerprint.as_deref()).ok_or("hostkey")?
    } else {
        String::new()
    };
    if c.host.trim().is_empty()
        || c.login.is_empty()
        || [&c.login, &c.secret, &c.folder, &c.host]
            .iter()
            .any(|v| v.chars().any(char::is_control))
    {
        return Err(route_code(protocol));
    }
    Ok(Request {
        op,
        protocol,
        host: c.host.trim().to_owned(),
        port: c.port,
        user: c.login.clone(),
        password: Secret::new(c.secret.clone()),
        root: c.folder.trim().to_owned(),
        path: String::new(),
        file: String::new(),
        replace_size: None,
        host_key,
        timeout_secs: TIMEOUT_SECS,
    })
}

/// Maps an engine response to this crate's error codes.
fn outcome(p: Protocol, r: &Response) -> Result<()> {
    match r.error {
        None if r.ok => Ok(()),
        // STOR may already have reached the server, even for a data-channel TLS error.
        _ if r.written => Err("upload"),
        Some(Failure::Invalid) => Err("settings"),
        Some(Failure::Local) => Err("image"),
        Some(Failure::Tls) => Err("tls"),
        Some(Failure::HostKeyUnknown) => Err("hostkey"),
        Some(Failure::HostKeyMismatch) => Err("fingerprint"),
        Some(Failure::Exists | Failure::Write | Failure::Verify) => Err("upload"),
        _ => Err(route_code(p)),
    }
}

/// Only the engine knows whether a failed PUT reached a write-capable request.
fn put_outcome(p: Protocol, r: &Response) -> Result<()> {
    if !r.written && matches!(r.error, Some(
        Failure::Connect | Failure::Auth | Failure::Protocol | Failure::Path | Failure::Exists
    )) {
        return Err(before_open(route_code(p)));
    }
    outcome(p, r)
}

/// `<public base>/<path segments>`, each segment percent-encoded.
fn public_url(base: &str, path: &str) -> Result<Url> {
    let mut url = endpoint(base)?;
    url.path_segments_mut()
        .map_err(|_| "url")?
        .pop_if_empty()
        .extend(path.split('/'));
    Ok(url)
}

fn digest(bytes: &[u8]) -> [u8; 32] {
    Sha256::digest(bytes).into()
}

/// One GET of the public URL (no credentials, no redirects, no retry).
fn verify(url: &Url, bytes: &[u8]) -> Result<()> {
    let r = client()?
        .get(url.clone())
        .header("Cache-Control", "no-cache")
        .send()
        .map_err(|_| "verify")?;
    if !r.status().is_success() {
        return Err("verify");
    }
    let mut body = Vec::with_capacity(bytes.len());
    r.take(bytes.len() as u64 + 1)
        .read_to_end(&mut body)
        .map_err(|_| "verify")?;
    if body.len() != bytes.len() || digest(&body) != digest(bytes) {
        return Err("verify");
    }
    Ok(())
}

/// Uploads one picture to the account's file route (`ftp`, `ftps` or `sftp`) and returns
/// its public HTTPS URL. `name` is a relative path (`a.jpg` or `2026/12/a.jpg`); missing
/// folders below `Settings::folder` are created, an existing different file is never
/// replaced (the engine picks `a_1.jpg`, ... and the URL follows the name actually written).
#[cfg(test)]
pub fn upload(c: &Settings, name: &str, bytes: &[u8]) -> Result<String> {
    engine_upload(c, &c.public, name, bytes, c.verify)
}

#[cfg(test)]
pub(super) fn upload_for(
    root: &Path, account: Option<&str>, c: &Settings, name: &str, bytes: &[u8],
) -> Result<String> {
    upload_with_passphrase(root, account, c, name, bytes, "", c.verify)
}

/// Publishing verifies separately, after saving the returned URL to the queue marker.
pub(super) fn upload_unverified_for(
    root: &Path, account: Option<&str>, c: &Settings, name: &str, bytes: &[u8],
) -> Result<String> {
    upload_with_passphrase(root, account, c, name, bytes, "", false)
}

pub(super) fn upload_with_passphrase(
    root: &Path, account: Option<&str>, c: &Settings, name: &str, bytes: &[u8], passphrase: &str,
    verify_public: bool,
) -> Result<String> {
    let Some(account) = account.map(str::trim).filter(|id| !id.is_empty()) else {
        return engine_upload(c, &c.public, name, bytes, verify_public);
    };
    let options = key::upload_options(root, account).map_err(before_open)?;
    let base = options.cdn.as_deref().unwrap_or(&c.public);
    let name = options.target(name)?;
    split_relative(&name).ok_or("settings")?;
    public_url(base, &name)?;
    if c.route == "sftp" {
        if let Some(path) = key::get(root, account).map_err(before_open)? {
            let plan = saved_key_plan(root, account, c, &path, passphrase).map_err(before_open)?;
            let path = manager::put_sftp(&plan, &name, bytes)?;
            let url = public_url(base, &path).map_err(|_| "upload")?;
            if verify_public {
                verify(&url, bytes)?;
            }
            return Ok(url.into());
        }
    }
    engine_upload(c, base, &name, bytes, verify_public)
}

fn saved_key_plan(
    root: &Path, account: &str, c: &Settings, path: &str, passphrase: &str,
) -> Result<manager::Plan> {
    let mut plan = manager::plan(c, Some(path), passphrase)?;
    // The publish form can override fields after selecting an account. A saved
    // key must never authenticate to an overridden endpoint or login.
    let saved: Settings = serde_json::from_value(crate::accounts::settings_for(root, account)?)
        .map_err(|_| "settings")?;
    if saved.route != "sftp"
        || !saved.host.trim().eq_ignore_ascii_case(&plan.host)
        || file_ports(&saved).map(|(port, _)| port) != Some(plan.port)
        || saved.login != plan.login
        || pin(saved.fingerprint.as_deref()).as_deref() != Some(plan.pin.as_str())
    {
        return Err("account");
    }
    plan.secret = Secret::default();
    Ok(plan)
}

fn engine_upload(c: &Settings, base: &str, name: &str, bytes: &[u8], verify_public: bool) -> Result<String> {
    split_relative(name).ok_or("settings")?;
    // Fail before any connection when the public base is unusable.
    public_url(base, name)?;
    let mut req = request(c, Op::Put).map_err(before_open)?;
    let mut tmp = tempfile::NamedTempFile::new().map_err(|_| "image")?;
    tmp.write_all(bytes).map_err(|_| "image")?;
    tmp.flush().map_err(|_| "image")?;
    req.path = name.to_owned();
    req.file = tmp.path().to_str().ok_or("image")?.to_owned();
    let r = execute(&req);
    drop(req);
    drop(tmp);
    put_outcome(protocol(&c.route)?, &r)?;
    if r.path.is_empty() || r.bytes != bytes.len() as u64 {
        return Err("upload");
    }
    let url = public_url(base, &r.path).map_err(|_| "upload")?;
    if verify_public {
        verify(&url, bytes)?;
    }
    Ok(url.into())
}

/// Read-only check of a file route: connects, verifies TLS / the pinned host key, logs in
/// and checks that the folder exists. Writes nothing.
pub fn probe(c: &Settings) -> Result<()> {
    let req = request(c, Op::Probe)?;
    let r = execute(&req);
    drop(req);
    outcome(protocol(c.route.as_str())?, &r)
}

pub(super) fn probe_for(root: &Path, account: Option<&str>, c: &Settings) -> Result<()> {
    if c.route == "sftp" {
        if let Some(account) = account.map(str::trim).filter(|id| !id.is_empty()) {
            if let Some(path) = key::get(root, account)? {
                return manager::probe_sftp(&saved_key_plan(root, account, c, &path, "")?);
            }
        }
    }
    probe(c)
}

/// Reads the SHA-256 fingerprint an SFTP server presents, so the user can compare it with
/// the one their host publishes and pin it. Stops right after the key exchange: no user
/// name or password is sent (the request carries a placeholder user and no password).
pub fn host_key(c: &Settings) -> Result<String> {
    if c.route != "sftp" {
        return Err("settings");
    }
    let host = c.host.trim();
    if host.is_empty() || host.chars().any(char::is_control) {
        return Err("sftp");
    }
    let req = Request {
        op: Op::Probe,
        protocol: Protocol::Sftp,
        host: host.to_owned(),
        port: c.port,
        user: "writer".into(),
        password: Secret::default(),
        root: String::new(),
        path: String::new(),
        file: String::new(),
        replace_size: None,
        host_key: String::new(),
        timeout_secs: 20,
    };
    let r = execute(&req);
    match r.error {
        Some(Failure::HostKeyUnknown) => pin(Some(&r.host_key)).ok_or("sftp"),
        Some(Failure::Invalid) => Err("settings"),
        _ => Err("sftp"),
    }
}

/// Tauri command `sftp_host_key` (JS: `invoke('sftp_host_key',{settings})`, settings with
/// `route:'sftp'`, `host`, `port`). Returns "SHA256:...". Never uses saved secrets.
#[tauri::command]
pub async fn sftp_host_key(settings: Value) -> Result<String> {
    let c: Settings = serde_json::from_value(settings).map_err(|_| "settings")?;
    tauri::async_runtime::spawn_blocking(move || host_key(&c))
        .await
        .map_err(|_| "sftp")?
}

#[cfg(test)]
#[path = "transfer_tests.rs"]
mod tests;
