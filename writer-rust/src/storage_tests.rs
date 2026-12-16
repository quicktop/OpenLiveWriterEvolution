use super::*;
fn setup() -> (tempfile::TempDir, Storage) {
    let tmp = tempfile::tempdir().unwrap();
    let s = Storage::start(tmp.path().join("home"), tmp.path().join("bin"), true).unwrap();
    (tmp, s)
}
fn schedule(s: &Storage, mode: &str, paths: Paths, copy: bool) -> Result<()> {
    let plan = s.plan(Plan {
        mode: mode.into(),
        paths,
        copy,
    })?;
    write_json(
        &s.pending(),
        &Pending {
            source: s.paths.clone(),
            exe: s.exe.clone(),
            plan,
        },
    )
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
