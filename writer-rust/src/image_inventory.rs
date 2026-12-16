//! Read-only attachment metadata and upload records for the current draft.
use serde::Serialize;
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    fs,
    io::{self, Read},
    path::Path,
};

#[derive(Debug, Serialize)]
pub struct FileInfo {
    path: String,
    bytes: u64,
}

#[derive(Debug, Default, Serialize)]
pub struct Inventory {
    files: BTreeMap<String, FileInfo>,
    missing: Vec<String>,
    unused: Vec<String>,
    uploaded: BTreeMap<String, String>,
    associations: BTreeMap<String, BTreeSet<String>>,
    pending: bool,
}

fn attachment_name(name: &str) -> bool {
    let Some((hash, extension)) = name.split_once('.') else {
        return false;
    };
    hash.len() == 64
        && hash.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
        && matches!(extension, "png" | "jpg" | "webp" | "gif" | "avif")
}

fn is_link(meta: &fs::Metadata) -> bool {
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(meta) & 0x400 != 0 {
        return true;
    }
    meta.is_symlink()
}

fn scan(root: &Path, sources: &[String]) -> io::Result<Inventory> {
    let mut inventory = Inventory::default();
    let references: HashSet<_> = sources.iter().filter_map(|source| {
        let file = source.strip_prefix("attachments/")?;
        attachment_name(file).then_some(source.as_str())
    }).collect();
    let directory = crate::storage::images(root);
    match fs::symlink_metadata(&directory) {
        Ok(meta) if meta.is_dir() && !is_link(&meta) => {
            for entry in fs::read_dir(&directory)? {
                let entry = entry?;
                let name = entry.file_name();
                let Some(name) = name.to_str().filter(|name| attachment_name(name)) else {
                    continue;
                };
                let path = entry.path();
                let meta = match fs::symlink_metadata(&path) {
                    Err(error) if error.kind() == io::ErrorKind::NotFound => continue,
                    result => result?,
                };
                if meta.is_file() && !is_link(&meta) {
                    inventory.files.insert(format!("attachments/{name}"), FileInfo {
                        path: path.to_string_lossy().into_owned(),
                        bytes: meta.len(),
                    });
                }
            }
        }
        Err(error) if error.kind() == io::ErrorKind::NotFound => {}
        Err(error) => return Err(error),
        Ok(_) => return Err(io::Error::new(io::ErrorKind::InvalidData, "attachment directory")),
    }

    inventory.missing = references.into_iter()
        .filter(|source| !inventory.files.contains_key(*source))
        .map(str::to_owned)
        .collect();
    inventory.missing.sort();
    let used: HashSet<_> = sources.iter().map(String::as_str).collect();
    inventory.unused = inventory.files.keys().filter(|source| !used.contains(source.as_str())).cloned().collect();
    Ok(inventory)
}

fn public_record(url: &str) -> bool {
    reqwest::Url::parse(url).is_ok_and(|url| {
        matches!(url.scheme(), "http" | "https")
            && url.host().is_some()
            && url.username().is_empty()
            && url.password().is_none()
    })
}

fn local_uploads(
    references: &[String],
    routes: impl IntoIterator<Item = crate::network::Settings>,
    state: &crate::network::State,
) -> BTreeMap<String, BTreeSet<String>> {
    let mut associations = BTreeMap::<_, BTreeSet<_>>::new();
    for route in routes {
        let Ok(site) = crate::network::endpoint(&route.site) else { continue };
        if !state.site.is_empty() && state.site != site.as_str() {
            continue;
        }
        let port = if route.route == "wp" { 21 } else { route.port };
        for source in references {
            let Some(name) = source.strip_prefix("attachments/").filter(|name| attachment_name(name)) else {
                continue;
            };
            // Match network::sync::image_key using the content hash from the
            // canonical attachment name. This also works for missing files.
            let key = crate::network::digest(serde_json::json!([
                site.as_str(), route.route, route.host, port, route.login,
                route.folder, route.public, &name[..64]
            ]).to_string().as_bytes());
            if let Some(url) = state.images.get(&key).filter(|url| public_record(url)) {
                associations.entry(source.clone()).or_default().insert(url.clone());
            }
        }
    }
    associations
}

fn upload_records(root: &Path, id: &str, sources: &[String], references: &[String], inventory: &mut Inventory) {
    if id.len() != 36 || uuid::Uuid::parse_str(id).is_err() {
        return;
    }
    let path = root.join(format!("{id}.remote"));
    let Ok(meta) = fs::symlink_metadata(&path) else { return };
    const LIMIT: u64 = 4 * 1024 * 1024;
    if !meta.is_file() || is_link(&meta) || meta.len() > LIMIT {
        return;
    }
    let Ok(file) = fs::File::open(path) else { return };
    let Ok(state) = serde_json::from_reader::<_, crate::network::State>(file.take(LIMIT)) else { return };
    inventory.pending = state.pending;
    let urls: HashSet<_> = state.images.values().map(String::as_str).collect();
    for source in sources {
        if urls.contains(source.as_str()) && public_record(source) {
            inventory.uploaded.insert(source.clone(), source.clone());
        }
    }
    if !state.images.is_empty() && !references.is_empty() {
        let routes = crate::accounts::list(root).unwrap_or_default().into_iter()
            .filter_map(|mut account| serde_json::from_value(account["settings"].take()).ok());
        inventory.associations = local_uploads(references, routes, &state);
    }
}

#[tauri::command]
pub async fn image_inventory(
    dir: tauri::State<'_, crate::Directory>,
    id: String,
    references: Vec<String>,
    sources: Vec<String>,
) -> Result<Inventory, &'static str> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let mut inventory = scan(&root, &references).map_err(|_| "disk")?;
        upload_records(&root, &id, &sources, &references, &mut inventory);
        Ok(inventory)
    })
    .await
    .map_err(|_| "disk")?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn inventory_is_read_only_and_scoped_to_current_post() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let directory = root.join("attachments");
        assert!(scan(root, &[]).unwrap().files.is_empty());
        assert!(!directory.exists());
        fs::create_dir(&directory).unwrap();
        let present = format!("attachments/{}.png", "a".repeat(64));
        let unused = format!("attachments/{}.jpg", "b".repeat(64));
        let missing = format!("attachments/{}.webp", "c".repeat(64));
        fs::write(root.join(&present), b"image").unwrap();
        fs::write(root.join(&unused), b"other").unwrap();
        fs::write(directory.join("other.txt"), b"ignored").unwrap();
        let inventory = scan(root, &[present.clone(), missing.clone(), "attachments/../x".into()]).unwrap();
        assert_eq!(inventory.missing, [missing]);
        assert_eq!(inventory.unused, [unused]);
        assert_eq!(inventory.files[&present].bytes, 5);
        assert_eq!(fs::read_dir(directory).unwrap().count(), 3);
    }

    #[test]
    fn upload_records_require_an_exact_url() {
        let temp = tempfile::tempdir().unwrap();
        let root = temp.path();
        let id = uuid::Uuid::new_v4().to_string();
        let url = "https://example.invalid/image.png";
        let mut state = crate::network::State::default();
        state.pending = true;
        state.images.insert("route-specific-key".into(), url.into());
        fs::write(root.join(format!("{id}.remote")), serde_json::to_vec(&state).unwrap()).unwrap();
        let mut inventory = Inventory::default();
        upload_records(root, &id, &[url.into(), format!("{url}?x"), "attachments/local.png".into()], &[], &mut inventory);
        assert!(inventory.pending);
        assert_eq!(inventory.uploaded.len(), 1);
        assert_eq!(inventory.uploaded[url], url);
    }

    #[test]
    fn local_uploads_match_the_attachment_hash_and_normalized_route() {
        let bytes = b"image";
        let hash = crate::network::digest(bytes);
        let source = format!("attachments/{hash}.png");
        let url = "https://example.invalid/media/image.png";
        let route = crate::network::Settings {
            site: "https://example.invalid/blog".into(),
            route: "wp".into(),
            ..Default::default()
        };
        let mut state = crate::network::State::default();
        let key = crate::network::digest(serde_json::json!([
            "https://example.invalid/blog/", "wp", "", 21, "", "", "", hash
        ]).to_string().as_bytes());
        state.images.insert(key, url.into());
        let other = format!("attachments/{}.jpg", "f".repeat(64));
        let associations = local_uploads(&[source.clone(), other], [route], &state);
        assert_eq!(associations.len(), 1);
        assert!(associations[&source].contains(url));
    }
}
