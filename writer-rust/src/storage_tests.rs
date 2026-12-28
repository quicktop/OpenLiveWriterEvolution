use super::*;

// Hold a second OS file handle across the exact gap between lock modes.
thread_local! {
    static CONTENDER: std::cell::RefCell<Option<(bool, fs::File)>> = const {
        std::cell::RefCell::new(None)
    };
}

pub(super) fn contend_after_unlock(downgrade: bool) {
    CONTENDER.with_borrow(|slot| {
        if let Some((phase, file)) = slot {
            if *phase == downgrade {
                file.try_lock().unwrap();
            }
        }
    });
}

fn recovery_race(downgrade: bool) {
    let (_tmp, s) = setup();
    let pending = s.paths.drafts.join(crate::backup::recover::PENDING);
    fs::write(&pending, b"invalid").unwrap();
    let contender = open_lock(&s.base).unwrap();
    let (home, exe) = (s.home.clone(), s.exe.clone());
    drop(s);
    CONTENDER.set(Some((downgrade, contender)));
    let result = Storage::open(home, exe);
    drop(CONTENDER.take());
    assert_eq!(pending.exists(), !downgrade);
    assert!(matches!(result, Err("busy")));
}

#[test]
fn recovery_race_while_waiting() {
    recovery_race(false);
}

#[test]
fn recovery_race_while_downgrading() {
    recovery_race(true);
}

fn assert_shared(s: &Storage) {
    let probe = open_lock(&s.base).unwrap();
    assert!(probe.try_lock().is_err());
    probe.try_lock_shared().unwrap();
}

#[test]
fn recovery_waits_for_reader_then_restores_and_shares() {
    use crate::{backup, store};
    let (_tmp, s) = setup();
    assert_shared(&s);
    let root = &s.paths.drafts;
    let draft = store::Draft {
        id: String::new(),
        title: "saved".into(),
        html: "<p>saved</p>".into(),
        revision: 0,
        updated: 0,
    };
    store::save(root, draft).unwrap();
    let archive = backup::create(root, None, None, false).unwrap();
    fs::remove_file(root.join(store::DATABASE)).unwrap();
    let restored = backup::restore(root, Path::new(&archive.path), None).unwrap();
    backup::recover::stage(root, &restored.folder).unwrap();

    let waiting = Storage::open(s.home.clone(), s.exe.clone()).unwrap();
    assert!(waiting.notices.iter().any(|n| n == "recovery-waiting"));
    assert!(backup::recover::pending(root));
    assert!(!root.join(store::DATABASE).exists());
    drop(s);
    assert_shared(&waiting);

    let recovered = restart(waiting);
    assert!(recovered.notices.iter().any(|n| n.starts_with("recovered:")));
    assert_shared(&recovered);
    let root = &recovered.paths.drafts;
    assert!(!backup::recover::pending(root));
    assert_eq!(store::list(root).unwrap().drafts[0].title, "saved");
}

#[test]
fn recovery_keeps_switch_lock_after_failed_switch() {
    let (_tmp, s) = setup();
    fs::write(s.paths.drafts.join(crate::store::DATABASE), b"corrupt").unwrap();
    schedule(&s, "portable", s.paths.clone(), true).unwrap();
    fs::write(s.paths.drafts.join(crate::backup::recover::PENDING), b"invalid").unwrap();
    let s = restart(s);
    assert_eq!(s.warning.as_deref(), Some("database"));
    assert!(s.notices.iter().any(|n| n == "recovery-failed:config"));
    assert!(open_lock(&s.base).unwrap().try_lock_shared().is_err());
}

fn setup() -> (tempfile::TempDir, Storage) {
    let tmp = tempfile::tempdir().unwrap();
    let s = Storage::start(tmp.path().join("home"), tmp.path().join("bin"), true).unwrap();
    (tmp, s)
}
fn schedule(s: &Storage, mode: &str, paths: Paths, copy: bool) -> Result<()> {
    s.schedule(Plan { mode: mode.into(), paths, copy })
}
fn restart(s: Storage) -> Storage {
    let (home, exe) = (s.home.clone(), s.exe.clone());
    drop(s);
    Storage::start(home, exe, true).unwrap()
}
#[test]
fn portable_relocates_and_returns() {
    let (tmp, s) = setup();
    let db = rusqlite::Connection::open(s.paths.drafts.join(crate::store::DATABASE)).unwrap();
    db.execute_batch("CREATE TABLE article(title TEXT); INSERT INTO article VALUES('中文');")
        .unwrap();
    drop(db);
    fs::write(s.paths.drafts.join("post.remote"), "pending").unwrap();
    fs::write(s.paths.images.join("test.png"), b"image").unwrap();
    fs::write(s.paths.backups.join("test.olwbak"), b"archive").unwrap();
    write_json(&s.base.join(PREFS), &serde_json::json!({"lang":"en"})).unwrap();
    schedule(&s, "portable", s.paths.clone(), true).unwrap();
    fs::write(s.paths.drafts.join("post.remote"), "updated").unwrap();
    let s = restart(s);
    assert!(s.portable);
    let mobile = tmp.path().join("隨身碟");
    let home = s.home.clone();
    let bin = s.exe.clone();
    drop(s);
    fs::rename(bin, &mobile).unwrap();
    let s = Storage::start(home.clone(), mobile.clone(), true).unwrap();
    assert_eq!(s.paths, Paths::new(&mobile.join("Data")));
    assert_eq!(fs::read(s.paths.images.join("test.png")).unwrap(), b"image");
    assert_eq!(
        fs::read(s.paths.backups.join("test.olwbak")).unwrap(),
        b"archive"
    );
    assert_eq!(
        fs::read(s.paths.drafts.join("post.remote")).unwrap(),
        b"updated"
    );
    assert!(s.base.join(PREFS).exists());
    schedule(&s, "return", s.paths.clone(), false).unwrap();
    let s = restart(s);
    assert!(!s.portable);
    assert_eq!(s.paths, Paths::new(&home));
    assert!(mobile.join("Data/Drafts/post.remote").exists());
}
#[test]
fn custom_independent_and_no_clobber() {
    let (tmp, s) = setup();
    let mut new = Paths::new(&tmp.path().join("other"));
    new.images = tmp.path().join("圖檔");
    schedule(&s, "custom", new.clone(), true).unwrap();
    fs::write(new.images.join("keep"), b"keep").unwrap();
    let s = restart(s);
    assert_eq!(s.warning.as_deref(), Some("occupied"));
    assert_eq!(fs::read(new.images.join("keep")).unwrap(), b"keep");
    new.images = tmp.path().join("empty");
    schedule(&s, "custom", new.clone(), true).unwrap();
    let s = restart(s);
    assert_eq!(s.paths, new);
    assert_eq!(restart(s).paths, new);
}
#[test]
fn overlapping_targets_and_other_windows_block_switch() {
    let (tmp, s) = setup();
    let mut new = s.paths.clone();
    new.images = s.paths.drafts.join("nested");
    assert_eq!(schedule(&s, "custom", new, true), Err("overlap"));
    schedule(&s, "custom", Paths::new(&tmp.path().join("new")), true).unwrap();
    assert!(matches!(
        Storage::start(s.home.clone(), s.exe.clone(), true),
        Err("busy")
    ));
}
#[test]
fn broken_database_keeps_original_location() {
    let (_tmp, s) = setup();
    fs::write(s.paths.drafts.join(crate::store::DATABASE), b"corrupt").unwrap();
    schedule(&s, "portable", s.paths.clone(), true).unwrap();
    let s = restart(s);
    assert_eq!(s.warning.as_deref(), Some("database"));
    assert!(!s.portable);
    assert_eq!(
        fs::read(s.paths.drafts.join(crate::store::DATABASE)).unwrap(),
        b"corrupt"
    );
}
