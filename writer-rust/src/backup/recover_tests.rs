//! Alpha 43 #7: recovery wizard tests with damaged, missing and garbage
//! databases, failure mid-apply and a 10 000 article library. Synthetic data
//! in temporary folders only.
//! 復原精靈測試：損毀、遺失、非資料庫檔、套用中途失敗與一萬篇文章；全部暫存目錄。
use super::*;
use crate::store;
use rusqlite::params;

fn sha(b: &[u8]) -> String {
    hex(&Sha256::digest(b))
}

fn draft(title: &str) -> store::Draft {
    store::Draft { id: String::new(), title: title.into(), html: format!("<p>{title}</p>"), revision: 0, updated: 0 }
}

/// `<tmp>/Data/Drafts` with `n` saved drafts, one attachment and publish state.
fn library(n: usize) -> (tempfile::TempDir, PathBuf, String) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Data").join("Drafts");
    fs::create_dir_all(root.join("attachments")).unwrap();
    let mut first = String::new();
    for i in 0..n {
        let d = store::save(&root, draft(&format!("文章 {i}"))).unwrap();
        if i == 0 {
            first = d.id.clone();
        }
    }
    let png = [137u8, 80, 78, 71, 13, 10, 26, 10, 9, 9, 9];
    fs::write(root.join("attachments").join(format!("{}.png", sha(&png))), png).unwrap();
    fs::write(root.join(format!("{first}.remote")), b"{\"post\":\"1\"}").unwrap();
    (tmp, root, first)
}

/// Closes the WAL into the main file so byte-level damage is deterministic.
fn settle(root: &Path) {
    let c = Connection::open(root.join(DATABASE)).unwrap();
    c.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
}

/// Disk failure fixture: overwrites pages 2-3 with a pattern.
fn damage(root: &Path) -> Vec<u8> {
    settle(root);
    let path = root.join(DATABASE);
    let mut bytes = fs::read(&path).unwrap();
    let page = 4096.min(bytes.len() / 4);
    for b in &mut bytes[page..page * 3] {
        *b = 0x5A;
    }
    fs::write(&path, &bytes).unwrap();
    bytes
}

fn backup_now(root: &Path) -> PathBuf {
    let info = create(root, None, None, false).unwrap();
    PathBuf::from(info.path)
}

fn drafts_in(root: &Path) -> i64 {
    Connection::open_with_flags(root.join(DATABASE), OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap()
        .query_row("SELECT count(*) FROM drafts", [], |r| r.get(0))
        .unwrap()
}

#[test]
fn healthy_library_is_ok() {
    let (_tmp, root, _) = library(3);
    let (state, problems, schema, drafts) = diagnose(&root);
    assert_eq!(state, "ok", "{problems:?}");
    assert_eq!(schema, store::SCHEMA);
    assert_eq!(drafts, Some(3));
}

#[test]
fn damaged_library_is_recovered_from_a_backup_without_losing_anything() {
    let (_tmp, root, first) = library(12);
    let archive = backup_now(&root);
    // Work after the backup: a new attachment and newer publish state.
    let later = [1u8, 2, 3, 4];
    let later_name = format!("{}.png", sha(&later));
    fs::write(root.join("attachments").join(&later_name), later).unwrap();
    fs::write(root.join(format!("{first}.remote")), b"{\"post\":\"2\"}").unwrap();
    let damaged = damage(&root);

    // The wizard sees the damage and the backup, without opening the store.
    let s = status(&root).unwrap();
    assert_eq!(s.database, "damaged");
    assert_eq!(s.archives.len(), 1);
    assert!(s.pending.is_none());
    assert_eq!(fs::read(root.join(DATABASE)).unwrap(), damaged, "diagnosis is read-only");

    // Independent restore into a new folder, then stage and apply.
    let restored = restore(&root, &archive, None).unwrap();
    assert!(restored.check.ok);
    let p = stage(&root, &restored.folder).unwrap();
    assert_eq!(p.drafts, 12);
    assert!(pending(&root));
    assert_eq!(status(&root).unwrap().pending, Some(p));

    let done = apply_pending(&root).unwrap().unwrap();
    assert!(!pending(&root), "request consumed");
    assert_eq!(done.drafts, 12);
    assert_eq!(diagnose(&root).0, "ok");
    assert_eq!(store::list(&root).unwrap().drafts.len(), 12);

    // The damaged file is kept, byte for byte, in the quarantine.
    let q = Path::new(&done.quarantine);
    assert!(q.starts_with(root.join(DAMAGED)));
    assert_eq!(fs::read(q.join(DATABASE)).unwrap(), damaged);
    // Newer live files are never overwritten by the older backup.
    assert_eq!(fs::read(root.join(format!("{first}.remote"))).unwrap(), b"{\"post\":\"2\"}");
    assert!(root.join("attachments").join(&later_name).is_file());
    assert_eq!(done.skipped, 0);
}

#[test]
fn missing_database_restores_attachments_and_state() {
    let (_tmp, root, first) = library(4);
    let archive = backup_now(&root);
    for name in live_names() {
        let _ = fs::remove_file(root.join(name));
    }
    fs::remove_dir_all(root.join("attachments")).unwrap();
    fs::remove_file(root.join(format!("{first}.remote"))).unwrap();
    assert_eq!(diagnose(&root).0, "missing");

    let restored = restore(&root, &archive, None).unwrap();
    stage(&root, &restored.folder).unwrap();
    let done = apply_pending(&root).unwrap().unwrap();
    assert_eq!(drafts_in(&root), 4);
    assert_eq!(done.attachments, 1);
    assert!(done.files >= 1);
    assert!(root.join(format!("{first}.remote")).is_file());
}

#[test]
fn garbage_header_is_damaged() {
    let (_tmp, root, _) = library(2);
    settle(&root);
    let path = root.join(DATABASE);
    let mut bytes = fs::read(&path).unwrap();
    bytes[..16].copy_from_slice(b"not a database!!");
    fs::write(&path, &bytes).unwrap();
    assert_eq!(diagnose(&root).0, "damaged");
    assert!(store::list(&root).is_err());
}

#[test]
fn stage_only_accepts_verified_restores_of_this_library() {
    let (tmp, root, _) = library(2);
    let archive = backup_now(&root);
    // Outside Restored/, relative, traversal and wrong shapes are refused.
    for bad in [
        root.to_string_lossy().into_owned(),
        "Drafts".to_owned(),
        tmp.path().join("Data").join("Restored").join("..").join("Drafts").to_string_lossy().into_owned(),
        tmp.path().join("Data").join("Restored").join("other").join("Drafts").to_string_lossy().into_owned(),
    ] {
        assert!(stage(&root, &bad).is_err(), "{bad}");
    }
    let restored = restore(&root, &archive, None).unwrap();
    // A restored copy that became damaged is refused.
    damage(Path::new(&restored.folder));
    assert!(stage(&root, &restored.folder).is_err());
    assert!(!pending(&root));
}

/// Disk failure fixture: the restored copy is damaged after staging. Nothing
/// live may change, the request is consumed and the error reported.
#[test]
fn failed_apply_leaves_the_live_library_untouched() {
    let (_tmp, root, _) = library(3);
    let archive = backup_now(&root);
    let live = damage(&root);
    let restored = restore(&root, &archive, None).unwrap();
    stage(&root, &restored.folder).unwrap();
    damage(Path::new(&restored.folder));
    assert!(apply_pending(&root).is_err());
    assert!(!pending(&root), "no start-up loop");
    assert_eq!(fs::read(root.join(DATABASE)).unwrap(), live);
    assert!(!root.join(format!(".{DATABASE}.recovering")).exists());
    assert!(!root.join(DAMAGED).exists());
}

/// Disk failure fixture: the quarantine folder cannot be created half way
/// through applying. The live files stay where they are.
#[test]
fn quarantine_failure_rolls_back() {
    let (_tmp, root, _) = library(3);
    let archive = backup_now(&root);
    let live = damage(&root);
    let restored = restore(&root, &archive, None).unwrap();
    stage(&root, &restored.folder).unwrap();
    fs::write(root.join(DAMAGED), b"a file where the folder should be").unwrap();
    assert!(apply_pending(&root).is_err());
    assert!(!pending(&root));
    assert_eq!(fs::read(root.join(DATABASE)).unwrap(), live);
    assert!(!root.join(format!(".{DATABASE}.recovering")).exists());
}

#[test]
fn cancel_removes_the_request() {
    let (_tmp, root, _) = library(1);
    let archive = backup_now(&root);
    let restored = restore(&root, &archive, None).unwrap();
    stage(&root, &restored.folder).unwrap();
    cancel(&root).unwrap();
    assert!(!pending(&root));
    cancel(&root).unwrap();
    assert_eq!(apply_pending(&root).unwrap().map(|a| a.drafts), None);
}

/// Schema 1 fixture (as the previous build wrote it), bulk filled.
fn schema_one(root: &Path, n: usize) {
    fs::create_dir_all(root).unwrap();
    let mut c = Connection::open(root.join(DATABASE)).unwrap();
    c.execute_batch(
        "CREATE TABLE drafts(id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, html TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK(revision>0), updated INTEGER NOT NULL);
         CREATE TABLE history(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL,
            revision INTEGER NOT NULL, title TEXT NOT NULL, html TEXT NOT NULL,
            updated INTEGER NOT NULL, hash TEXT NOT NULL, origin TEXT NOT NULL,
            stored INTEGER NOT NULL, UNIQUE(id,hash));
         CREATE INDEX history_by_id ON history(id,revision);
         CREATE TABLE imports(name TEXT PRIMARY KEY NOT NULL, length INTEGER NOT NULL,
            modified INTEGER NOT NULL, outcome TEXT NOT NULL);
         PRAGMA user_version=1;",
    )
    .unwrap();
    let tx = c.transaction().unwrap();
    for i in 0..n {
        let id = Uuid::new_v4().to_string();
        let html = format!("<p>第 {i} 篇 body {i}</p>");
        tx.execute(
            "INSERT INTO history(id,revision,title,html,updated,hash,origin,stored) VALUES(?1,1,?2,?3,?4,?5,'save',0)",
            params![id, format!("title {i}"), html, i as i64, format!("{i:064x}")],
        )
        .unwrap();
        tx.execute(
            "INSERT INTO drafts(id,title,html,revision,updated) VALUES(?1,?2,?3,1,?4)",
            params![id, format!("title {i}"), html, i as i64],
        )
        .unwrap();
    }
    tx.commit().unwrap();
}

#[test]
fn pre_upgrade_snapshot_is_a_restore_source() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Data").join("Drafts");
    schema_one(&root, 40);
    store::list(&root).unwrap(); // upgrade, with snapshot
    let s = status(&root).unwrap();
    assert_eq!(s.snapshots.len(), 1);
    damage(&root);
    assert!(restore_snapshot(&root, "../x.sqlite").is_err());
    let r = restore_snapshot(&root, &s.snapshots[0].name).unwrap();
    assert_eq!(r.check.drafts, 40);
    stage(&root, &r.folder).unwrap();
    apply_pending(&root).unwrap().unwrap();
    // The older schema is upgraded again (with a new snapshot) on next open.
    assert_eq!(store::list(&root).unwrap().drafts.len(), 40);
    assert_eq!(diagnose(&root).0, "ok");
}

/// Stress: 10 000 articles go through upgrade, backup, damage, independent
/// restore and recovery. Every article comes back.
#[test]
fn ten_thousand_articles_recover_from_damage() {
    const N: usize = 10_000;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Data").join("Drafts");
    schema_one(&root, N);
    let started = std::time::Instant::now();
    assert_eq!(store::index_page(&root, "", 0, 50).unwrap().total, N as u64);
    let archive = backup_now(&root);
    damage(&root);
    assert_eq!(status(&root).unwrap().database, "damaged");
    let restored = restore(&root, &archive, None).unwrap();
    assert_eq!(restored.check.drafts, N as u64);
    stage(&root, &restored.folder).unwrap();
    let done = apply_pending(&root).unwrap().unwrap();
    assert_eq!(done.drafts, N as u64);
    assert_eq!(store::index_page(&root, "", 0, 50).unwrap().total, N as u64);
    let hits = store::search(&root, "body 9999", 0, 10).unwrap();
    assert_eq!(hits.len(), 1, "search index intact after recovery");
    let healthy = std::time::Instant::now();
    stage(&root, &restored.folder).unwrap();
    assert!(fs::metadata(root.join(PENDING)).unwrap().len() < 2048);
    assert_eq!(apply_pending(&root).unwrap().unwrap().drafts, N as u64);
    eprintln!("10k healthy stage + apply: {:?}", healthy.elapsed());
    let took = started.elapsed();
    assert!(took.as_secs() < 600, "10k recovery cycle took {took:?}");
    eprintln!("10k upgrade + backup + recovery: {took:?}");
}

// ---- interrupted recovery ------------------------------------------------------------------

thread_local! {
    static CRASH: std::cell::Cell<&'static str> = const { std::cell::Cell::new("") };
}

/// Called by `recover.rs`: unwinds at the armed step, so none of the clean-up
/// code after that step runs, exactly as if the process had been killed.
pub(super) fn crash_point(step: &str) {
    if CRASH.get() == step {
        CRASH.set("");
        panic!("simulated crash: {step}");
    }
}

fn apply_and_crash(root: &Path, step: &'static str) {
    CRASH.set(step);
    let run = std::panic::catch_unwind(|| apply_pending(root).map(|a| a.is_some()));
    assert!(run.is_err(), "the run must stop at {step}: {run:?}");
}

fn titles(root: &Path) -> Vec<String> {
    let mut t: Vec<_> = store::list(root).unwrap().drafts.into_iter().map(|d| d.title).collect();
    t.sort();
    t
}

/// A library as a killed Writer leaves it: article `只在 WAL` is committed but
/// exists only in `drafts.sqlite-wal`. Returns it with a staged recovery whose
/// restored copy holds just the first article.
fn killed_library_with_staged_recovery() -> (tempfile::TempDir, PathBuf, PathBuf) {
    let (tmp, live, _) = library(1);
    let archive = backup_now(&live);
    settle(&live);
    let hold = Connection::open(live.join(DATABASE)).unwrap(); // no checkpoint on close
    hold.query_row("SELECT count(*) FROM drafts", [], |r| r.get::<_, i64>(0)).unwrap();
    store::save(&live, draft("只在 WAL")).unwrap();
    let root = tmp.path().join("Killed").join("Drafts");
    fs::create_dir_all(&root).unwrap();
    for name in [DATABASE.to_owned(), format!("{DATABASE}-wal")] {
        fs::copy(live.join(&name), root.join(&name)).unwrap();
    }
    drop(hold);
    let restored = restore(&root, &archive, None).unwrap();
    stage(&root, &restored.folder).unwrap();
    (tmp, root, PathBuf::from(restored.folder))
}

/// Power loss while the live files move to the quarantine, then the restored
/// copy turns out to be unusable: the original library must come back, with
/// the articles that were only in the WAL.
#[test]
fn interrupted_apply_that_cannot_be_repeated_returns_the_original_library() {
    let (_tmp, root, restored) = killed_library_with_staged_recovery();
    apply_and_crash(&root, "moved");
    fs::write(restored.join(DATABASE), b"unreadable").unwrap();
    assert!(apply_pending(&root).is_err());
    assert!(!pending(&root), "no start-up loop");
    assert_eq!(titles(&root), ["只在 WAL", "文章 0"]);
    assert!(!root.join(format!(".{DATABASE}.recovering")).exists());
}

/// Same power loss, but the next start can finish: the quarantined database
/// and its WAL must stay together, or its newest articles are unreadable.
#[test]
fn interrupted_apply_keeps_the_quarantined_database_and_wal_together() {
    let (tmp, root, _) = killed_library_with_staged_recovery();
    apply_and_crash(&root, "moved");
    let done = apply_pending(&root).unwrap().unwrap();
    assert_eq!(titles(&root), ["文章 0"]);
    let copy = tmp.path().join("Check").join("Drafts");
    fs::create_dir_all(&copy).unwrap();
    for name in live_names() {
        let _ = fs::copy(Path::new(&done.quarantine).join(&name), copy.join(&name));
    }
    assert_eq!(titles(&copy), ["只在 WAL", "文章 0"]);
}

/// The replacement finished but the request file stayed (crash, or a scanner
/// held it open). Articles written since then must not be swapped out by a
/// second replacement on the following start.
#[test]
fn finished_apply_is_not_repeated_over_newer_articles() {
    let (_tmp, root, _) = killed_library_with_staged_recovery();
    apply_and_crash(&root, "placed");
    assert!(pending(&root));
    store::save(&root, draft("復原後的新文章")).unwrap();
    let done = apply_pending(&root).unwrap().unwrap();
    assert!(!pending(&root));
    assert_eq!(titles(&root), ["復原後的新文章", "文章 0"]);
    assert!(Path::new(&done.quarantine).join(DATABASE).is_file());
    assert_eq!(done.attachments, 1, "the interrupted remainder is completed");
}

/// A crash while an attachment is copied must not leave a truncated file under
/// its final name: it would never be repaired afterwards.
#[test]
fn interrupted_attachment_copy_is_completed_on_the_next_start() {
    let (_tmp, root, restored) = killed_library_with_staged_recovery();
    apply_and_crash(&root, "attachment");
    apply_pending(&root).unwrap().unwrap();
    let from = fs::read_dir(restored.join("attachments")).unwrap().next().unwrap().unwrap();
    assert_eq!(
        fs::read(root.join("attachments").join(from.file_name())).unwrap(),
        fs::read(from.path()).unwrap()
    );
}

/// A restored copy truncated to nothing (or without the drafts table) passes
/// `integrity_check`; staging it would replace the library with an empty one.
#[test]
fn restored_copy_without_a_drafts_table_is_refused() {
    let (_tmp, root, _) = library(2);
    let archive = backup_now(&root);
    let restored = restore(&root, &archive, None).unwrap();
    let copy = Path::new(&restored.folder).join(DATABASE);
    let good = fs::read(&copy).unwrap();
    // Truncated between staging and the next start.
    stage(&root, &restored.folder).unwrap();
    fs::write(&copy, b"").unwrap();
    let applied = apply_pending(&root).map(|_| ());
    assert_eq!(titles(&root), ["文章 0", "文章 1"]);
    assert_eq!(applied, Err("integrity"));
    // Already empty when staging.
    assert_eq!(stage(&root, &restored.folder), Err("integrity"));
    fs::remove_file(&copy).unwrap();
    Connection::open(&copy).unwrap().execute_batch("CREATE TABLE other(x)").unwrap();
    assert_eq!(stage(&root, &restored.folder), Err("integrity"));
    fs::write(&copy, good).unwrap();
    // A newer schema would replace a working library with an unusable one.
    Connection::open(&copy).unwrap().pragma_update(None, "user_version", store::SCHEMA + 1).unwrap();
    assert_eq!(stage(&root, &restored.folder), Err("version"));
    Connection::open(&copy).unwrap().pragma_update(None, "user_version", store::SCHEMA).unwrap();
    assert_eq!(stage(&root, &restored.folder).unwrap().drafts, 2);
}

/// A database file in use while it is being quarantined: everything already
/// moved returns, and the same library keeps working.
#[cfg(windows)]
#[test]
fn locked_wal_during_apply_rolls_back_the_moved_database() {
    use std::os::windows::fs::OpenOptionsExt;
    let (_tmp, root, _) = killed_library_with_staged_recovery();
    // No FILE_SHARE_DELETE: the WAL cannot be renamed, the main file can.
    let wal = fs::OpenOptions::new().read(true).share_mode(3).open(root.join(format!("{DATABASE}-wal"))).unwrap();
    assert!(apply_pending(&root).is_err());
    drop(wal);
    assert!(!pending(&root));
    assert!(!root.join(format!(".{DATABASE}.recovering")).exists());
    assert_eq!(fs::read_dir(root.join(DAMAGED)).unwrap().count(), 0);
    assert_eq!(titles(&root), ["只在 WAL", "文章 0"]);
}

#[test]
fn partial_rollback_keeps_request_until_wal_can_return() {
    let (_tmp, root, restored) = killed_library_with_staged_recovery();
    apply_and_crash(&root, "moved");
    let folder = recorded(&root, &read_pending(&root).unwrap()).unwrap();
    let wal = format!("{DATABASE}-wal");
    fs::rename(root.join(&wal), folder.join(&wal)).unwrap();
    fs::create_dir(root.join(&wal)).unwrap(); // obstruct only the WAL move
    assert!(apply_pending(&root).is_err());
    assert!(root.join(DATABASE).is_file());
    assert!(pending(&root) && incomplete_move(&root));
    fs::remove_dir(root.join(&wal)).unwrap();
    fs::write(restored.join(DATABASE), b"unreadable").unwrap();
    assert!(apply_pending(&root).is_err());
    assert!(!pending(&root) && !incomplete_move(&root));
    assert_eq!(titles(&root), ["只在 WAL", "文章 0"]);
}

/// A request written by an earlier build still applies.
#[test]
fn request_from_an_older_build_still_applies() {
    let (_tmp, root, restored) = killed_library_with_staged_recovery();
    let old = serde_json::json!({"folder": restored, "staged": now() + 1, "drafts": 1});
    fs::write(root.join(PENDING), old.to_string()).unwrap();
    assert_eq!(apply_pending(&root).unwrap().unwrap().drafts, 1);
    assert_eq!(titles(&root), ["文章 0"]);
}

#[test]
fn legacy_request_still_rejects_a_save_in_the_same_millisecond() {
    let (_tmp, root, restored) = killed_library_with_staged_recovery();
    let c = Connection::open(root.join(DATABASE)).unwrap();
    let staged: i64 = c.query_row("SELECT max(updated) FROM drafts", [], |r| r.get(0)).unwrap();
    drop(c);
    let old = serde_json::json!({"folder": restored, "staged": staged, "drafts": 1});
    fs::write(root.join(PENDING), old.to_string()).unwrap();
    assert_eq!(apply_pending(&root).unwrap_err(), "newer-drafts");
}

#[test]
fn unchanged_future_timestamp_does_not_block_recovery() {
    let (_tmp, root, restored) = killed_library_with_staged_recovery();
    Connection::open(root.join(DATABASE)).unwrap()
        .execute("UPDATE drafts SET updated=?1", [i64::MAX]).unwrap();
    stage(&root, restored.to_str().unwrap()).unwrap();
    assert_eq!(apply_pending(&root).unwrap().unwrap().drafts, 1);
}

#[test]
fn changed_revision_after_clock_rollback_blocks_recovery() {
    let (_tmp, root, restored) = killed_library_with_staged_recovery();
    let c = Connection::open(root.join(DATABASE)).unwrap();
    c.execute("UPDATE drafts SET updated=10", []).unwrap();
    stage(&root, restored.to_str().unwrap()).unwrap();
    c.execute("UPDATE drafts SET revision=revision+1,updated=1 WHERE title='只在 WAL'", []).unwrap();
    drop(c);
    assert_eq!(apply_pending(&root).unwrap_err(), "newer-drafts");
    assert_eq!(drafts_in(&root), 2);
    assert!(!root.join(DAMAGED).exists());
}

#[test]
fn unchanged_count_and_timestamps_cannot_hide_a_different_id_or_revision() {
    for change in ["id='replacement'", "revision=revision+1"] {
        let (_tmp, root, _) = library(1);
        let restored = restore(&root, &backup_now(&root), None).unwrap();
        let c = Connection::open(root.join(DATABASE)).unwrap();
        c.execute("UPDATE drafts SET updated=1", []).unwrap();
        stage(&root, &restored.folder).unwrap();
        c.execute(&format!("UPDATE drafts SET {change}"), []).unwrap();
        drop(c);
        assert_eq!(apply_pending(&root).unwrap_err(), "newer-drafts", "{change}");
        assert!(!root.join(DAMAGED).exists());
    }
}

#[test]
fn save_started_before_staging_but_committed_later_in_wal_blocks_recovery() {
    let (_tmp, root, _) = library(1);
    let restored = restore(&root, &backup_now(&root), None).unwrap();
    let c = Connection::open(root.join(DATABASE)).unwrap();
    c.execute_batch("UPDATE drafts SET updated=1; PRAGMA wal_checkpoint(TRUNCATE);
        BEGIN IMMEDIATE;
        INSERT INTO drafts(id,title,html,revision,updated) VALUES('late','late','body',1,1)").unwrap();
    stage(&root, &restored.folder).unwrap();
    c.execute_batch("COMMIT").unwrap();
    // Preserve exactly the main file and WAL at process death, before close checkpoints.
    let main = fs::read(root.join(DATABASE)).unwrap();
    let wal = fs::read(root.join(format!("{DATABASE}-wal"))).unwrap();
    assert!(!wal.is_empty());
    drop(c);
    fs::write(root.join(DATABASE), main).unwrap();
    fs::write(root.join(format!("{DATABASE}-wal")), wal).unwrap();
    assert_eq!(apply_pending(&root).unwrap_err(), "newer-drafts");
    assert_eq!(drafts_in(&root), 2);
    assert!(!pending(&root));
}

thread_local! {
    static FAIL_READ: std::cell::RefCell<Option<PathBuf>> = const { std::cell::RefCell::new(None) };
}

/// Fail one quick_check on the live file, leaving the restored copy readable.
pub(super) fn quick_check_fault(root: &Path) -> rusqlite::Result<()> {
    use rusqlite::ffi;
    if FAIL_READ.with(|path| path.borrow().as_deref() == Some(root)) {
        FAIL_READ.set(None);
        return Err(rusqlite::Error::SqliteFailure(ffi::Error::new(ffi::SQLITE_IOERR_READ), None));
    }
    Ok(())
}

#[test]
fn quick_check_execution_failure_is_not_evidence_of_corruption() {
    let (_tmp, root, restored) = killed_library_with_staged_recovery();
    FAIL_READ.set(Some(root.clone()));
    let (kind, problems, ..) = diagnose(&root);
    assert_eq!(problems, ["quick-check-failed"]);
    assert_eq!(kind, "unreadable");
    FAIL_READ.set(Some(root.clone()));
    assert_eq!(apply_pending(&root).unwrap_err(), "disk");
    assert_eq!(drafts_in(&root), 2);
    assert!(!root.join(DAMAGED).exists());
    FAIL_READ.set(Some(root.clone()));
    assert_eq!(stage(&root, restored.to_str().unwrap()), Err("disk"));
    assert!(!pending(&root));
    assert_eq!(diagnose(&root).0, "ok");
}

#[test]
fn transient_sqlite_errors_are_not_corruption() {
    use rusqlite::ffi;
    for code in [ffi::SQLITE_IOERR_READ, ffi::SQLITE_CANTOPEN, ffi::SQLITE_INTERRUPT, ffi::SQLITE_ERROR] {
        assert_eq!(classify(rusqlite::Error::SqliteFailure(ffi::Error::new(code), None)), "unreadable");
    }
}

#[test]
fn repaired_library_with_old_drafts_after_staging_is_preserved() {
    let (_tmp, root, _) = library(1);
    let restored = restore(&root, &backup_now(&root), None).unwrap();
    let path = root.join(DATABASE);
    settle(&root);
    let original = fs::read(&path).unwrap();
    damage(&root);
    stage(&root, &restored.folder).unwrap();
    fs::write(&path, original).unwrap();
    Connection::open(&path).unwrap().execute("UPDATE drafts SET updated=1", []).unwrap();
    assert_eq!(apply_pending(&root).unwrap_err(), "newer-drafts");
    assert!(!root.join(DAMAGED).exists());
}

#[test]
fn snapshot_restore_lists_pictures_the_library_no_longer_has() {
    let (_tmp, root, _) = library(1);
    let held = fs::read_dir(root.join("attachments")).unwrap().next().unwrap().unwrap();
    let held = held.file_name().to_string_lossy().into_owned();
    let gone = format!("{}.png", sha(b"synthetic picture that was never written"));
    let mut d = draft("pictures");
    d.html = format!("<img src=\"attachments/{held}\"><img src=\"attachments/{gone}\">");
    store::save(&root, d).unwrap();
    settle(&root);
    let name = "drafts-v1-to-v2-20261216-000000-abcdef.sqlite";
    fs::create_dir_all(snapshot::folder(&root)).unwrap();
    fs::copy(root.join(DATABASE), snapshot::folder(&root).join(name)).unwrap();

    let restored = restore_snapshot(&root, name).unwrap();
    assert!(restored.check.ok);
    assert_eq!(restored.check.completeness, None, "a snapshot is never called complete");
    assert_eq!(restored.check.problems, vec![format!("attachment-missing:{gone}")]);
}

/// After the database disappears, Writer can open a fresh library. Drafts
/// saved there after a replacement was staged must still be the live library
/// if recovery would otherwise swap them out.
#[test]
fn staged_recovery_does_not_replace_drafts_saved_after_the_database_was_lost() {
    let (_tmp, root, _) = library(2);
    let archive = backup_now(&root);
    for name in live_names() {
        let _ = fs::remove_file(root.join(name));
    }
    assert_eq!(diagnose(&root).0, "missing");

    let restored = restore(&root, &archive, None).unwrap();
    stage(&root, &restored.folder).unwrap();
    store::save(&root, draft("異常後的新草稿")).unwrap();
    Connection::open(root.join(DATABASE)).unwrap().execute("UPDATE drafts SET updated=1", []).unwrap();
    assert_eq!(titles(&root), ["異常後的新草稿"]);

    let applied = apply_pending(&root);
    assert_eq!(
        titles(&root),
        ["異常後的新草稿"],
        "recovery must not hide drafts written after the crash: {applied:?}"
    );
    assert_eq!(applied.unwrap_err(), "newer-drafts");
    assert!(!pending(&root), "no start-up loop");
    assert!(!root.join(DAMAGED).exists());
    assert_eq!(diagnose(&root).0, "ok");
}

#[test]
fn recovery_refuses_a_live_database_with_unreadable_timestamps() {
    let (_tmp, root, _) = killed_library_with_staged_recovery();
    Connection::open(root.join(DATABASE)).unwrap()
        .execute("UPDATE drafts SET updated='unreadable'", []).unwrap();
    assert_eq!(apply_pending(&root).unwrap_err(), "disk");
    let remaining: i64 = Connection::open(root.join(DATABASE)).unwrap()
        .query_row("SELECT count(*) FROM drafts WHERE updated='unreadable'", [], |r| r.get(0)).unwrap();
    assert_eq!(remaining, 2);
    assert!(!root.join(DAMAGED).exists());
}

/// Missing database, staged restore, no later saves: recovery still applies.
#[test]
fn staged_recovery_still_applies_when_the_missing_database_stayed_empty() {
    let (_tmp, root, _) = library(2);
    let archive = backup_now(&root);
    for name in live_names() {
        let _ = fs::remove_file(root.join(name));
    }
    let restored = restore(&root, &archive, None).unwrap();
    stage(&root, &restored.folder).unwrap();
    let done = apply_pending(&root).unwrap().unwrap();
    assert_eq!(done.drafts, 2);
    assert_eq!(titles(&root), ["文章 0", "文章 1"]);
}

/// A write that fails must leave the previously stored revision readable.
#[test]
fn failed_save_keeps_the_previous_revision() {
    let (_tmp, root, first) = library(1);
    let before = store::load(&root, &first).unwrap();
    let mut stale = before.clone();
    stale.revision = 0;
    stale.title = "不該寫入".into();
    assert!(store::save(&root, stale).is_err());
    let after = store::load(&root, &first).unwrap();
    assert_eq!(after.title, before.title);
    assert_eq!(after.revision, before.revision);
    assert_eq!(after.html, before.html);
}
