use serde::{Deserialize, Serialize};
use std::{
    io::{Read, Write},
    path::Path,
    time::Duration,
};

const VERSION: &str = env!("CARGO_PKG_VERSION");
const REPO: &str = "quicktop/OpenLiveWriterEvolution";
const TAG_PREFIX: &str = "writer-rust-v";
const REPORT: &str = "writer-rust-diagnostics.json";
const PAGE_BYTES: u64 = 8 * 1024 * 1024;

#[derive(Serialize)]
pub struct Diagnostics {
    schema: u8,
    version: &'static str,
    os: &'static str,
    architecture: &'static str,
}

#[tauri::command]
pub fn diagnostics_info() -> Diagnostics {
    Diagnostics {
        schema: 1,
        version: VERSION,
        os: std::env::consts::OS,
        architecture: std::env::consts::ARCH,
    }
}

fn save_report(folder: &Path) -> Result<(), &'static str> {
    if !folder.is_absolute() {
        return Err("path");
    }
    let mut file = tempfile::NamedTempFile::new_in(folder).map_err(|_| "disk")?;
    serde_json::to_writer_pretty(&mut file, &diagnostics_info()).map_err(|_| "disk")?;
    file.write_all(b"\n").map_err(|_| "disk")?;
    file.as_file().sync_all().map_err(|_| "disk")?;
    file.persist_noclobber(folder.join(REPORT)).map_err(|err| {
        if err.error.kind() == std::io::ErrorKind::AlreadyExists {
            "exists"
        } else {
            "disk"
        }
    })?;
    Ok(())
}

#[tauri::command]
pub async fn diagnostics_export(directory: String) -> Result<(), &'static str> {
    tauri::async_runtime::spawn_blocking(move || save_report(Path::new(&directory)))
        .await
        .map_err(|_| "disk")?
}

// Writer publishes numeric alpha, beta and rc revisions and three-part stable versions.
#[derive(Clone, Copy, PartialEq, Eq, PartialOrd, Ord)]
enum Channel {
    Alpha,
    Beta,
    Rc,
    Stable,
}

#[derive(PartialEq, Eq, PartialOrd, Ord)]
struct Version([u32; 3], Channel, u32);

fn number(value: &str) -> Option<u32> {
    if value.is_empty()
        || !value.bytes().all(|b| b.is_ascii_digit())
        || (value.len() > 1 && value.starts_with('0'))
    {
        return None;
    }
    value.parse().ok()
}

fn version(value: &str) -> Option<Version> {
    let (base, channel, rev) = match value.split_once('-') {
        Some((base, suffix)) => {
            let (channel, revision) = suffix.split_once('.')?;
            let channel = match channel {
                "alpha" => Channel::Alpha,
                "beta" => Channel::Beta,
                "rc" => Channel::Rc,
                _ => return None,
            };
            (base, channel, number(revision)?)
        }
        None => (value, Channel::Stable, 0),
    };
    let parts: Vec<_> = base.split('.').collect();
    let [major, minor, patch] = parts.as_slice() else {
        return None;
    };
    Some(Version(
        [number(major)?, number(minor)?, number(patch)?],
        channel,
        rev,
    ))
}

#[derive(Deserialize)]
struct Release {
    tag_name: String,
    draft: bool,
    prerelease: bool,
}

#[derive(Serialize)]
pub struct ReleaseCheck {
    current: &'static str,
    update: Option<String>,
}

fn eligible(release: Release, current: &Version) -> Option<(Version, String)> {
    let tag = release.tag_name.strip_prefix(TAG_PREFIX)?;
    let candidate = version(tag)?;
    if release.draft
        || release.prerelease != (candidate.1 != Channel::Stable)
        || (current.1 == Channel::Stable && candidate.1 != Channel::Stable)
        || candidate <= *current
    {
        return None;
    }
    Some((candidate, tag.to_owned()))
}

fn check_releases(
    current: &'static str,
    mut load_page: impl FnMut(u8) -> Result<Vec<Release>, &'static str>,
) -> Result<ReleaseCheck, &'static str> {
    let installed = version(current).ok_or("version")?;
    let mut newest = None;
    for page in 1..=5 {
        let releases = load_page(page)?;
        let last = releases.len() < 100;
        newest = newest
            .into_iter()
            .chain(releases.into_iter().filter_map(|r| eligible(r, &installed)))
            .max();
        if last {
            return Ok(ReleaseCheck {
                current,
                update: newest.map(|(_, value)| value),
            });
        }
    }
    // The listing was incomplete. A known update can still be reported.
    let (_, update) = newest.ok_or("incomplete")?;
    Ok(ReleaseCheck {
        current,
        update: Some(update),
    })
}

fn github_check() -> Result<ReleaseCheck, &'static str> {
    let client = reqwest::blocking::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .no_proxy()
        .timeout(Duration::from_secs(5))
        .user_agent("OpenLiveWriterEvolution-Rust-ReleaseCheck")
        .build()
        .map_err(|_| "network")?;
    check_releases(VERSION, |page| {
        let url = format!("https://api.github.com/repos/{REPO}/releases?per_page=100&page={page}");
        let response = client
            .get(url)
            .header(reqwest::header::ACCEPT, "application/vnd.github+json")
            .send()
            .map_err(|_| "network")?;
        if response.status() != reqwest::StatusCode::OK {
            return Err("network");
        }
        let mut bytes = Vec::new();
        response
            .take(PAGE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|_| "network")?;
        if bytes.len() as u64 > PAGE_BYTES {
            return Err("response");
        }
        serde_json::from_slice(&bytes).map_err(|_| "response")
    })
}

#[tauri::command]
pub async fn diagnostics_release_check() -> Result<ReleaseCheck, &'static str> {
    tauri::async_runtime::spawn_blocking(github_check)
        .await
        .map_err(|_| "network")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn export_contains_only_public_build_fields_and_never_overwrites() {
        let dir = tempfile::tempdir().unwrap();
        save_report(dir.path()).unwrap();
        let path = dir.path().join(REPORT);
        let value: serde_json::Value =
            serde_json::from_slice(&std::fs::read(&path).unwrap()).unwrap();
        assert_eq!(
            value,
            serde_json::json!({
                "schema": 1, "version": VERSION, "os": std::env::consts::OS,
                "architecture": std::env::consts::ARCH
            })
        );
        std::fs::write(&path, b"existing data").unwrap();
        assert_eq!(save_report(dir.path()), Err("exists"));
        assert_eq!(std::fs::read(&path).unwrap(), b"existing data");
    }

    #[test]
    fn treats_tag_fields_as_untrusted_and_compares_versions_numerically() {
        let releases = r#"[
          {"tag_name":"v99.1.0","draft":false,"prerelease":false},
          {"tag_name":"writer-rust-v9.0.0","draft":true,"prerelease":false},
          {"tag_name":"writer-rust-v0.4.0-alpha.12","draft":false,"prerelease":true},
          {"tag_name":"writer-rust-v0.4.0-alpha.9","draft":false,"prerelease":true},
          {"tag_name":"writer-rust-v9.0.0-alpha.1/path","draft":false,"prerelease":true},
          {"tag_name":"writer-rust-v9.0.0-alpha.1","draft":false,"prerelease":false},
          {"tag_name":"writer-rust-v0.3.0","draft":false,"prerelease":false}
        ]"#;
        let result = check_releases("0.4.0-alpha.10", |_| {
            Ok(serde_json::from_str(releases).unwrap())
        })
        .unwrap();
        assert_eq!(result.update.as_deref(), Some("0.4.0-alpha.12"));
        assert!(
            check_releases("0.4.0", |_| Ok(serde_json::from_str(releases).unwrap()))
                .unwrap()
                .update
                .is_none()
        );
        assert!(version("0.4.0").unwrap() > version("0.4.0-rc.999").unwrap());
        // An alpha user is offered the first beta, never the other way round.
        let beta = r#"[
          {"tag_name":"writer-rust-v0.4.0-alpha.999","draft":false,"prerelease":true},
          {"tag_name":"writer-rust-v0.4.0-beta.1","draft":false,"prerelease":true}
        ]"#;
        let update = |current| {
            check_releases(current, |_| Ok(serde_json::from_str(beta).unwrap()))
                .unwrap()
                .update
        };
        assert_eq!(update("0.4.0-alpha.76").as_deref(), Some("0.4.0-beta.1"));
        assert_eq!(update("0.4.0-beta.1"), None);
    }

    #[test]
    fn follows_full_fixture_page_and_propagates_failures() {
        let fixture = |tag: &str| Release {
            tag_name: tag.into(),
            draft: false,
            prerelease: false,
        };
        let result = check_releases("0.4.0", |page| {
            Ok(if page == 1 {
                (0..100).map(|_| fixture("legacy-v9.0.0")).collect()
            } else {
                vec![fixture("writer-rust-v0.5.0")]
            })
        })
        .unwrap();
        assert_eq!(result.update.as_deref(), Some("0.5.0"));
        assert_eq!(
            check_releases("0.4.0", |_| Err("network")).err(),
            Some("network")
        );
    }
}
