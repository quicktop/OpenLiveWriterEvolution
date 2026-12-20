//! Local diagnostics never contain a request body, account, title, site or URL.
use super::*;
use std::io::Write;

pub fn run(root: &Path, job: Job, progress: &dyn Fn(Value)) -> Result<Value> {
    let id = job.id.clone();
    let revision = job.revision;
    let stage = std::cell::RefCell::new(String::from("start"));
    let started = std::time::Instant::now();
    let images = std::cell::Cell::new(0);
    let total = std::cell::Cell::new(0);
    let answer = publish_with(root, job, &|p| {
        *stage.borrow_mut() = p["stage"].as_str().unwrap_or("start").to_string();
        images.set(p["done"].as_u64().unwrap_or(0));
        total.set(p["total"].as_u64().unwrap_or(0));
        progress(p)
    });
    let entry = json!({"time":advanced::now_gmt(),"revision":revision,"stage":stage.into_inner(),
        "durationMs":started.elapsed().as_millis() as u64,"done":images.get(),"total":total.get(),
        "error":answer.as_ref().err(),"post":answer.as_ref().ok().and_then(|r|r["post"].as_u64()),
        "status":answer.as_ref().ok().and_then(|r|r["status"].as_str()).filter(|s|matches!(*s,"publish"|"draft"|"future"|"private"|"pending"))});
    // A failed diagnostic must never turn a successful POST into a retry.
    let _ = append(root, &id, entry);
    answer
}
fn path(root: &Path, id: &str) -> Result<std::path::PathBuf> {
    let uuid = uuid::Uuid::parse_str(id).map_err(|_| "disk")?;
    Ok(root.join(format!("{uuid}.receipts")))
}
fn read(root: &Path, id: &str) -> Result<Vec<Value>> {
    match std::fs::read(path(root, id)?) {
        Ok(data) => serde_json::from_slice(&data).map_err(|_| "disk"),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(vec![]),
        _ => Err("disk"),
    }
}
pub(super) fn append(root: &Path, id: &str, item: Value) -> Result<()> {
    crate::storage::guard(root).map_err(|_| "disk")?;
    let dest = path(root, id)?;
    let lock = File::options()
        .write(true)
        .create(true)
        .truncate(false)
        .open(dest.with_extension("receipts-lock"))
        .map_err(|_| "disk")?;
    lock.try_lock().map_err(|_| "busy")?;
    let mut log = read(root, id)?;
    log.insert(0, item);
    log.truncate(50);
    let mut tmp = tempfile::NamedTempFile::new_in(root).map_err(|_| "disk")?;
    tmp.write_all(&serde_json::to_vec(&log).map_err(|_| "disk")?)
        .map_err(|_| "disk")?;
    tmp.persist(dest).map_err(|_| "disk")?;
    Ok(())
}
#[tauri::command]
pub fn publication_log(dir: tauri::State<crate::Directory>, id: String) -> Result<Vec<Value>> {
    read(&dir.0, &id)
}
#[tauri::command]
pub fn open_publication(dir: tauri::State<crate::Directory>, id: String, link: Option<String>) -> Result<()> {
    let s = state(&dir.0, &id)?;
    let url = Url::parse(s.link.as_deref().ok_or("url")?).map_err(|_| "url")?;
    browse(publication_target(&url, link.as_deref())?)
}

fn publication_target(saved: &Url, link: Option<&str>) -> Result<Url> {
    let Some(link) = link else { return Ok(saved.clone()) };
    let target = Url::parse(link).map_err(|_| "url")?;
    if target.origin() != saved.origin() || !target.username().is_empty() || target.password().is_some() {
        return Err("url");
    }
    Ok(target)
}

#[test]
fn publication_target_stays_on_saved_origin() {
    let url = Url::parse("https://blog.test/?p=8807").unwrap();
    assert_eq!(publication_target(&url, None).unwrap(), url);
    assert_eq!(publication_target(&url, Some("https://blog.test/post/")).unwrap().path(), "/post/");
    for other in ["https://other.test/", "https://blog.test:444/", "https://x@blog.test/", "http://blog.test/"] {
        assert!(publication_target(&url, Some(other)).is_err());
    }
}
pub(super) fn browse(url: Url) -> Result<()> {
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none()
    {
        return Err("url");
    }
    launch_browser(url)
}

fn hyperlink_target(link: &str) -> Result<Url> {
    let url = Url::parse(link).map_err(|_| "url")?;
    if !matches!(url.scheme(), "http" | "https")
        || !url.username().is_empty()
        || url.password().is_some()
        || url.host_str().is_none()
    {
        return Err("url");
    }
    Ok(url)
}

#[tauri::command]
pub fn open_hyperlink(link: String) -> Result<()> {
    launch_browser(hyperlink_target(&link)?)
}

#[test]
fn hyperlink_only_opens_web_addresses() {
    for link in ["https://example.test/a#b", "http://example.test/"] {
        assert_eq!(hyperlink_target(link).unwrap().as_str(), link);
    }
    for link in ["file:///C:/test", "javascript:alert(1)", "https://a:b@example.test", "/post"] {
        assert!(hyperlink_target(link).is_err());
    }
}

fn launch_browser(url: Url) -> Result<()> {
    #[cfg(windows)]
    {
        #[link(name = "shell32")]
        extern "system" {
            fn ShellExecuteW(
                hwnd: isize,
                op: *const u16,
                file: *const u16,
                args: *const u16,
                cwd: *const u16,
                show: i32,
            ) -> isize;
        }
        let wide: Vec<_> = url.as_str().encode_utf16().chain(Some(0)).collect();
        let null = std::ptr::null();
        if unsafe { ShellExecuteW(0, null, wide.as_ptr(), null, null, 1) } > 32 {
            return Ok(());
        }
    }
    Err("url")
}
#[test]
fn bounded_history() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let id = uuid::Uuid::new_v4().to_string();
    assert!(read(root, "../test").is_err());
    for i in 0..52 {
        append(root, &id, json!(i)).unwrap();
    }
    let data = read(root, &id).unwrap();
    assert_eq!(data.len(), 50);
    assert_eq!(data[0], 51);
}
