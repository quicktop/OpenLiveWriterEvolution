use super::{
    advanced, client, digest, endpoint, file_name, part_image, resolve, response, state, sync, transfer, validate,
    write_state, Result, Settings, Wp,
};
use reqwest::{Method, Url};
use serde::{Deserialize, Serialize};
use serde_json::Value;
use sha2::{Digest, Sha256};
use std::{
    fs, io,
    io::{Read, Write},
    path::{Path, PathBuf},
};
use tauri::State;

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ImageJob {
    id: String,
    revision: u64,
    account_id: String,
    password: String,
    secret: String,
    #[serde(default)]
    passphrase: String,
    source: String,
    index: usize,
    verify: bool,
    recovery_url: Option<String>,
}

#[derive(Debug, PartialEq, Serialize)]
struct Report {
    status: &'static str,
    url: Option<String>,
}

fn public_url(raw: &str) -> Result<Url> {
    let url = Url::parse(raw.trim()).map_err(|_| "url")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
        || url.fragment().is_some()
    {
        return Err("url");
    }
    Ok(url)
}

fn verify_url(url: &Url, bytes: &[u8]) -> Result<()> {
    let reply = client()?
        .get(url.clone())
        .header("Cache-Control", "no-cache")
        .send()
        .map_err(|_| "verify")?;
    if !reply.status().is_success() {
        return Err("verify");
    }
    let mut body = Vec::with_capacity(bytes.len());
    reply
        .take(bytes.len() as u64 + 1)
        .read_to_end(&mut body)
        .map_err(|_| "verify")?;
    if body.len() != bytes.len() || Sha256::digest(&body) != Sha256::digest(bytes) {
        return Err("verify");
    }
    Ok(())
}

/// One media write. `auth`, `http` and `network` mean WordPress certainly stored
/// nothing; after `media` the picture may exist, so it must not be sent again.
pub(super) fn upload_wp(c: &Settings, site: &Url, name: &str, mime: &str, bytes: &[u8]) -> Result<(String, Option<u64>)> {
    let reply = Wp::new(c, site)?
        .request(Method::POST, "media")
        .header("Content-Type", mime)
        .header(
            "Content-Disposition",
            format!("attachment; filename=\"{name}\""),
        )
        .body(bytes.to_vec())
        .send()
        .map_err(|e| if e.is_connect() { "network" } else { "media" })?;
    // WordPress names the new attachment even when a later step fails.
    if !reply.status().is_success() && !reply.headers().contains_key("x-wp-upload-attachment-id") {
        match reply.status().as_u16() {
            401 | 403 => return Err("auth"),
            // Timeouts reported by a proxy say nothing about WordPress itself.
            408 | 499 => {}
            400..=498 => return Err("http"),
            _ => {}
        }
    }
    let data = response(reply).map_err(|_| "media")?;
    Ok((public_url(data["source_url"].as_str().ok_or("media")?)
        .map_err(|_| "media")?
        .to_string(), data["id"].as_u64().filter(|id| *id>0)))
}

fn release_marker(marker: &Path) -> Result<()> {
    match fs::remove_file(marker) {
        Ok(()) => Ok(()),
        Err(e) if e.kind() == io::ErrorKind::NotFound => Ok(()),
        Err(_) => Err("disk"),
    }
}

fn marker_path(root: &Path, id: &str, key: &str) -> PathBuf {
    root.join(format!("{id}.{key}.staging"))
}

/// Marker for a picture: an existing one under any of its keys, else the last
/// (most general) key, so changed settings still find an unconfirmed upload.
pub(super) fn marker_key<'a>(root: &Path, id: &str, keys: &'a [String]) -> Result<&'a str> {
    for key in keys {
        if marker_path(root, id, key).try_exists().map_err(|_| "disk")? {
            return Ok(key);
        }
    }
    keys.last().map(String::as_str).ok_or("disk")
}

#[cfg(test)]
fn check_upload(root: &Path, id: &str, key: &str) -> Result<()> {
    if marker_path(root, id, key)
        .try_exists()
        .map_err(|_| "disk")?
    {
        return Err("uncertain");
    }
    Ok(())
}

fn save_candidate(root: &Path, marker: &Path, url: &str) -> Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(root).map_err(|_| "uncertain")?;
    tmp.write_all(url.as_bytes()).map_err(|_| "uncertain")?;
    tmp.as_file().sync_all().map_err(|_| "uncertain")?;
    tmp.persist(marker).map_err(|_| "uncertain")?;
    Ok(())
}

fn send_marked(root: &Path, marker: &Path, send: impl FnOnce() -> Result<String>) -> Result<String> {
    fs::File::options()
        .create_new(true)
        .write(true)
        .open(marker)
        .and_then(|file| file.sync_all())
        .map_err(|_| "disk")?;
    let url = match send() {
        Ok(url) => public_url(&url).map_err(|_| "uncertain")?.to_string(),
        Err(
            code @ ("auth" | "url" | "settings" | "image" | "hostkey" | "fingerprint"
                | "network" | "http" | "tls" | "key" | "ppk" | "public" | "passphrase" | "secret" | "account"),
        ) => {
            release_marker(marker)?;
            return Err(code);
        }
        Err(_) => return Err("uncertain"),
    };
    save_candidate(root, marker, &url)?;
    Ok(url)
}

/// The caller holds the draft lock and has already checked the image cache.
/// The candidate remains durable until the caller commits the URL to remote state.
pub(super) fn publish_upload(
    root: &Path,
    id: &str,
    key: &str,
    bytes: &[u8],
    verify: bool,
    send: impl FnOnce() -> Result<String>,
) -> Result<String> {
    let marker = marker_path(root, id, key);
    let (url, verify) = match fs::read_to_string(&marker) {
        Ok(url) => (url, true),
        Err(e) if e.kind() == io::ErrorKind::NotFound => (send_marked(root, &marker, send)?, verify),
        Err(_) => return Err("disk"),
    };
    let parsed = public_url(&url).map_err(|_| "uncertain")?;
    if verify {
        verify_url(&parsed, bytes)?;
    }
    Ok(url)
}

pub(super) fn finish_upload(root: &Path, id: &str, key: &str) -> Result<()> {
    release_marker(&marker_path(root, id, key))
}

fn stage(
    root: &Path,
    job: ImageJob,
    get_settings: impl FnOnce() -> Result<Settings>,
    send: impl FnOnce(&Settings, &Url, &str, &str, &[u8]) -> Result<(String, Option<u64>)>,
    verify: impl Fn(&Url, &[u8]) -> Result<()>,
) -> Result<Report> {
    let id = &job.id;
    if !uuid::Uuid::parse_str(id).is_ok_and(|v| v.to_string() == *id) || job.index == 0 {
        return Err("image");
    }
    // Same per-draft lock as publish/reconcile. The marker survives an interrupted
    // upload, including a crash between transfer completion and the state write.
    let lock = fs::File::options()
        .create(true)
        .truncate(false)
        .write(true)
        .open(root.join(format!("{id}.lock")))
        .map_err(|_| "disk")?;
    lock.try_lock().map_err(|_| "busy")?;
    let mut remote = state(root, id)?;
    if remote.pending {
        return Err("pending");
    }
    let draft = crate::store::load(root, id).map_err(|_| "disk")?;
    if draft.revision != job.revision || job.source.is_empty() || !draft.html.contains(&job.source)
    {
        return Err("stale");
    }
    let (ext, mime, bytes) = part_image(root, &job.source)?;
    let settings = get_settings()?;
    let site = if settings.route == "wp" {
        validate(&settings)?
    } else {
        endpoint(&settings.site)?
    };
    if !remote.site.is_empty() && remote.site != site.as_str() {
        return Err("site");
    }
    let verify_requested = job.verify || settings.verify;
    let keys = sync::image_keys(&site, &settings, &digest(&bytes));
    let marker = marker_path(root, id, marker_key(root, id, &keys)?);
    let candidate = match fs::read_to_string(&marker) {
        Ok(url) => Some(url),
        Err(e) if e.kind() == io::ErrorKind::NotFound => None,
        Err(_) => return Err("disk"),
    };
    let report = |status, url| {
        Ok(Report {
            status,
            url: Some(url),
        })
    };
    if let Some(url) = sync::uploaded(&remote, &keys) {
        let parsed = public_url(url)?;
        if (verify_requested || job.recovery_url.is_some()) && verify(&parsed, &bytes).is_err() {
            return report("unverified", url.clone());
        }
        return report(
            if verify_requested || job.recovery_url.is_some() {
                "verified"
            } else {
                "cached"
            },
            url.clone(),
        );
    }
    let (status, url) = if let Some(raw) = job.recovery_url {
        if candidate.is_none() {
            return Err("recovery");
        }
        let parsed = public_url(&raw)?;
        verify(&parsed, &bytes)?;
        ("recovered", parsed.to_string())
    } else if let Some(raw) = candidate {
        let parsed = public_url(&raw).map_err(|_| "uncertain")?;
        if verify(&parsed, &bytes).is_err() {
            return report("verification_pending", raw);
        }
        ("verified", raw)
    } else {
        let date = advanced::now_gmt()[..10].replace('-', "");
        let name = file_name(&draft.title, &date, job.index, ext);
        let url = send_marked(root, &marker, || {
            let (url, media) = send(&settings, &site, &name, mime, &bytes)?;
            if let Some(media) = media {
                remote.media_ids.extend(keys.iter().map(|k| (k.clone(), media)));
                write_state(&root.join(format!("{id}.remote")), &remote).map_err(|_| "uncertain")?;
            }
            Ok(url)
        })?;
        if verify_requested {
            if verify(&public_url(&url)?, &bytes).is_err() {
                return report("verification_pending", url);
            }
            ("verified", url)
        } else {
            ("uploaded", url)
        }
    };
    remote.images.extend(keys.into_iter().map(|k| (k, url.clone())));
    write_state(&root.join(format!("{id}.remote")), &remote).map_err(|_| "uncertain")?;
    release_marker(&marker)?;
    report(status, url)
}

#[tauri::command]
pub async fn stage_image(dir: State<'_, crate::Directory>, mut job: ImageJob) -> Result<Value> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let account = job.account_id.clone();
        let password = job.password.clone();
        let secret = job.secret.clone();
        let passphrase = olw_upload::Secret::new(std::mem::take(&mut job.passphrase));
        let settings = || {
            let mut raw = crate::accounts::settings_for(&root, &account)?;
            raw["password"] = Value::String(password);
            raw["secret"] = Value::String(secret);
            let mut c = resolve(&root, Some(&account), raw)?;
            if c.route == "wp" {
                // Publish normalizes the unused WordPress port to 21 before hashing.
                c.port = 21;
            }
            Ok(c)
        };
        let send = |c: &Settings, site: &Url, name: &str, mime: &str, bytes: &[u8]| {
            if c.route == "wp" {
                upload_wp(c, site, name, mime, bytes)
            } else {
                transfer::upload_with_passphrase(
                    &root, Some(&account), c, name, bytes, passphrase.expose(), false,
                ).map(|url| (url, None))
            }
        };
        let started = std::time::Instant::now();
        let (id, revision, index) = (job.id.clone(), job.revision, job.index);
        let result = stage(&root, job, settings, send, verify_url);
        // Keep only the ordinal, timing and internal outcome. Never log credentials or URLs.
        let _ = super::receipt::append(&root, &id, serde_json::json!({
            "time": advanced::now_gmt(), "stage":"staging", "revision":revision, "index":index,
            "durationMs":started.elapsed().as_millis() as u64,
            "status":result.as_ref().ok().map(|r|r.status), "error":result.as_ref().err()
        }));
        serde_json::to_value(result?).map_err(|_| "disk")
    })
    .await
    .map_err(|_| "disk")?
}

#[cfg(test)]
#[path = "staging_tests.rs"]
mod tests;
