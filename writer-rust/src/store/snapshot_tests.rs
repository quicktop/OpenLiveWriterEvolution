//! Alpha 43 #7: pre-upgrade snapshot tests, including a 10 000 article
//! library and disk failure fixtures. Temporary folders only, synthetic data.
//! 升級前快照測試：一萬篇文章、磁碟故障情境；全部在暫存目錄、合成資料。
use super::*;
use crate::store::{self as store, Draft};
use rusqlite::params;

/// A schema 1 library exactly as the previous build wrote it, filled in one
/// transaction (`count` drafts with two history versions each).
fn schema_one(root: &Path, count: usize) {
    fs::create_dir_all(root).unwrap();
    let mut c = Connection::open(root.join(DATABASE)).unwrap();
    c.pragma_update(None, "journal_mode", "WAL").unwrap();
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
    for i in 0..count {
        let id = uuid::Uuid::new_v4().to_string();
        for revision in 1..=2u64 {
            let d = Draft {
                id: id.clone(),
                title: format!("第 {i} 篇 article {i}"),
                html: format!("<p>內容 {i} body {revision}</p><!--more--><p>{}</p>", "lorem ".repeat(8)),
                revision,
                updated: 1_000 + i as u64 * 10 + revision,
            };
            tx.execute(
                "INSERT INTO history(id,revision,title,html,updated,hash,origin,stored)
                 VALUES(?1,?2,?3,?4,?5,?6,'save',0)",
                params![d.id, revision as i64, d.title, d.html, d.updated as i64, store::hash(&d)],
            )
            .unwrap();
            tx.execute(
                "INSERT INTO drafts(id,title,html,revision,updated) VALUES(?1,?2,?3,?4,?5)
                 ON CONFLICT(id) DO UPDATE SET title=excluded.title,html=excluded.html,
                 revision=excluded.revision,updated=excluded.updated",
                params![d.id, d.title, d.html, revision as i64, d.updated as i64],
            )
            .unwrap();
        }
    }
    tx.commit().unwrap();
}

fn version(path: &Path) -> i64 {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap()
        .query_row("PRAGMA user_version", [], |r| r.get(0))
        .unwrap()
}

fn rows(path: &Path, table: &str) -> i64 {
    Connection::open_with_flags(path, OpenFlags::SQLITE_OPEN_READ_ONLY)
        .unwrap()
        .query_row(&format!("SELECT count(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

#[test]
fn upgrade_takes_a_verified_snapshot_first() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Drafts");
    schema_one(&root, 25);
    let lib = store::list(&root).unwrap();
    assert_eq!(lib.drafts.len(), 25);
    assert_eq!(version(&root.join(DATABASE)), store::SCHEMA);

    let snaps = list(&root);
    assert_eq!(snaps.len(), 1, "exactly one snapshot");
    let snap = Path::new(&snaps[0].path);
    assert_eq!(snaps[0].from, 1);
    assert_eq!(version(snap), 1, "snapshot keeps the old schema");
    assert_eq!(rows(snap, "drafts"), 25);
    assert_eq!(rows(snap, "history"), 50);
    // Single file: no WAL needed to read it.
    assert!(!snap.with_extension("sqlite-wal").exists());
    // No temporary files are left behind.
    assert!(fs::read_dir(folder(&root)).unwrap().flatten().all(|e| valid_name(&e.file_name().to_string_lossy())));

    // Opening again never snapshots an already current library.
    store::list(&root).unwrap();
    assert_eq!(list(&root).len(), 1);
}

#[test]
fn fresh_library_has_no_snapshot() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Drafts");
    store::save(&root, Draft { id: String::new(), title: "新".into(), html: "<p>x</p>".into(), revision: 0, updated: 0 }).unwrap();
    assert!(!folder(&root).exists());
}

/// Disk failure fixture: the snapshot folder cannot be created (a file is in
/// its place). The upgrade must not run and the library must be untouched.
#[test]
fn failed_snapshot_blocks_the_upgrade() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Drafts");
    schema_one(&root, 5);
    fs::write(folder(&root), b"not a folder").unwrap();
    let err = store::list(&root).unwrap_err();
    assert_eq!(err.to_string(), "snapshot-path");
    assert_eq!(version(&root.join(DATABASE)), 1, "fail closed: schema unchanged");
    assert_eq!(rows(&root.join(DATABASE), "drafts"), 5);

    // Once the obstacle is gone the upgrade proceeds normally.
    fs::remove_file(folder(&root)).unwrap();
    assert_eq!(store::list(&root).unwrap().drafts.len(), 5);
    assert_eq!(list(&root).len(), 1);
}

/// Disk failure fixture: a damaged source cannot be snapshotted, so it is
/// never upgraded either (the recovery wizard takes over).
#[test]
fn damaged_library_is_not_upgraded() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Drafts");
    schema_one(&root, 300);
    {
        let c = Connection::open(root.join(DATABASE)).unwrap();
        // Stay in WAL mode so opening never rewrites the header.
        c.query_row("PRAGMA wal_checkpoint(TRUNCATE)", [], |_| Ok(())).unwrap();
    }
    let path = root.join(DATABASE);
    let mut bytes = fs::read(&path).unwrap();
    let page = 4096.min(bytes.len() / 4);
    for b in &mut bytes[page..page * 3] {
        *b = 0xA5;
    }
    fs::write(&path, &bytes).unwrap();
    assert!(store::list(&root).is_err());
    assert_eq!(fs::read(&path).unwrap(), bytes, "damaged file is never modified");
    assert!(list(&root).is_empty());
}

#[test]
fn space_rule() {
    assert!(fits(1 << 30, None), "unknown free space never blocks");
    assert!(fits(10, Some(64 << 20)));
    assert!(!fits(10 << 20, Some(20 << 20)));
}

#[test]
fn names_are_strict() {
    assert!(valid_name("drafts-v1-to-v2-20261216-101010-abc123.sqlite"));
    assert!(!valid_name(".drafts-v1-to-v2-x.sqlite.partial"));
    assert!(!valid_name("drafts-v1/../x.sqlite"));
    assert!(!valid_name("other.sqlite"));
}

/// Stress: 10 000 articles (20 000 history rows) are snapshotted and
/// upgraded; nothing is lost on either side.
#[test]
fn ten_thousand_articles_snapshot_and_upgrade() {
    const N: usize = 10_000;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("Drafts");
    schema_one(&root, N);
    let started = std::time::Instant::now();
    let total = store::index_page(&root, "", 0, 50).unwrap().total;
    let took = started.elapsed();
    assert_eq!(total, N as u64);
    assert_eq!(rows(&root.join(DATABASE), "history"), 2 * N as i64);
    let snaps = list(&root);
    assert_eq!(snaps.len(), 1);
    let snap = Path::new(&snaps[0].path);
    assert_eq!(rows(snap, "drafts"), N as i64);
    assert_eq!(rows(snap, "history"), 2 * N as i64);
    assert_eq!(version(snap), 1);
    // Generous bound: catches pathological behaviour, not machine speed.
    assert!(took.as_secs() < 300, "snapshot + upgrade took {took:?}");
    eprintln!("10k snapshot + upgrade: {took:?}");
}
