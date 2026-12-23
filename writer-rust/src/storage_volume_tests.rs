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
    s.schedule(Plan { mode: mode.into(), paths, copy })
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

// ---- round 4: removed, exchanged and failing disks -----------------------------------------

/// A folder tree as `path -> (modified, content)`; directories change their
/// time when anything, even a temporary probe, is created inside.
fn snapshot(dir: &Path) -> std::collections::BTreeMap<PathBuf, (std::time::SystemTime, Vec<u8>)> {
    let mut out = std::collections::BTreeMap::new();
    let mut todo = vec![dir.to_owned()];
    while let Some(p) = todo.pop() {
        let meta = fs::metadata(&p).unwrap();
        let mut content = Vec::new();
        if meta.is_dir() {
            todo.extend(fs::read_dir(&p).unwrap().map(|e| e.unwrap().path()));
        } else {
            content = fs::read(&p).unwrap();
        }
        out.insert(p, (meta.modified().unwrap(), content));
    }
    out
}
fn open(f: &Fixture) -> Storage {
    Storage::open(f.home.clone(), f.exe.clone()).unwrap()
}
/// Opens the file so that nobody else can read, write or replace it.
#[cfg(windows)]
fn deny(path: &Path) -> fs::File {
    use std::os::windows::fs::OpenOptionsExt;
    fs::File::options().read(true).write(true).share_mode(0).open(path).unwrap()
}

#[test]
fn unknown_disks_are_not_even_probed() {
    let f = on_removable_disk();
    fs::write(f.custom.drafts.join(MARKER), uuid::Uuid::new_v4().to_string()).unwrap();
    let before = snapshot(&f.disk);
    let s = open(&f);
    assert_eq!(s.offline, Some("swapped"));
    library(&s.paths.drafts, 1);
    assert!(snapshot(&f.disk) == before, "the other disk is untouched");
}

#[test]
fn damaged_or_lost_record_does_not_accept_a_swapped_disk() {
    for damage in [Some("{"), None] {
        let f = on_removable_disk();
        fs::write(f.custom.drafts.join(MARKER), uuid::Uuid::new_v4().to_string()).unwrap();
        match damage {
            Some(text) => fs::write(f.home.join(IDENTITY), text).unwrap(),
            None => fs::remove_file(f.home.join(IDENTITY)).unwrap(),
        }
        let before = snapshot(&f.disk);
        let s = open(&f);
        assert_eq!(s.offline, Some("unverified"));
        assert!(snapshot(&f.disk) == before);
        assert_eq!(fs::read_to_string(f.home.join(IDENTITY)).ok().as_deref(), damage, "record not overwritten");
        drop(s);
        // Still not a lockout.
        trust(&f.home, &f.custom).unwrap();
        assert_eq!(open(&f).paths, f.custom);
    }
}

#[test]
fn configuration_older_than_markers_needs_a_library() {
    let f = on_removable_disk();
    fs::remove_file(f.home.join(IDENTITY)).unwrap();
    for d in f.custom.dirs() {
        fs::remove_file(d.join(MARKER)).unwrap();
    }
    let s = open(&f);
    assert_eq!((s.offline, s.markers.len()), (None, 3), "the real library is adopted");
    drop(s);

    // The same configuration, but an empty disk with these folders.
    fs::remove_file(f.home.join(IDENTITY)).unwrap();
    fs::remove_dir_all(&f.disk).unwrap();
    for d in f.custom.dirs() {
        fs::create_dir_all(d).unwrap();
    }
    assert_eq!(open(&f).offline, Some("unverified"));
    assert_eq!(fs::read_dir(&f.custom.drafts).unwrap().count(), 0);
}

#[test]
fn a_copied_library_gets_its_own_identity() {
    let f = on_removable_disk();
    let old = read_marker(&f.custom.drafts).unwrap();
    let s = open(&f);
    let other = Paths::new(&f.home.with_file_name("F"));
    request(&s, "custom", other.clone(), true).unwrap();
    drop(s);
    let s = open(&f);
    assert_eq!((s.paths.clone(), s.warning.clone()), (other.clone(), None));
    assert_ne!(read_marker(&other.drafts).unwrap(), old);
    assert_eq!(fs::read(other.drafts.join("note.remote")).unwrap(), b"state");
    drop(s);
    // The stale original appears under the letter of the new disk.
    fs::rename(&other.drafts, other.drafts.with_file_name("away")).unwrap();
    fs::rename(&f.custom.drafts, &other.drafts).unwrap();
    fs::create_dir_all(&other.images).unwrap();
    assert_eq!(open(&f).offline, Some("swapped"));
}

#[test]
fn destination_exchanged_after_scheduling_is_not_used() {
    // Removed, replaced by an empty disk, or by one with another library.
    for case in 0..3 {
        let f = on_removable_disk();
        let s = open(&f);
        request(&s, "default", s.paths.clone(), false).unwrap();
        drop(s);
        let s = open(&f);
        assert_eq!(s.paths, Paths::new(&f.home));
        request(&s, "custom", f.custom.clone(), false).unwrap();
        drop(s);
        if case < 2 {
            fs::remove_dir_all(&f.disk).unwrap();
        }
        if case == 1 {
            for d in f.custom.dirs() {
                fs::create_dir_all(d).unwrap();
            }
        }
        if case == 2 {
            fs::write(f.custom.drafts.join(MARKER), uuid::Uuid::new_v4().to_string()).unwrap();
        }
        let config = fs::read(f.home.join(CONFIG)).unwrap();
        let s = open(&f);
        assert_eq!(s.warning.as_deref(), Some("changed"), "case {case}");
        assert_eq!(s.paths, Paths::new(&f.home));
        assert_eq!(fs::read(f.home.join(CONFIG)).unwrap(), config);
        assert_eq!(f.disk.exists(), case != 0);
        if case == 1 {
            assert_eq!(fs::read_dir(&f.custom.drafts).unwrap().count(), 0);
        }
    }
}

#[cfg(windows)]
#[test]
fn failed_copy_is_taken_back_and_can_be_repeated() {
    let f = on_removable_disk();
    fs::write(f.custom.backups.join("a.olwbak"), b"archive").unwrap();
    let s = open(&f);
    let other = Paths::new(&f.home.with_file_name("F"));
    request(&s, "custom", other.clone(), true).unwrap();
    drop(s);
    let config = fs::read(f.home.join(CONFIG)).unwrap();
    // Backups are copied last: everything else has already been written.
    let held = deny(&f.custom.backups.join("a.olwbak"));
    let s = open(&f);
    assert_eq!(s.warning.as_deref(), Some("disk"));
    assert_eq!(s.paths, f.custom);
    assert_eq!(fs::read(f.home.join(CONFIG)).unwrap(), config);
    assert_eq!(fs::read_dir(&other.backups).unwrap().count(), 0);
    let left: Vec<_> = fs::read_dir(&other.drafts).unwrap().map(|e| e.unwrap().file_name()).collect();
    assert_eq!(left, ["attachments"], "no half copied library remains");
    drop(held);
    request(&s, "custom", other.clone(), true).unwrap();
    drop(s);
    let s = open(&f);
    assert_eq!((s.paths.clone(), s.warning.clone()), (other.clone(), None));
    assert_eq!(crate::store::list(&other.drafts).unwrap().drafts.len(), 1);
    assert!(other.dirs().iter().all(|d| !d.join(COPYING).exists()));
}

#[cfg(windows)]
#[test]
fn failed_configuration_write_keeps_the_original() {
    let f = on_removable_disk();
    let s = open(&f);
    let other = Paths::new(&f.home.with_file_name("F"));
    request(&s, "custom", other.clone(), true).unwrap();
    drop(s);
    let config = fs::read(f.home.join(CONFIG)).unwrap();
    use std::os::windows::fs::OpenOptionsExt;
    // Readable, but cannot be replaced.
    let held = fs::File::options().read(true).share_mode(1).open(f.home.join(CONFIG)).unwrap();
    let s = open(&f);
    assert_eq!((s.paths.clone(), s.warning.as_deref()), (f.custom.clone(), Some("disk")));
    drop(held);
    assert_eq!(fs::read(f.home.join(CONFIG)).unwrap(), config);
    assert!(!other.drafts.join(crate::store::DATABASE).exists());
    assert!(!other.drafts.join(MARKER).exists());
    drop(s);
    assert_eq!(open(&f).paths, f.custom);
}

#[test]
fn undo_leaves_another_disk_alone() {
    let tmp = tempfile::tempdir().unwrap();
    let (src, dest) = (tmp.path().join("src"), tmp.path().join("dest"));
    fs::create_dir_all(&src).unwrap();
    fs::create_dir_all(&dest).unwrap();
    fs::write(src.join("post"), b"mine").unwrap();
    let mut written = Written::default();
    written.copy(&src, &dest, true).unwrap();
    assert!(written.intact());
    // Another disk with the same file name takes its place.
    fs::rename(&dest, tmp.path().join("away")).unwrap();
    fs::create_dir_all(&dest).unwrap();
    fs::write(dest.join("post"), b"theirs").unwrap();
    assert!(!written.intact());
    written.undo();
    assert_eq!(fs::read(dest.join("post")).unwrap(), b"theirs");
}

#[test]
fn interrupted_copy_cannot_be_opened_as_a_library() {
    let f = on_removable_disk();
    let s = open(&f);
    let other = Paths::new(&f.home.with_file_name("F"));
    fs::create_dir_all(&other.drafts).unwrap();
    // The process stopped after the main database file, before its WAL.
    write_id(&other.drafts, COPYING).unwrap();
    fs::write(other.drafts.join(crate::store::DATABASE), b"partial").unwrap();
    assert_eq!(request(&s, "custom", other.clone(), false), Err("occupied"));
    assert_eq!(request(&s, "custom", other, true), Err("occupied"));
}

#[test]
fn offline_session_keeps_original_settings_and_configuration() {
    let f = on_removable_disk();
    fs::write(f.home.join(PREFS), br#"{"lang":"zh"}"#).unwrap();
    let away = f.disk.with_file_name("away");
    fs::rename(&f.disk, &away).unwrap();
    let kept = |name| fs::read(f.home.join(name)).unwrap();
    let before = [kept(PREFS), kept(CONFIG), kept(IDENTITY)];
    let s = open(&f);
    assert_eq!(s.settings(None).unwrap()["lang"], "zh", "original preferences are the starting point");
    s.settings(Some(serde_json::json!({"lang":"en"}))).unwrap();
    assert_eq!(s.settings(None).unwrap()["lang"], "en");
    library(&s.paths.drafts, 2);
    drop(s);
    assert!([kept(PREFS), kept(CONFIG), kept(IDENTITY)] == before);
    fs::rename(&away, &f.disk).unwrap();
    let s = open(&f);
    assert_eq!((s.offline, s.settings(None).unwrap()["lang"].as_str()), (None, Some("zh")));
    assert_eq!(crate::store::list(&s.paths.drafts).unwrap().drafts.len(), 1);
}

/// A fresh portable copy, as extracted from the ZIP, started once.
fn portable() -> Fixture {
    let tmp = tempfile::tempdir().unwrap();
    let home = tmp.path().join("home");
    let exe = tmp.path().join("usb");
    fs::create_dir_all(&exe).unwrap();
    fs::write(exe.join(FLAG), "Writer portable mode").unwrap();
    let custom = Paths::new(&exe.join("Data"));
    let s = Storage::open(home.clone(), exe.clone()).unwrap();
    assert!(s.portable && s.offline.is_none(), "first start creates Data");
    assert_eq!(s.paths, custom);
    library(&s.paths.drafts, 1);
    drop(s);
    Fixture { _tmp: tmp, home, disk: exe.join("Data"), exe, custom }
}

#[test]
fn lost_portable_data_is_not_replaced_by_an_empty_library() {
    let f = portable();
    let away = f.exe.join("Data-away");
    fs::rename(&f.disk, &away).unwrap();
    let s = open(&f);
    assert_eq!((s.offline, s.portable), (Some("missing"), false));
    assert_eq!(s.configured, Some(f.custom.clone()));
    assert!(!f.disk.exists());
    drop(s);
    // Only the outer folders came back.
    fs::create_dir_all(&f.custom.drafts).unwrap();
    assert_eq!(open(&f).offline, Some("missing"));
    assert_eq!(fs::read_dir(&f.custom.drafts).unwrap().count(), 0);
    fs::remove_dir_all(&f.disk).unwrap();

    fs::rename(&away, &f.disk).unwrap();
    // Copy tools may drop empty folders; that is not a lost library.
    fs::remove_dir(&f.custom.backups).unwrap();
    let s = open(&f);
    assert!(s.portable && s.offline.is_none());
    assert_eq!(crate::store::list(&s.paths.drafts).unwrap().drafts.len(), 1);
}

#[test]
fn portable_library_from_before_the_record_is_recognised() {
    let f = portable();
    fs::remove_file(f.exe.join(PORTABLE)).unwrap();
    fs::remove_file(f.custom.drafts.join(MARKER)).unwrap();
    fs::write(f.disk.join(PREFS), "{}").unwrap();
    assert_eq!(open(&f).markers.len(), 1);
    assert!(f.exe.join(PORTABLE).is_file());
    // Used before (it has settings), but the drafts are gone.
    fs::remove_file(f.exe.join(PORTABLE)).unwrap();
    fs::remove_dir_all(&f.custom.drafts).unwrap();
    assert_eq!(open(&f).offline, Some("missing"));
    assert!(!f.custom.drafts.exists());
}

#[test]
fn running_portable_session_notices_another_disk() {
    let f = portable();
    let s = open(&f);
    let markers = s.markers.clone();
    assert_eq!(check_markers(&markers), Ok(()));
    // An open lock file pins `Data` on Windows; exchange the drafts instead.
    let away = f.disk.join("away");
    fs::rename(&f.custom.drafts, &away).unwrap();
    assert_eq!(check_markers(&markers), Err("volume-missing"));
    fs::create_dir_all(&f.custom.drafts).unwrap();
    write_id(&f.custom.drafts, MARKER).unwrap();
    assert_eq!(check_markers(&markers), Err("volume-swapped"));
    assert_eq!(request(&s, "return", s.paths.clone(), false), Err("volume-swapped"));
    assert!(!s.pending().exists(), "no request is left on the other disk");
    fs::remove_dir_all(&f.custom.drafts).unwrap();
    fs::rename(&away, &f.custom.drafts).unwrap();
    assert_eq!(check_markers(&markers), Ok(()), "reconnected");
}

#[test]
fn missing_portable_data_can_return_to_this_computer() {
    let f = portable();
    fs::remove_dir_all(&f.disk).unwrap();
    let s = open(&f);
    assert_eq!(s.offline, Some("missing"));
    request(&s, "default", s.paths.clone(), false).unwrap();
    drop(s);
    let s = open(&f);
    assert_eq!((s.offline, s.portable, s.warning.clone()), (None, false, None));
    assert_eq!(s.paths, Paths::new(&f.home));
    assert!(!f.exe.join(FLAG).exists() && !f.disk.exists());
    assert!(fs::read_dir(&f.exe).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with("portable.flag.unavailable-")));
    // Portable mode can be set up again, without copying, despite the old record.
    request(&s, "portable", s.paths.clone(), false).unwrap();
    drop(s);
    let s = open(&f);
    assert!(s.portable && s.offline.is_none(), "{:?} {:?}", s.offline, s.warning);
}
