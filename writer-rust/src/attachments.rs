//! Immutable, content-addressed files. Never accept a filesystem path from a post.
use base64::{engine::general_purpose::STANDARD, Engine};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
};
type Result<T> = std::result::Result<T, &'static str>;
const MAX: usize = 12 * 1024 * 1024;

fn kind(bytes: &[u8]) -> Result<(&'static str, &'static str)> {
    match bytes {
        [137, 80, 78, 71, 13, 10, 26, 10, ..] => Ok(("png", "image/png")),
        [255, 216, 255, ..] => Ok(("jpg", "image/jpeg")),
        b if b.starts_with(b"GIF87a") || b.starts_with(b"GIF89a") => Ok(("gif", "image/gif")),
        b if b.starts_with(b"RIFF") && b.get(8..12) == Some(b"WEBP") => Ok(("webp", "image/webp")),
        b if b.get(4..12) == Some(b"ftypavif") => Ok(("avif", "image/avif")),
        _ => Err("image"),
    }
}
fn checked(path: &Path) -> Result<fs::Metadata> {
    let m = fs::symlink_metadata(path).map_err(|_| "disk")?;
    #[cfg(windows)]
    if std::os::windows::fs::MetadataExt::file_attributes(&m) & 0x400 != 0 {
        return Err("image");
    }
    if m.is_symlink() {
        return Err("image");
    }
    Ok(m)
}
fn directory(root: &Path) -> Result<PathBuf> {
    crate::storage::guard(root).map_err(|_| "disk")?;
    let dir = crate::storage::images(root);
    fs::create_dir_all(&dir).map_err(|_| "disk")?;
    if !checked(&dir)?.is_dir() {
        return Err("disk");
    }
    Ok(dir)
}
#[tauri::command]
pub async fn reveal_attachment(dir: tauri::State<'_, crate::Directory>, src: String) -> Result<()> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        load(&root, &src)?;
        let file = directory(&root)?.join(src.strip_prefix("attachments/").ok_or("image")?);
        #[cfg(windows)]
        std::process::Command::new("explorer.exe")
            .arg("/select,").arg(file).spawn().map_err(|_| "disk")?;
        Ok(())
    }).await.map_err(|_| "disk")?
}
fn name(b: &[u8]) -> Result<String> {
    Ok(format!("{:x}.{}", Sha256::digest(b), kind(b)?.0))
}
fn load(root: &Path, src: &str) -> Result<Vec<u8>> {
    let file = src.strip_prefix("attachments/").ok_or("image")?;
    let (stem, ext) = file.split_once('.').ok_or("image")?;
    if stem.len() != 64
        || !stem.bytes().all(|b| b.is_ascii_hexdigit())
        || !matches!(ext, "png" | "jpg" | "webp" | "gif" | "avif")
    {
        return Err("image");
    }
    let path = directory(root)?.join(file);
    let meta = checked(&path)?;
    if !meta.is_file() || meta.len() > MAX as u64 {
        return Err("image");
    }
    let mut bytes = Vec::new();
    fs::File::open(path)
        .and_then(|f| f.take(MAX as u64 + 1).read_to_end(&mut bytes))
        .map_err(|_| "disk")?;
    if bytes.len() > MAX || name(&bytes)? != file {
        return Err("image");
    }
    Ok(bytes)
}
pub fn write(root: &Path, src: &str) -> Result<String> {
    let (prefix, data) = src.split_once(',').ok_or("image")?;
    if data.len() > MAX * 4 / 3 {
        return Err("too-large");
    }
    let bytes = STANDARD.decode(data).map_err(|_| "image")?;
    if prefix != format!("data:{};base64", kind(&bytes)?.1) {
        return Err("image");
    }
    let dir = directory(root)?;
    let filename = name(&bytes)?;
    let relative = format!("attachments/{filename}");
    let path = dir.join(filename);
    if !path.exists() {
        let mut tmp = tempfile::NamedTempFile::new_in(dir).map_err(|_| "disk")?;
        tmp.write_all(&bytes)
            .and_then(|_| tmp.as_file().sync_all())
            .map_err(|_| "disk")?;
        match tmp.persist_noclobber(path) {
            Ok(_) => return Ok(relative),
            Err(e) if e.error.kind() == std::io::ErrorKind::AlreadyExists => (),
            Err(_) => return Err("disk"),
        }
    }
    load(root, &relative)?;
    Ok(relative)
}
pub fn read(root: &Path, src: &str) -> Result<String> {
    let bytes = load(root, src)?;
    Ok(format!(
        "data:{};base64,{}",
        kind(&bytes)?.1,
        STANDARD.encode(bytes)
    ))
}
#[tauri::command]
pub async fn save_attachment(
    dir: tauri::State<'_, crate::Directory>,
    src: String,
) -> Result<String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || write(&root, &src))
        .await
        .map_err(|_| "disk")?
}
#[tauri::command]
pub async fn read_attachment(
    dir: tauri::State<'_, crate::Directory>,
    src: String,
) -> Result<String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || read(&root, &src))
        .await
        .map_err(|_| "disk")?
}
#[tauri::command]
pub fn attachment_folder(dir: tauri::State<crate::Directory>) -> String {
    crate::storage::images(&dir.0).to_string_lossy().into_owned()
}
pub fn serve(
    root: &Path,
    path: &str,
    response: &mut tauri::http::Response<std::borrow::Cow<'static, [u8]>>,
) {
    if !path.starts_with("/attachments/") {
        return;
    }
    let mut builder = tauri::http::Response::builder()
        .header("X-Content-Type-Options", "nosniff")
        .header("Cache-Control", "no-store");
    *response = match load(root, &path[1..]) {
        Ok(b) => {
            builder = builder.header("Content-Type", kind(&b).unwrap().1);
            builder.body(b.into()).unwrap()
        }
        Err(_) => builder.status(404).body(Vec::new().into()).unwrap(),
    };
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn files_are_immutable_and_deduplicated() {
        let d = tempfile::tempdir().unwrap();
        let root = d.path();
        for (ext, src) in [
            ("png", "data:image/png;base64,iVBORw0KGgo="),
            ("jpg", "data:image/jpeg;base64,/9j/"),
            ("webp", "data:image/webp;base64,UklGRgAAAABXRUJQ"),
        ] {
            let rel = write(root, src).unwrap();
            assert!(rel.ends_with(ext));
            assert_eq!(rel, write(root, src).unwrap());
            assert_eq!(read(root, &rel).unwrap(), src);
            fs::write(root.join(&rel), b"corrupt").unwrap();
            assert!(read(root, &rel).is_err());
            assert!(write(root, src).is_err());
        }
        assert_eq!(fs::read_dir(root.join("attachments")).unwrap().count(), 3);
    }
    #[test]
    fn rejects_paths_and_mislabeled_images() {
        let d = tempfile::tempdir().unwrap();
        for p in [
            "../accounts.json",
            "attachments/../accounts.json",
            "attachments/C:/a.jpg",
            "file:///a.png",
        ] {
            assert!(read(d.path(), p).is_err())
        }
        assert!(write(d.path(), "data:image/jpeg;base64,iVBORw0KGgo=").is_err());
    }
}
