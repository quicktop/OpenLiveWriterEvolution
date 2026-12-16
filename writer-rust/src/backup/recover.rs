//! Alpha 43 #7: damaged database recovery wizard (back end).
//!
//! Everything here works without ever opening the live library through the
//! store, so it keeps working when `drafts.sqlite` is damaged, missing or was
//! written by a newer build:
//!
//! 1. `recovery_status` diagnoses the live file read-only (`quick_check`) and
//!    lists every restore source: backups, retired backups, pre-upgrade
//!    snapshots and earlier restores.
//! 2. Archives are restored with the existing `backup_restore` (always into a
//!    new folder under `Restored/`); snapshots with `recovery_snapshot_restore`.
//! 3. `recovery_stage` checks a restored folder again and records the request
//!    in `<drafts>/recovery.pending`.
//! 4. On the next start, before anything opens the database and under the
//!    exclusive storage lock, `apply_pending` copies the restored database in.
//!    The damaged files are *moved* to `<drafts>/Damaged/damaged-<time>/`,
//!    never deleted; attachments and publish state from the restored copy are
//!    added only where the live library has no file of that name.
//!
//! 損毀資料庫復原精靈：全程不經由 store 開啟目前資料庫，損毀時仍可使用。
//! 選擇備份或升級前快照 → 還原到新資料夾並驗證 → 排定替換 → 下次啟動時套用；
//! 損毀檔案一律移到 Damaged 資料夾保存，不刪除；附件與發佈狀態只補不覆寫。
use super::*;
use crate::store::snapshot;

/// Request file inside the drafts root (not `*.json`: the store would try to
/// import it as a legacy draft).
pub const PENDING: &str = "recovery.pending";
/// Quarantine folder inside the drafts root.
pub const DAMAGED: &str = "Damaged";

/// Diagnosis of the live database plus every restore source.
#[derive(Serialize, Clone, Debug)]
pub struct Status {
    /// `ok`, `damaged`, `missing`, `newer`, `busy` or `unreadable`.
    pub database: &'static str,
    pub problems: Vec<String>,
    pub schema: i64,
    pub drafts: Option<u64>,
    pub folder: String,
    pub archives: Vec<Info>,
    pub retired: Vec<Info>,
    pub snapshots: Vec<snapshot::Snapshot>,
    pub restored: Vec<RestoredInfo>,
    pub pending: Option<Pending>,
}

/// A staged replacement, applied on the next start.
#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
pub struct Pending {
    /// The restored `Drafts` folder (under `<data>/Restored/restore-*`).
    pub folder: String,
    pub staged: u64,
    pub drafts: u64,
}

/// Outcome of [`apply_pending`].
#[derive(Serialize, Clone, Debug, Default)]
pub struct Applied {
    /// Folder that now holds the replaced (damaged) files.
    pub quarantine: String,
    pub drafts: u64,
    pub attachments: u64,
    pub files: u64,
    /// Files that could not be copied (the database itself is in place).
    pub skipped: u64,
}

// ---- diagnosis -----------------------------------------------------------------------------

/// `(database, problems, schema, drafts)` without modifying anything.
pub fn diagnose(root: &Path) -> (&'static str, Vec<String>, i64, Option<u64>) {
    let path = root.join(DATABASE);
    match fs::symlink_metadata(&path) {
        Err(e) if e.kind() == io::ErrorKind::NotFound => return ("missing", Vec::new(), 0, None),
        Err(_) => return ("unreadable", Vec::new(), 0, None),
        Ok(m) if !m.is_file() || m.file_type().is_symlink() => return ("damaged", vec!["not-a-file".into()], 0, None),
        Ok(m) if m.len() == 0 => return ("missing", vec!["empty".into()], 0, None),
        Ok(_) => {}
    }
    let c = match Connection::open_with_flags(&path, OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX) {
        Ok(c) => c,
        Err(e) => return (classify(e), Vec::new(), 0, None),
    };
    let _ = c.busy_timeout(std::time::Duration::from_secs(5));
    let schema: i64 = match c.query_row("PRAGMA user_version", [], |r| r.get(0)) {
        Ok(v) => v,
        Err(e) => return (classify(e), vec!["header".into()], 0, None),
    };
    let mut problems = Vec::new();
    let quick = (|| -> rusqlite::Result<()> {
        let mut st = c.prepare("PRAGMA quick_check(20)")?;
        let rows = st.query_map([], |r| r.get::<_, String>(0))?;
        for r in rows {
            let r = r?;
            if r != "ok" {
                problems.push(r);
            }
        }
        Ok(())
    })();
    if let Err(e) = quick {
        let kind = classify(e);
        if kind == "busy" {
            return ("busy", problems, schema, None);
        }
        problems.push("quick-check-failed".into());
        return ("damaged", problems, schema, None);
    }
    if !problems.is_empty() {
        return ("damaged", problems, schema, None);
    }
    let drafts = match c.query_row("SELECT count(*) FROM drafts", [], |r| r.get::<_, i64>(0)) {
        Ok(n) => n.max(0) as u64,
        Err(e) => {
            return match classify(e) {
                "busy" => ("busy", problems, schema, None),
                _ if schema == 0 => ("missing", vec!["no-tables".into()], schema, None),
                _ => ("damaged", vec!["drafts-table".into()], schema, None),
            }
        }
    };
    if schema > crate::store::SCHEMA {
        return ("newer", problems, schema, Some(drafts));
    }
    ("ok", problems, schema, Some(drafts))
}

fn classify(e: rusqlite::Error) -> &'static str {
    match db(e) {
        "busy" => "busy",
        "missing" => "unreadable",
        _ => "damaged",
    }
}

pub fn status(root: &Path) -> Result<Status> {
    let (database, problems, schema, drafts) = diagnose(root);
    Ok(Status {
        database,
        problems,
        schema,
        drafts,
        folder: folder(root)?.to_string_lossy().into_owned(),
        archives: list(root).unwrap_or_default(),
        retired: retired_folder(root).and_then(|d| list_in(&d)).unwrap_or_default(),
        snapshots: snapshot::list(root),
        restored: restored_list(root).unwrap_or_default(),
        pending: read_pending(root),
    })
}

// ---- restore sources -----------------------------------------------------------------------

/// Copies a pre-upgrade snapshot into a new `Restored/restore-*` folder with
/// the SQLite backup API and integrity-checks the copy.
pub fn restore_snapshot(root: &Path, name: &str) -> Result<Restored> {
    let _guard = BUSY.lock().map_err(|_| "busy")?;
    if !snapshot::valid_name(name) {
        return Err("path");
    }
    let src = snapshot::folder(root).join(name);
    let size = plain(&src)?.len();
    let parent = restored_folder(root)?;
    ensure_dir(&parent)?;
    if crate::store::health::disk_space(&parent).is_some_and(|(free, _)| free < size.saturating_add(MARGIN)) {
        return Err("space");
    }
    let work = tempfile::Builder::new().prefix(".restoring-").tempdir_in(&parent).map_err(code)?;
    let drafts = work.path().join("Drafts");
    fs::create_dir(&drafts).map_err(code)?;
    let dest = drafts.join(DATABASE);
    {
        let c = Connection::open_with_flags(&src, OpenFlags::SQLITE_OPEN_READ_ONLY).map_err(db)?;
        c.backup("main", &dest, None).map_err(db)?;
    }
    {
        let c = Connection::open(&dest).map_err(db)?;
        c.pragma_update(None, "journal_mode", "DELETE").map_err(db)?;
    }
    let (ok, d, h) = inspect(&dest)?;
    if !ok {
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
    Ok(Restored {
        folder: target.join("Drafts").to_string_lossy().into_owned(),
        check: Check { ok: true, drafts: d, history: h, bytes: size, ..Check::default() },
    })
}

/// A restored `Drafts` folder of this library: exactly
/// `<data>/Restored/restore-*/Drafts` holding a plain database file.
fn restored_drafts(root: &Path, raw: &str) -> Result<PathBuf> {
    let p = user_path(raw)?;
    let parent = restored_folder(root)?;
    let item = p.parent().ok_or("path")?;
    let name = item.file_name().and_then(|n| n.to_str()).ok_or("path")?;
    if p.file_name().and_then(|n| n.to_str()) != Some("Drafts")
        || item.parent() != Some(parent.as_path())
        || !name.starts_with("restore-")
        || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')
    {
        return Err("path");
    }
    if !plain(item)?.is_dir() || !plain(&p)?.is_dir() || !plain(&p.join(DATABASE))?.is_file() {
        return Err("path");
    }
    Ok(p)
}

// ---- staging -------------------------------------------------------------------------------

fn read_pending(root: &Path) -> Option<Pending> {
    let text = fs::read(root.join(PENDING)).ok()?;
    serde_json::from_slice(&text).ok()
}

/// Whether a staged recovery waits for the next start.
pub fn pending(root: &Path) -> bool {
    root.join(PENDING).is_file()
}

/// Re-verifies a restored folder and records it for the next start.
pub fn stage(root: &Path, raw: &str) -> Result<Pending> {
    let _guard = BUSY.lock().map_err(|_| "busy")?;
    crate::storage::guard(root).map_err(|_| "volume")?;
    let restored = restored_drafts(root, raw)?;
    let src = restored.join(DATABASE);
    let (ok, drafts, _) = inspect(&src)?;
    if !ok {
        return Err("integrity");
    }
    let need = plain(&src)?.len().saturating_add(MARGIN);
    if crate::store::health::disk_space(root).is_some_and(|(free, _)| free < need) {
        return Err("space");
    }
    ensure_dir(root)?;
    let request = Pending { folder: restored.to_string_lossy().into_owned(), staged: now(), drafts };
    let mut tmp = tempfile::NamedTempFile::new_in(root).map_err(code)?;
    serde_json::to_writer_pretty(&mut tmp, &request).map_err(|_| "disk")?;
    tmp.as_file().sync_all().map_err(code)?;
    tmp.persist(root.join(PENDING)).map_err(|_| "disk")?;
    Ok(request)
}

pub fn cancel(root: &Path) -> Result<()> {
    match fs::remove_file(root.join(PENDING)) {
        Err(e) if e.kind() != io::ErrorKind::NotFound => Err(code(e)),
        _ => Ok(()),
    }
}

// ---- applying (storage boot only) ----------------------------------------------------------

/// Live database file names moved to the quarantine, main file first.
fn live_names() -> [String; 4] {
    [
        DATABASE.to_owned(),
        format!("{DATABASE}-wal"),
        format!("{DATABASE}-shm"),
        format!("{DATABASE}-journal"),
    ]
}

/// Applies the staged recovery. Called by `storage` at start, before any
/// database connection exists, with the exclusive storage lock held. The
/// request is consumed whether it succeeds or not (no start-up loops), except
/// when the process stops half way, in which case the next start redoes it.
pub fn apply_pending(root: &Path) -> Result<Option<Applied>> {
    let file = root.join(PENDING);
    if !file.is_file() {
        return Ok(None);
    }
    let result = match read_pending(root) {
        Some(request) => apply(root, &request),
        None => Err("config"),
    };
    let _ = fs::remove_file(&file);
    result.map(Some)
}

fn apply(root: &Path, request: &Pending) -> Result<Applied> {
    let restored = restored_drafts(root, &request.folder)?;
    let src = restored.join(DATABASE);
    let (ok, drafts, _) = inspect(&src)?;
    if !ok {
        return Err("integrity");
    }
    let size = plain(&src)?.len();
    if crate::store::health::disk_space(root).is_some_and(|(free, _)| free < size.saturating_add(MARGIN)) {
        return Err("space");
    }
    // 1. Bring the verified copy next to the live file under a private name.
    let incoming = root.join(format!(".{DATABASE}.recovering"));
    if incoming.exists() {
        fs::remove_file(&incoming).map_err(code)?; // ours, from an interrupted run
    }
    let copied = (|| -> Result<()> {
        if fs::copy(&src, &incoming).map_err(code)? != size {
            return Err("disk");
        }
        File::options().write(true).open(&incoming).and_then(|f| f.sync_all()).map_err(code)?;
        let (ok, n, _) = inspect(&incoming)?;
        if !ok || n != drafts {
            return Err("integrity");
        }
        Ok(())
    })();
    if let Err(e) = copied {
        let _ = fs::remove_file(&incoming);
        return Err(e);
    }
    // 2. Move every live database file into a new quarantine folder.
    let suffix = Uuid::new_v4().simple().to_string();
    let quarantine = root.join(DAMAGED).join(format!("damaged-{}-{}", stamp(now()), &suffix[..6]));
    if let Err(e) = fs::create_dir_all(&quarantine) {
        let _ = fs::remove_file(&incoming);
        return Err(code(e));
    }
    let mut moved: Vec<String> = Vec::new();
    for name in live_names() {
        let from = root.join(&name);
        if !from.exists() {
            continue;
        }
        if let Err(e) = fs::rename(&from, quarantine.join(&name)) {
            undo(root, &quarantine, &moved);
            let _ = fs::remove_file(&incoming);
            return Err(code(e));
        }
        moved.push(name);
    }
    // 3. Put the verified copy in place.
    if let Err(e) = fs::rename(&incoming, root.join(DATABASE)) {
        undo(root, &quarantine, &moved);
        let _ = fs::remove_file(&incoming);
        return Err(code(e));
    }
    let mut out = Applied {
        quarantine: quarantine.to_string_lossy().into_owned(),
        drafts,
        ..Applied::default()
    };
    // 4. Add attachments and publish state the live library lacks.
    let images = crate::storage::images(root);
    add_missing(
        &restored.join("attachments"),
        &images,
        |n| kind_of(&format!("attachments/{n}")) == Some(Kind::Attachment),
        &mut out.attachments,
        &mut out.skipped,
    );
    add_missing(&restored, root, |n| kind_of(n) == Some(Kind::Remote), &mut out.files, &mut out.skipped);
    add_missing(
        &restored.join("maintenance"),
        &root.join("maintenance"),
        |n| n == "settings.json",
        &mut out.files,
        &mut out.skipped,
    );
    Ok(out)
}

/// Moves quarantined files back after a failed step.
fn undo(root: &Path, quarantine: &Path, moved: &[String]) {
    for name in moved {
        let _ = fs::rename(quarantine.join(name), root.join(name));
    }
}

/// Copies plain files `from/<name>` to `to/<name>` when `to` has none.
/// Never overwrites; failures are counted, not fatal.
fn add_missing(from: &Path, to: &Path, wanted: impl Fn(&str) -> bool, added: &mut u64, skipped: &mut u64) {
    let Ok(items) = fs::read_dir(from) else { return };
    for item in items.flatten() {
        let Some(name) = item.file_name().to_str().map(str::to_owned) else { continue };
        if !wanted(&name) || !plain(&item.path()).is_ok_and(|m| m.is_file()) {
            continue;
        }
        let target = to.join(&name);
        if target.exists() {
            continue;
        }
        let copied = fs::create_dir_all(to).and_then(|_| {
            let mut input = File::open(item.path())?;
            let mut output = File::create_new(&target)?;
            io::copy(&mut input, &mut output)?;
            output.sync_all()
        });
        match copied {
            Ok(()) => *added += 1,
            Err(_) => {
                let _ = fs::remove_file(&target);
                *skipped += 1
            }
        }
    }
}

// ---- Tauri commands ------------------------------------------------------------------------

/// `invoke('recovery_status')` → `Status`. Never opens the library for writing.
#[tauri::command]
pub async fn recovery_status(dir: tauri::State<'_, crate::Directory>) -> Result<Status> {
    let root = dir.0.clone();
    blocking(move || status(&root)).await
}

/// `invoke('recovery_snapshot_restore', {name})` → `Restored`.
#[tauri::command]
pub async fn recovery_snapshot_restore(dir: tauri::State<'_, crate::Directory>, name: String) -> Result<Restored> {
    let root = dir.0.clone();
    blocking(move || restore_snapshot(&root, &name)).await
}

/// `invoke('recovery_stage', {folder})` → `Pending` (applied on next start).
#[tauri::command]
pub async fn recovery_stage(dir: tauri::State<'_, crate::Directory>, folder: String) -> Result<Pending> {
    let root = dir.0.clone();
    blocking(move || stage(&root, &folder)).await
}

/// `invoke('recovery_cancel')` removes a staged request.
#[tauri::command]
pub async fn recovery_cancel(dir: tauri::State<'_, crate::Directory>) -> Result<()> {
    let root = dir.0.clone();
    blocking(move || cancel(&root)).await
}

#[cfg(test)]
#[path = "recover_tests.rs"]
mod tests;
