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
    let took = started.elapsed();
    assert!(took.as_secs() < 600, "10k recovery cycle took {took:?}");
    eprintln!("10k upgrade + backup + recovery: {took:?}");
}
