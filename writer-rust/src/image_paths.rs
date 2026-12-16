//! Optional named export of an existing immutable attachment.
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    fs::{self, File},
    io::{self, Write},
    path::{Component, Path, PathBuf},
};

type Result<T> = std::result::Result<T, &'static str>;

fn valid_name(name: &str) -> bool {
    let first = name.split('.').next().unwrap_or("").to_ascii_uppercase();
    !name.is_empty()
        && name.encode_utf16().count() <= 80
        && name.trim() == name
        && !name.ends_with('.')
        && !name.chars().any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c))
        && !matches!(first.trim_end(), "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$")
        && !["COM", "LPT"].iter().any(|prefix| {
            first.trim_end().strip_prefix(prefix).is_some_and(|n| {
                matches!(n, "0" | "1" | "2" | "3" | "4" | "5" | "6" | "7" | "8" | "9" | "¹" | "²" | "³")
            })
        })
        && !(name.len() == 64 && name.bytes().all(|b| b.is_ascii_hexdigit()))
}

#[cfg(windows)]
fn local_drive(root: &Path) -> bool {
    use std::os::windows::ffi::OsStrExt;
    #[link(name = "kernel32")]
    extern "system" {
        fn GetDriveTypeW(root: *const u16) -> u32;
    }
    let root: Vec<_> = root.as_os_str().encode_wide().chain([0]).collect();
    // GetDriveTypeW requires a nul-terminated drive root with a trailing slash.
    matches!(unsafe { GetDriveTypeW(root.as_ptr()) }, 2 | 3 | 6)
}

fn checked_directory(path: &Path) -> Result<Vec<File>> {
    if !path.is_absolute()
        || path.as_os_str().to_string_lossy().split(['/', '\\']).any(|p| matches!(p, "." | ".."))
    {
        return Err("invalid-directory");
    }
    #[cfg(windows)]
    if !matches!(path.components().next(), Some(Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_)))
    {
        return Err("invalid-directory");
    }
    let mut current = PathBuf::new();
    #[cfg(windows)]
    let mut handles = Vec::new();
    #[cfg(not(windows))]
    let handles = Vec::new();
    for part in path.components() {
        match part {
            Component::Prefix(_) => {
                current.push(part);
                continue;
            }
            Component::RootDir => {
                current.push(part);
                #[cfg(windows)]
                if !local_drive(&current) {
                    return Err("invalid-directory");
                }
            }
            Component::Normal(name) => {
                let name = name.to_str().ok_or("invalid-directory")?;
                if name.ends_with(['.', ' ']) || name.chars().any(|c| c.is_control() || r#"<>:"/\|?*"#.contains(c)) {
                    return Err("invalid-directory");
                }
                current.push(part);
            }
            _ => return Err("invalid-directory"),
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
            // Inspect the directory itself and prevent replacement while resolving descendants.
            let handle = fs::OpenOptions::new()
                .access_mode(0)
                .share_mode(1)
                .custom_flags(0x02000000 | 0x00200000)
                .open(&current)
                .map_err(|_| "invalid-directory")?;
            let meta = handle.metadata().map_err(|_| "invalid-directory")?;
            if !meta.is_dir() || meta.file_attributes() & 0x400 != 0 {
                return Err("invalid-directory");
            }
            handles.push(handle);
        }
        #[cfg(not(windows))]
        if !fs::symlink_metadata(&current).is_ok_and(|meta| meta.is_dir()) {
            return Err("invalid-directory");
        }
    }
    Ok(handles)
}

fn export(root: &Path, src: &str, directory: &Path, name: &str) -> Result<PathBuf> {
    if !valid_name(name) {
        return Err("invalid-name");
    }
    let _handles = checked_directory(directory)?;
    let image = crate::attachments::read(root, src)?;
    let (_, encoded) = image.split_once(',').ok_or("image")?;
    let bytes = STANDARD.decode(encoded).map_err(|_| "image")?;
    let (_, extension) = src.rsplit_once('.').ok_or("image")?;
    let mut temp = tempfile::NamedTempFile::new_in(directory).map_err(|_| "disk")?;
    temp.write_all(&bytes)
        .and_then(|_| temp.as_file().sync_all())
        .map_err(|_| "disk")?;
    for suffix in 1..=1000 {
        let filename = if name.contains("{seq}") {
            format!("{}.{}", name.replace("{seq}", &format!("{suffix:03}")), extension)
        } else if suffix == 1 {
            format!("{name}.{extension}")
        } else {
            format!("{name}-{suffix}.{extension}")
        };
        let destination = directory.join(filename);
        match temp.persist_noclobber(&destination) {
            Ok(_) => return Ok(destination),
            Err(err) if err.error.kind() == io::ErrorKind::AlreadyExists => temp = err.file,
            Err(_) => return Err("disk"),
        }
    }
    Err("name-exhausted")
}

#[tauri::command]
pub async fn export_named_attachment(
    dir: tauri::State<'_, crate::Directory>,
    src: String,
    directory: String,
    name: String,
) -> Result<String> {
    let root = dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || {
        export(&root, &src, Path::new(&directory), &name)
            .map(|path| path.to_string_lossy().into_owned())
    })
    .await
    .map_err(|_| "disk")?
}

/// Export independent copies. Canonical attachments stay in place for history.
fn post_images(root: &Path, directory: &Path, id: &str, images: &[String], name: &str) -> Result<usize> {
    if !uuid::Uuid::parse_str(id).is_ok_and(|u| u.to_string() == id)
        || images.is_empty() || images.len() > 500 || !valid_name(name) {
        return Err("invalid-name");
    }
    let _base = checked_directory(directory)?;
    let dest = directory.join(id);
    match fs::create_dir(&dest) {
        Ok(_) => {},
        Err(e) if e.kind()==io::ErrorKind::AlreadyExists => {},
        Err(_) => return Err("disk"),
    }
    let mut written = 0;
    for (index, src) in images.iter().enumerate() {
        let stem = if name.contains("{seq}") {
            name.replace("{seq}", &format!("{:03}",index+1))
        } else {format!("{name}-{:03}", index+1)};
        export(root, src, &dest, &stem)?;
        written+=1;
    }
    Ok(written)
}

#[tauri::command]
pub async fn export_post_images(dir: tauri::State<'_, crate::Directory>, id:String,
    directory:String, images:Vec<String>, name:String) -> Result<usize> {
    let root=dir.0.clone();
    tauri::async_runtime::spawn_blocking(move || post_images(&root,Path::new(&directory),&id,&images,&name))
        .await.map_err(|_|"disk")?
}

#[cfg(test)]
mod tests {
    use super::*;
    const PNG: &str = "data:image/png;base64,iVBORw0KGgo=";

    #[test]
    fn per_post_isolated() {
        let root=tempfile::tempdir().unwrap();
        let target=tempfile::tempdir().unwrap();
        let data=vec![crate::attachments::write(root.path(),PNG).unwrap()];
        for seq in ["photo-001.png", "photo-002.png"] {
            assert_eq!(export(root.path(), &data[0], target.path(), "photo-{seq}").unwrap(), target.path().join(seq));
        }
        let id=uuid::Uuid::new_v4().to_string();
        assert!(post_images(root.path(),target.path(),"../x",&data,"img").is_err());
        for _ in 0..2 { assert_eq!(post_images(root.path(),target.path(),&id,&data,"img"),Ok(1)); }
        assert!(target.path().join(&id).join("img-001-2.png").is_file());
    }

    #[test]
    fn exports_a_copy_and_never_clobbers() {
        let root = tempfile::tempdir().unwrap();
        let out = tempfile::tempdir().unwrap();
        let src = crate::attachments::write(root.path(), PNG).unwrap();
        let first = out.path().join("剪貼簿.png");
        fs::write(&first, b"existing").unwrap();
        let path = export(root.path(), &src, out.path(), "剪貼簿").unwrap();
        assert_eq!(path, out.path().join("剪貼簿-2.png"));
        assert_eq!(fs::read(&first).unwrap(), b"existing");
        assert_eq!(fs::read(path).unwrap(), fs::read(root.path().join(&src)).unwrap());
        assert_eq!(crate::attachments::read(root.path(), &src).unwrap(), PNG);
    }

    #[test]
    fn rejects_unsafe_paths_and_names() {
        let root = tempfile::tempdir().unwrap();
        let src = crate::attachments::write(root.path(), PNG).unwrap();
        for name in ["", "../escape", "foo:bar", "CON.txt", "COM¹", "tail.", " leading"] {
            assert!(export(root.path(), &src, root.path(), name).is_err());
        }
        for path in [PathBuf::from("relative"), root.path().join(".."), root.path().join("missing")] {
            assert!(export(root.path(), &src, &path, "image").is_err());
        }
        assert!(export(root.path(), "../other.png", root.path(), "image").is_err());
    }
}
