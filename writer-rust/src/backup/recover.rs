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
//!    If the live database became healthy again and holds drafts saved after
//!    the replacement was staged, the swap is refused so those drafts stay.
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
    /// Absent only on older requests, which used the wall clock.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    baseline: Option<Baseline>,
    /// Quarantine folder name, recorded by [`apply_pending`] before it moves
    /// anything so that an interrupted run can be undone or completed.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub quarantine: Option<String>,
}

#[derive(Serialize, Deserialize, Clone, Debug, PartialEq)]
enum Baseline {
    MissingOrDamaged,
    Healthy(String),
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
        #[cfg(test)]
        tests::quick_check_fault(root)?;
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
        problems.push("quick-check-failed".into());
        return (classify(e), problems, schema, None);
    }
    if !problems.is_empty() {
        return ("damaged", problems, schema, None);
    }
    // Confirm a missing table explicitly. A failed count could just be an I/O error.
    let table = "SELECT EXISTS(SELECT 1 FROM sqlite_master WHERE type='table' AND name='drafts' COLLATE NOCASE)";
    match c.query_row(table, [], |r| r.get::<_, bool>(0)) {
        Ok(true) => {}
        Ok(false) if schema > crate::store::SCHEMA => return ("newer", problems, schema, None),
        Ok(false) if schema == 0 => return ("missing", vec!["no-tables".into()], schema, None),
        Ok(false) => return ("damaged", vec!["drafts-table".into()], schema, None),
        Err(e) => return (classify(e), vec!["drafts-table".into()], schema, None),
    }
    let drafts = match c.query_row("SELECT count(*) FROM drafts", [], |r| r.get::<_, i64>(0)) {
        Ok(n) => n.max(0) as u64,
        Err(e) => return (classify(e), vec!["drafts-table".into()], schema, None),
    };
    if schema > crate::store::SCHEMA {
        return ("newer", problems, schema, Some(drafts));
    }
    ("ok", problems, schema, Some(drafts))
}

fn classify(e: rusqlite::Error) -> &'static str {
    match db(e) {
        "busy" => "busy",
        "integrity" => "damaged",
        _ => "unreadable",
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
    let problems = absent_pictures(root, &dest);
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
        check: Check { ok: true, drafts: d, history: h, bytes: size, problems, ..Check::default() },
    })
}

/// Pictures used by a snapshot that the current attachment folder does not
/// hold. A snapshot carries no files of its own, so `completeness` stays unset;
/// only file names are compared here, not their content.
/// 快照不含附件：只比對目前附件資料夾中是否有同名檔案。
fn absent_pictures(root: &Path, database: &Path) -> Vec<String> {
    let have: Vec<String> = fs::read_dir(crate::storage::images(root))
        .into_iter()
        .flatten()
        .flatten()
        .filter(|item| plain(&item.path()).is_ok_and(|m| m.is_file()))
        .filter_map(|item| item.file_name().to_str().map(|n| format!("attachments/{n}")))
        .collect();
    let Ok(c) = Connection::open_with_flags(database, OpenFlags::SQLITE_OPEN_READ_ONLY) else {
        return vec!["bad-image-refs:drafts".into()];
    };
    let mut out = status::missing(&c, &have.iter().map(String::as_str).collect(), &[]);
    let extra = out.len().saturating_sub(status::LISTED);
    if extra > 0 {
        out.truncate(status::LISTED);
        out.push(format!("skipped-more:{extra}"));
    }
    out
}

/// Read committed rows through SQLite, including the WAL. Missing and damaged
/// libraries have no trustworthy draft set. All other read failures stop the swap.
fn live_database(root: &Path) -> Result<Option<Connection>> {
    match diagnose(root).0 {
        "missing" | "damaged" => return Ok(None),
        "busy" => return Err("busy"),
        "newer" => return Err("version"),
        "ok" => {}
        _ => return Err("disk"),
    }
    Connection::open_with_flags(
        root.join(DATABASE),
        OpenFlags::SQLITE_OPEN_READ_ONLY | OpenFlags::SQLITE_OPEN_NO_MUTEX,
    ).map(Some).map_err(db)
}

/// One SQLite statement gives a consistent snapshot even if a save is in flight.
/// Stream only metadata in primary-key order, keeping the request constant size.
/// Timestamps are opaque values here, never compared with the system clock.
fn draft_digest(c: &Connection) -> Result<String> {
    let mut st = c.prepare("SELECT id,revision,updated FROM drafts ORDER BY id").map_err(db)?;
    let mut rows = st.query([]).map_err(db)?;
    let mut h = Sha256::new();
    while let Some(row) = rows.next().map_err(db)? {
        let id: String = row.get(0).map_err(db)?;
        h.update((id.len() as u64).to_le_bytes());
        h.update(id.as_bytes());
        h.update(row.get::<_, i64>(1).map_err(db)?.to_le_bytes());
        h.update(row.get::<_, i64>(2).map_err(db)?.to_le_bytes());
    }
    Ok(hex(&h.finalize()))
}

fn check_live_drafts(root: &Path, request: &Pending) -> Result<()> {
    let Some(c) = live_database(root)? else { return Ok(()) };
    if let Some(baseline) = &request.baseline {
        let changed = match baseline {
            Baseline::MissingOrDamaged => c
                .query_row("SELECT EXISTS(SELECT 1 FROM drafts)", [], |r| r.get(0))
                .map_err(db)?,
            Baseline::Healthy(before) => draft_digest(&c)? != *before,
        };
        return if changed { Err("newer-drafts") } else { Ok(()) };
    }
    // Legacy requests have no baseline. Keep the conservative same-ms check.
    let newest: Option<i64> = c
        .query_row("SELECT max(updated) FROM drafts", [], |r| r.get(0))
        .map_err(db)?;
    if newest.is_some_and(|updated| updated as u64 >= request.staged) {
        return Err("newer-drafts");
    }
    Ok(())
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

fn write_pending(root: &Path, request: &Pending) -> Result<()> {
    let mut tmp = tempfile::NamedTempFile::new_in(root).map_err(code)?;
    serde_json::to_writer_pretty(&mut tmp, request).map_err(|_| "disk")?;
    tmp.as_file().sync_all().map_err(code)?;
    tmp.persist(root.join(PENDING)).map_err(|_| "disk")?;
    Ok(())
}

/// Number of drafts in a restored copy that may replace the library. An empty
/// file or one without the drafts table passes `integrity_check`, so the
/// tables are required as well.
fn usable(restored: &Path) -> Result<u64> {
    if !inspect(&restored.join(DATABASE))?.0 {
        return Err("integrity");
    }
    match diagnose(restored) {
        ("ok", _, _, Some(drafts)) => Ok(drafts),
        ("newer", ..) => Err("version"),
        ("busy", ..) => Err("busy"),
        _ => Err("integrity"),
    }
}

/// Re-verifies a restored folder and records it for the next start.
pub fn stage(root: &Path, raw: &str) -> Result<Pending> {
    let _guard = BUSY.lock().map_err(|_| "busy")?;
    crate::storage::guard(root).map_err(|_| "volume")?;
    let restored = restored_drafts(root, raw)?;
    let src = restored.join(DATABASE);
    let drafts = usable(&restored)?;
    let need = plain(&src)?.len().saturating_add(MARGIN);
    if crate::store::health::disk_space(root).is_some_and(|(free, _)| free < need) {
        return Err("space");
    }
    ensure_dir(root)?;
    let baseline = match live_database(root)? {
        Some(c) => Baseline::Healthy(draft_digest(&c)?),
        None => Baseline::MissingOrDamaged,
    };
    let request = Pending {
        folder: restored.to_string_lossy().into_owned(),
        staged: now(),
        drafts,
        baseline: Some(baseline),
        quarantine: None,
    };
    write_pending(root, &request)?;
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
/// when the process stops half way: the next start then first returns the
/// original files and tries again, or only completes the copying of
/// attachments when the replacement itself had finished.
pub fn apply_pending(root: &Path) -> Result<Option<Applied>> {
    let file = root.join(PENDING);
    if !file.is_file() {
        return Ok(None);
    }
    let result = match read_pending(root) {
        Some(request) => apply(root, &request),
        None => Err("config"),
    };
    // A failed rollback may have returned the main file but not its WAL.
    if result.is_ok() || !incomplete_move(root) {
        let _ = fs::remove_file(&file);
    }
    result.map(Some)
}

/// Opening SQLite before rollback finishes can create a new database or WAL
/// in the destination and prevent the original files from being returned.
pub(crate) fn incomplete_move(root: &Path) -> bool {
    root.join(format!(".{DATABASE}.recovering")).exists()
        && read_pending(root).and_then(|r| recorded(root, &r))
            .is_some_and(|q| live_names().iter().any(|name| q.join(name).exists()))
}

/// The quarantine folder an interrupted run recorded, if it exists.
fn recorded(root: &Path, request: &Pending) -> Option<PathBuf> {
    let name = request.quarantine.as_deref()?;
    if !name.starts_with("damaged-") || !name.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-') {
        return None;
    }
    let dir = root.join(DAMAGED).join(name);
    plain(&dir).is_ok_and(|m| m.is_dir()).then_some(dir)
}

fn apply(root: &Path, request: &Pending) -> Result<Applied> {
    let incoming = root.join(format!(".{DATABASE}.recovering"));
    // 0. An earlier run stopped half way. The incoming copy disappears exactly
    //    when it becomes the live database: without it the replacement is done
    //    and must not be repeated over newer work; with it, undo first.
    if let Some(quarantine) = recorded(root, request) {
        if !incoming.exists() {
            let restored = restored_drafts(root, &request.folder)?;
            return Ok(complete(root, &restored, &quarantine, request.drafts));
        }
        if !undo(root, &quarantine) {
            return Err("disk");
        }
    }
    if incoming.exists() {
        fs::remove_file(&incoming).map_err(code)?; // ours, from an interrupted run
    }
    // A missing database is recreated on the next save. Replacing that library
    // would quarantine drafts written after the crash.
    check_live_drafts(root, request)?;
    let restored = restored_drafts(root, &request.folder)?;
    let src = restored.join(DATABASE);
    let drafts = usable(&restored)?;
    let size = plain(&src)?.len();
    if crate::store::health::disk_space(root).is_some_and(|(free, _)| free < size.saturating_add(MARGIN)) {
        return Err("space");
    }
    // 1. Bring the verified copy next to the live file under a private name.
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
    // 2. Move every live database file into a new, recorded quarantine folder.
    let suffix = Uuid::new_v4().simple().to_string();
    let name = format!("damaged-{}-{}", stamp(now()), &suffix[..6]);
    let quarantine = root.join(DAMAGED).join(&name);
    let ready = write_pending(root, &Pending { quarantine: Some(name), ..request.clone() })
        .and_then(|_| fs::create_dir_all(&quarantine).map_err(code));
    if let Err(e) = ready {
        let _ = fs::remove_file(&incoming);
        return Err(e);
    }
    let roll_back = |e: io::Error| {
        // Without the incoming copy the next start would take this run as done.
        if undo(root, &quarantine) {
            let _ = fs::remove_file(&incoming);
        }
        code(e)
    };
    for name in live_names() {
        let from = root.join(&name);
        if !from.exists() {
            continue;
        }
        if let Err(e) = fs::rename(&from, quarantine.join(&name)) {
            return Err(roll_back(e));
        }
        crash_point("moved");
    }
    // 3. Put the verified copy in place.
    if let Err(e) = fs::rename(&incoming, root.join(DATABASE)) {
        return Err(roll_back(e));
    }
    crash_point("placed");
    Ok(complete(root, &restored, &quarantine, drafts))
}

/// 4. Adds attachments and publish state the live library lacks.
fn complete(root: &Path, restored: &Path, quarantine: &Path, drafts: u64) -> Applied {
    let mut out = Applied {
        quarantine: quarantine.to_string_lossy().into_owned(),
        drafts,
        ..Applied::default()
    };
    let images = crate::storage::images(root);
    add_missing(
        &restored.join("attachments"),
        &images,
        |n| kind_of(&format!("attachments/{n}")) == Some(Kind::Attachment),
        &mut out.attachments,
        &mut out.skipped,
    );
    add_missing(restored, root, |n| kind_of(n) == Some(Kind::Remote), &mut out.files, &mut out.skipped);
    add_missing(
        &restored.join("maintenance"),
        &root.join("maintenance"),
        |n| n == "settings.json",
        &mut out.files,
        &mut out.skipped,
    );
    out
}

/// Where the tests stop the process half way (a crash or power loss).
#[cfg(not(test))]
fn crash_point(_: &str) {}
#[cfg(test)]
use tests::crash_point;

/// Moves quarantined files back after a failed or interrupted step, main file
/// first. Stops at the first problem: a WAL must never end up next to another
/// database. Returns whether the quarantine is empty again (then removed).
fn undo(root: &Path, quarantine: &Path) -> bool {
    for name in live_names() {
        let (from, to) = (quarantine.join(&name), root.join(&name));
        if from.exists() && (to.exists() || fs::rename(&from, &to).is_err()) {
            return false;
        }
    }
    fs::remove_dir(quarantine).is_ok()
}

/// Copies plain files `from/<name>` to `to/<name>` when `to` has none.
/// Never overwrites; failures are counted, not fatal. A file gets its final
/// name only when complete, so an interrupted copy is repeated.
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
            let mut output = tempfile::NamedTempFile::new_in(to)?;
            crash_point("attachment");
            io::copy(&mut input, output.as_file_mut())?;
            output.as_file().sync_all()?;
            output.persist_noclobber(&target).map(|_| ()).map_err(|e| e.error)
        });
        match copied {
            Ok(()) => *added += 1,
            Err(_) => *skipped += 1,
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
