//! Isolated tests for the JSON → SQLite draft migration.
//! JSON → SQLite 草稿遷移的隔離測試，全部在暫存目錄執行，不碰真實資料。
use super::*;
use std::{sync::Barrier, sync::Arc, thread};

fn legacy_file(root: &Path, title: &str, revision: u64, updated: u64) -> (Draft, Vec<u8>) {
    legacy_with(root, &Uuid::new_v4().to_string(), title, revision, updated)
}

fn legacy_with(root: &Path, id: &str, title: &str, revision: u64, updated: u64) -> (Draft, Vec<u8>) {
    let d = Draft {
        id: id.into(),
        title: title.into(),
        html: format!("<!-- wp:paragraph -->\r\n<p>{title} ü 中文 &amp;</p>\n<!--more-->"),
        revision,
        updated,
    };
    let bytes = serde_json::to_vec_pretty(&d).unwrap();
    fs::write(root.join(format!("{id}.json")), &bytes).unwrap();
    (d, bytes)
}

fn same(a: &Draft, b: &Draft) {
    assert_eq!(
        (&a.id, &a.title, &a.html, a.revision, a.updated),
        (&b.id, &b.title, &b.html, b.revision, b.updated)
    );
}

fn history_rows(root: &Path) -> i64 {
    Connection::open(root.join(DATABASE))
        .unwrap()
        .query_row("SELECT COUNT(*) FROM history", [], |r| r.get(0))
        .unwrap()
}

/// Clears the size/mtime import cache so a test never depends on file-system
/// timestamp granularity.
fn rescan(root: &Path) {
    Connection::open(root.join(DATABASE))
        .unwrap()
        .execute("DELETE FROM imports", [])
        .unwrap();
}

#[test]
fn migration_is_lossless_and_keeps_original_files() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (a, a_bytes) = legacy_file(root, "first", 3, 1_000);
    let (b, b_bytes) = legacy_file(root, "second", 1, 2_000);
    fs::write(root.join("broken.json"), b"{not json").unwrap();
    let remote = root.join(format!("{}.remote", a.id));
    let remote_bytes = br#"{"site":"https://example.invalid","post":42,"pending":true}"#;
    fs::write(&remote, remote_bytes).unwrap();
    let modified = fs::metadata(root.join(format!("{}.json", a.id)))
        .unwrap()
        .modified()
        .unwrap();

    let lib = list(root).unwrap();
    assert_eq!(lib.skipped, 1);
    assert_eq!(lib.drafts.len(), 2);
    same(&lib.drafts[0], &b);
    same(&lib.drafts[1], &a);
    same(&read(&root.join(format!("{}.json", a.id))).unwrap(), &a);

    assert_eq!(fs::read(root.join(format!("{}.json", a.id))).unwrap(), a_bytes);
    assert_eq!(fs::read(root.join(format!("{}.json", b.id))).unwrap(), b_bytes);
    assert_eq!(fs::read(root.join("broken.json")).unwrap(), b"{not json");
    assert_eq!(fs::read(&remote).unwrap(), remote_bytes);
    assert_eq!(
        fs::metadata(root.join(format!("{}.json", a.id)))
            .unwrap()
            .modified()
            .unwrap(),
        modified
    );
}

#[test]
fn migration_is_idempotent() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (a, _) = legacy_file(root, "first", 2, 10);
    legacy_file(root, "second", 1, 20);
    list(root).unwrap();
    let rows = history_rows(root);
    for _ in 0..3 {
        let lib = list(root).unwrap();
        assert_eq!(lib.drafts.len(), 2);
    }
    assert_eq!(history_rows(root), rows);
    // Forcing a re-scan (import cache cleared) must not duplicate anything.
    rescan(root);
    assert_eq!(list(root).unwrap().drafts.len(), 2);
    assert_eq!(history_rows(root), rows);
    assert_eq!(history(root, &a.id).unwrap().len(), 1);
}

#[test]
fn saves_continue_from_migrated_revision_without_touching_json() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (a, bytes) = legacy_file(root, "first", 5, 10);
    let mut edit = read(&root.join(format!("{}.json", a.id))).unwrap();
    edit.title = "edited".into();
    let saved = save(root, edit.clone()).unwrap();
    assert_eq!(saved.revision, 6);
    assert_eq!(
        save(root, edit).unwrap_err().kind(),
        io::ErrorKind::AlreadyExists
    );
    assert_eq!(fs::read(root.join(format!("{}.json", a.id))).unwrap(), bytes);
    let versions = history(root, &a.id).unwrap();
    assert_eq!(versions.len(), 2);
    same(&versions[0], &saved);
    same(&versions[1], &a);
    // Data now lives in SQLite: removing the legacy file loses nothing.
    fs::remove_file(root.join(format!("{}.json", a.id))).unwrap();
    same(&read(&root.join(format!("{}.json", a.id))).unwrap(), &saved);
    assert_eq!(list(root).unwrap().drafts.len(), 1);
}

#[test]
fn changed_legacy_file_is_merged_without_loss() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (a, _) = legacy_file(root, "v1", 1, 10);
    list(root).unwrap();
    let saved = save(root, a.clone()).unwrap(); // revision 2 in SQLite

    // An older build edits the JSON again: lower/equal revision goes to history only.
    let (stale, _) = legacy_with(root, &a.id, "older build", 2, 99);
    rescan(root);
    same(&read(&root.join(format!("{}.json", a.id))).unwrap(), &saved);
    let versions = history(root, &a.id).unwrap();
    assert_eq!(versions.len(), 3);
    assert!(versions.iter().any(|v| v.title == stale.title));

    // A higher revision in JSON becomes current; nothing is dropped.
    let (newer, _) = legacy_with(root, &a.id, "newer build", 7, 120);
    rescan(root);
    same(&read(&root.join(format!("{}.json", a.id))).unwrap(), &newer);
    let versions = history(root, &a.id).unwrap();
    assert_eq!(versions.len(), 4);
    same(&versions[0], &newer);
    assert!(versions.iter().any(|v| v.revision == saved.revision && v.title == saved.title));
    assert!(versions.iter().any(|v| v.revision == 1 && v.title == "v1"));
}

#[test]
fn concurrent_windows_get_exactly_one_winner() {
    let dir = tempfile::tempdir().unwrap();
    let root = Arc::new(dir.path().to_path_buf());
    let base = save(&root, Draft {
        id: String::new(),
        title: "base".into(),
        html: "<p>x</p>".into(),
        revision: 0,
        updated: 0,
    })
    .unwrap();
    let n = 6;
    let gate = Arc::new(Barrier::new(n));
    let handles: Vec<_> = (0..n)
        .map(|i| {
            let (root, gate, mut d) = (root.clone(), gate.clone(), base.clone());
            thread::spawn(move || {
                d.title = format!("window {i}");
                gate.wait();
                save(&root, d)
            })
        })
        .collect();
    let results: Vec<_> = handles.into_iter().map(|h| h.join().unwrap()).collect();
    let winners: Vec<_> = results.iter().filter_map(|r| r.as_ref().ok()).collect();
    assert_eq!(winners.len(), 1, "{results:?}");
    for r in &results {
        if let Err(e) = r {
            assert_eq!(e.kind(), io::ErrorKind::AlreadyExists);
        }
    }
    let now = read(&root.join(format!("{}.json", base.id))).unwrap();
    same(&now, winners[0]);
    assert_eq!(now.revision, 2);
    assert_eq!(history(&root, &base.id).unwrap().len(), 2);
}

#[test]
fn history_is_newest_first_and_scoped_to_one_draft() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut d = save(root, Draft {
        id: String::new(),
        title: "r1".into(),
        html: String::new(),
        revision: 0,
        updated: 0,
    })
    .unwrap();
    for r in 2..=4 {
        d.title = format!("r{r}");
        d = save(root, d).unwrap();
    }
    legacy_file(root, "other", 1, 1);
    let all = history(root, &d.id).unwrap();
    assert_eq!(
        all.iter().map(|v| v.revision).collect::<Vec<_>>(),
        vec![4, 3, 2, 1]
    );
    assert!(all.iter().all(|v| v.id == d.id));
    assert!(history(root, &Uuid::new_v4().to_string()).unwrap().is_empty());
}

#[test]
fn newer_schema_is_refused_and_missing_draft_is_not_found() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let missing = root.join(format!("{}.json", Uuid::new_v4()));
    assert_eq!(read(&missing).unwrap_err().kind(), io::ErrorKind::NotFound);
    Connection::open(root.join(DATABASE))
        .unwrap()
        .pragma_update(None, "user_version", 99)
        .unwrap();
    assert_eq!(list(root).unwrap_err().kind(), io::ErrorKind::Unsupported);
}

fn new(title: &str) -> Draft {
    Draft { id: String::new(), title: title.into(), html: format!("<p>{title}</p>"), revision: 0, updated: 0 }
}

/// A legacy draft that another program (scanner, sync client) holds open during
/// one start is only skipped that time; it must be imported once readable.
#[cfg(windows)]
#[test]
fn briefly_locked_legacy_file_is_imported_later() {
    use std::os::windows::fs::OpenOptionsExt;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (a, bytes) = legacy_file(root, "locked", 2, 1_000);
    let path = root.join(format!("{}.json", a.id));
    let lock = fs::OpenOptions::new().read(true).share_mode(0).open(&path).unwrap();
    let first = list(root).unwrap();
    assert_eq!((first.drafts.len(), first.skipped), (0, 1));
    drop(lock);
    let second = list(root).unwrap();
    assert_eq!((second.drafts.len(), second.skipped), (1, 0));
    same(&second.drafts[0], &a);
    assert_eq!(fs::read(&path).unwrap(), bytes);
}

/// Several windows or start-up commands opening a library that is not in WAL
/// mode yet (new, or just restored) must wait for each other, not fail.
#[test]
fn concurrent_first_opens_all_succeed() {
    for round in 0..15 {
        let dir = tempfile::tempdir().unwrap();
        let root = Arc::new(dir.path().to_path_buf());
        let restored = round % 3 == 0;
        if restored {
            // As a restore leaves it: complete, DELETE journal.
            save(&root, new("old")).unwrap();
            Connection::open(root.join(DATABASE)).unwrap().pragma_update(None, "journal_mode", "DELETE").unwrap();
        }
        let start = Arc::new(Barrier::new(8));
        let all: Vec<_> = (0..8)
            .map(|i| {
                let (root, start) = (root.clone(), start.clone());
                thread::spawn(move || {
                    start.wait();
                    save(&root, new(&i.to_string())).map(|_| ()).map_err(|e| e.to_string())
                })
            })
            .collect();
        let results: Vec<_> = all.into_iter().map(|t| t.join().unwrap()).collect();
        assert!(results.iter().all(Result::is_ok), "round {round}: {results:?}");
        assert_eq!(list(&root).unwrap().drafts.len(), 8 + usize::from(restored));
    }
}

/// A save that never gets the lock fails without changing anything, and the
/// same draft saves normally afterwards.
#[test]
fn save_blocked_by_a_long_lock_fails_cleanly_and_can_be_retried() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut d = save(root, new("one")).unwrap();
    let hold = Connection::open(root.join(DATABASE)).unwrap();
    hold.execute_batch("BEGIN IMMEDIATE").unwrap();
    d.html = "<p>2</p>".into();
    assert_eq!(save(root, d.clone()).unwrap_err().kind(), io::ErrorKind::WouldBlock);
    assert_eq!(load(root, &d.id).unwrap().html, "<p>one</p>", "readers are not blocked");
    hold.execute_batch("ROLLBACK").unwrap();
    assert_eq!(save(root, d.clone()).unwrap().revision, 2);
    assert_eq!(history(root, &d.id).unwrap().len(), 2);
}

/// Process killed in the middle of a write: committed articles stay, the
/// half-written transaction disappears.
#[test]
fn half_written_transaction_is_rolled_back_on_the_next_start() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path().join("live");
    let kept = save(&root, new("kept")).unwrap();
    let c = Connection::open(root.join(DATABASE)).unwrap();
    // A tiny page cache spills uncommitted pages into the WAL.
    c.execute_batch(
        "PRAGMA cache_size=5; BEGIN IMMEDIATE;
         UPDATE drafts SET title='half', html=hex(randomblob(2000000));",
    )
    .unwrap();
    let wal = format!("{DATABASE}-wal");
    assert!(fs::metadata(root.join(&wal)).unwrap().len() > 1_000_000, "pages were spilled");
    let killed = dir.path().join("killed");
    fs::create_dir(&killed).unwrap();
    for name in [DATABASE, wal.as_str()] {
        fs::copy(root.join(name), killed.join(name)).unwrap();
    }
    let all = list(&killed).unwrap().drafts;
    assert_eq!(all.len(), 1);
    same(&all[0], &kept);
}
