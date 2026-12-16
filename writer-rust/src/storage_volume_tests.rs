//! Alpha 43 #7: removable disk loss and swap, read-only portable data, the
//! offline library (no lockout) and recovery applied at start. Every disk is
//! simulated with folders inside a temporary directory.
//! 可移除磁碟遺失／更換、唯讀可攜資料、離線資料庫（不鎖死）與啟動時套用復原；
//! 所有「磁碟」皆以暫存目錄模擬。
use super::*;

struct Fixture {
    _tmp: tempfile::TempDir,
    home: PathBuf,
    exe: PathBuf,
    disk: PathBuf,
    custom: Paths,
}

/// A library moved (with copy) onto a simulated removable disk `E`.
fn on_removable_disk() -> Fixture {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let exe = tmp.path().join("bin");
    let disk = tmp.path().join("E");
    let custom = Paths {
        drafts: disk.join("Writer").join("Drafts"),
        images: disk.join("Writer").join("Images"),
        backups: disk.join("Writer").join("Backups"),
    };
    let s = Storage::start(home.clone(), exe.clone(), true).unwrap();
    library(&s.paths.drafts, 1);
    fs::write(s.paths.drafts.join("note.remote"), b"state").unwrap();
    request(&s, "custom", custom.clone(), true).unwrap();
    drop(s);
    let s = Storage::start(home.clone(), exe.clone(), true).unwrap();
    assert_eq!(s.paths, custom);
    assert_eq!(s.offline, None);
    assert_eq!(s.markers.len(), 3, "drafts, images and backups are all on E");
    for d in custom.dirs() {
        assert!(d.join(MARKER).is_file());
    }
    assert!(home.join(IDENTITY).is_file());
    drop(s);
    Fixture { _tmp: tmp, home, exe, disk, custom }
}

fn request(s: &Storage, mode: &str, paths: Paths, copy: bool) -> Result<()> {
    let plan = s.plan(Plan { mode: mode.into(), paths, copy })?;
    write_json(&s.pending(), &Pending { source: s.paths.clone(), exe: s.exe.clone(), plan })
}

#[test]
fn removed_disk_starts_offline_and_is_never_recreated() {
    let f = on_removable_disk();
    let away = f.disk.with_file_name("E-unplugged");
    fs::rename(&f.disk, &away).unwrap();

    let s = Storage::open(f.home.clone(), f.exe.clone()).unwrap();
    assert_eq!(s.offline, Some("missing"));
    assert_eq!(s.paths, Paths::new(&f.home.join(OFFLINE)));
    assert_eq!(s.configured, Some(f.custom.clone()));
    assert!(!f.disk.exists(), "fail closed: the missing disk path is not recreated");
    assert!(s.paths.drafts.is_dir(), "offline library is usable");
    drop(s);

    fs::rename(&away, &f.disk).unwrap();
    let s = Storage::open(f.home.clone(), f.exe.clone()).unwrap();
    assert_eq!(s.offline, None);
    assert_eq!(s.paths, f.custom);
    assert_eq!(fs::read(f.custom.drafts.join("note.remote")).unwrap(), b"state");
}

#[test]
fn swapped_disk_is_refused_until_trusted() {
    let f = on_removable_disk();
    // Another disk with a Writer library of its own appears at the same path.
    fs::write(f.custom.drafts.join(MARKER), uuid::Uuid::new_v4().to_string()).unwrap();
    let s = Storage::open(f.home.clone(), f.exe.clone()).unwrap();
    assert_eq!(s.offline, Some("swapped"));
    drop(s);

    trust(&f.home, &f.custom).unwrap();
    let s = Storage::open(f.home.clone(), f.exe.clone()).unwrap();
    assert_eq!(s.offline, None);
    assert_eq!(s.paths, f.custom);
}

#[test]
fn folder_without_marker_is_unverified_and_left_alone() {
    let f = on_removable_disk();
    // An empty disk formatted with the same folder names.
    fs::remove_dir_all(&f.disk).unwrap();
    for d in f.custom.dirs() {
        fs::create_dir_all(d).unwrap();
    }
    let s = Storage::open(f.home.clone(), f.exe.clone()).unwrap();
    assert_eq!(s.offline, Some("unverified"));
    for d in f.custom.dirs() {
        assert!(!d.join(MARKER).exists(), "no marker is written without consent");
        assert_eq!(fs::read_dir(d).unwrap().count(), 0, "nothing written to {d:?}");
    }
}

#[test]
fn offline_can_only_go_back_to_defaults_without_copying() {
    let f = on_removable_disk();
    fs::remove_dir_all(&f.disk).unwrap();
    let s = Storage::open(f.home.clone(), f.exe.clone()).unwrap();
    assert_eq!(s.offline, Some("missing"));
    assert_eq!(request(&s, "default", s.paths.clone(), true), Err("offline"));
    assert_eq!(request(&s, "custom", f.custom.clone(), false), Err("offline"));
    assert_eq!(request(&s, "portable", s.paths.clone(), false), Err("offline"));
    request(&s, "default", s.paths.clone(), false).unwrap();
    drop(s);

    let s = Storage::open(f.home.clone(), f.exe.clone()).unwrap();
    assert_eq!(s.offline, None);
    assert_eq!(s.paths, Paths::new(&f.home));
    assert!(!f.home.join(CONFIG).exists());
    let kept = fs::read_dir(&f.home)
        .unwrap()
        .flatten()
        .any(|e| e.file_name().to_string_lossy().starts_with("storage.json.unavailable-"));
    assert!(kept, "the old configuration is kept aside, not deleted");
    assert!(!f.home.join(NEXT).exists());
}

#[test]
fn unwritable_portable_data_starts_offline() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let exe = tmp.path().join("usb");
    fs::create_dir_all(&exe).unwrap();
    fs::File::create(exe.join(FLAG)).unwrap();
    // Not a usable folder (stands in for read-only media).
    fs::write(exe.join("Data"), b"locked").unwrap();
    let s = Storage::open(home.clone(), exe.clone()).unwrap();
    assert_eq!(s.offline, Some("readonly"));
    assert!(!s.portable);
    assert_eq!(s.configured, Some(Paths::new(&exe.join("Data"))));
    assert_eq!(request(&s, "default", s.paths.clone(), false), Err("offline"));
    assert_eq!(fs::read(exe.join("Data")).unwrap(), b"locked");
}

#[test]
fn another_instance_still_gets_busy_not_offline() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let exe = tmp.path().join("bin");
    let s = Storage::start(home.clone(), exe.clone(), true).unwrap();
    request(&s, "portable", s.paths.clone(), false).unwrap();
    // The pending switch needs the exclusive lock, which `s` prevents.
    assert_eq!(Storage::open(home, exe).err(), Some("busy"));
}

#[test]
fn runtime_marker_check() {
    let f = on_removable_disk();
    let s = Storage::open(f.home.clone(), f.exe.clone()).unwrap();
    let markers = s.markers.clone();
    assert_eq!(check_markers(&markers), Ok(()));
    fs::write(f.custom.images.join(MARKER), uuid::Uuid::new_v4().to_string()).unwrap();
    assert_eq!(check_markers(&markers), Err("volume-swapped"));
    fs::remove_file(f.custom.images.join(MARKER)).unwrap();
    assert_eq!(check_markers(&markers), Err("volume-missing"));
    // Unregistered roots (tests, restored copies) are never blocked.
    assert!(guard(&f.custom.drafts.join("elsewhere")).is_ok());
}

#[test]
fn low_space_rule() {
    assert!(low_space(0));
    assert!(low_space(LOW_SPACE - 1));
    assert!(!low_space(LOW_SPACE));
}

fn library(root: &Path, n: usize) {
    for i in 0..n {
        crate::store::save(
            root,
            crate::store::Draft { id: String::new(), title: format!("第 {i} 篇"), html: "<p>x</p>".into(), revision: 0, updated: 0 },
        )
        .unwrap();
    }
}

#[test]
fn staged_recovery_is_applied_at_start() {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let exe = tmp.path().join("bin");
    let s = Storage::start(home.clone(), exe.clone(), true).unwrap();
    let root = s.paths.drafts.clone();
    library(&root, 5);
    let archive = crate::backup::create(&root, None, None, false).unwrap();
    let restored = crate::backup::restore(&root, Path::new(&archive.path), None).unwrap();
    library(&root, 2); // live now has 7
    crate::backup::recover::stage(&root, &restored.folder).unwrap();

    // While another window holds the library the request waits.
    let waiting = Storage::start(home.clone(), exe.clone(), true).unwrap();
    assert!(waiting.notices.iter().any(|n| n == "recovery-waiting"));
    assert!(crate::backup::recover::pending(&root));
    drop(waiting);
    drop(s);

    let s = Storage::start(home, exe, true).unwrap();
    assert!(s.notices.iter().any(|n| n.starts_with("recovered:")), "{:?}", s.notices);
    assert!(!crate::backup::recover::pending(&root));
    assert_eq!(crate::store::list(&root).unwrap().drafts.len(), 5);
}
