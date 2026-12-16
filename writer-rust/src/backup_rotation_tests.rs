//! Alpha 27 #7: opt-in rotation, credential-free settings, previews,
//! capacity and restore listing. Synthetic data in temporary folders only.
//! 輪替、設定檔備份、預覽、容量與還原清單測試；全部使用暫存目錄與假資料。
use super::*;
use crate::store;
use std::time::{Duration, SystemTime};

const SECRET: &str = "never-in-a-backup-7f3a";

/// `<tmp>/Drafts` built through the real store, with organizer labels, a
/// maintenance policy and credential files that must never be archived.
fn library() -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Drafts");
    for title in ["第一篇", "Second", "Third"] {
        store::save(&root, store::Draft { id: String::new(), title: title.into(), html: format!("<p>{title}</p>"), revision: 0, updated: 0 }).unwrap();
    }
    fs::write(root.join(ORGANIZER), br#"{"entries":{},"folders":{"Ideas":{"query":"idea"}}}"#).unwrap();
    fs::create_dir_all(root.join("maintenance")).unwrap();
    fs::write(root.join(POLICY), br#"{"keepVersions":20,"keepDays":90,"graceDays":7}"#).unwrap();
    for f in ["accounts.json", "transfer-keys.json", "transfer-options.json"] {
        fs::write(root.join(f), format!(r#"{{"password":"{SECRET}"}}"#)).unwrap();
    }
    fs::write(root.join(format!("{}.remote", Uuid::new_v4())), br#"{"post":"1"}"#).unwrap();
    (tmp, root)
}

/// Pins an archive's modification time (in the past, so a backup made
/// afterwards is always newer).
fn touch(path: &str, secs: u64) {
    File::options()
        .write(true)
        .open(path)
        .unwrap()
        .set_modified(SystemTime::UNIX_EPOCH + Duration::from_secs(1_000_000_000 + secs))
        .unwrap();
}

fn tree(dir: &Path) -> Vec<String> {
    let mut out = Vec::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).unwrap().flatten() {
            if e.path().is_dir() {
                stack.push(e.path());
            } else {
                out.push(e.path().strip_prefix(dir).unwrap().to_string_lossy().replace('\\', "/"));
            }
        }
    }
    out.sort();
    out
}

#[test]
fn rotation_settings_archive_but_credentials_never_do() {
    let (_tmp, root) = library();
    let info = create(&root, None, None, false).unwrap();
    let raw = fs::read(&info.path).unwrap();
    assert!(!raw.windows(SECRET.len()).any(|w| w == SECRET.as_bytes()), "credentials leaked");
    let p = preview(Path::new(&info.path), None).unwrap();
    assert_eq!((p.drafts, p.history, p.remotes, p.settings, p.encrypted), (3, 3, 1, 2, false));
    assert_eq!(p.size, info.size);
    let r = restore(&root, Path::new(&info.path), None).unwrap();
    assert!(r.check.ok && r.check.problems.is_empty(), "{:?}", r.check);
    assert_eq!((r.check.settings, r.check.remotes), (2, 1));
    let files = tree(Path::new(&r.folder));
    assert!(files.contains(&ORGANIZER.to_owned()) && files.contains(&POLICY.to_owned()), "{files:?}");
    assert!(!files.iter().any(|f| f.contains("accounts") || f.contains("transfer-")), "{files:?}");
    assert_eq!(fs::read(Path::new(&r.folder).join(POLICY)).unwrap(), fs::read(root.join(POLICY)).unwrap());
    // The restored library opens with the normal store code.
    assert_eq!(store::index_page(Path::new(&r.folder), "", 0, 10).unwrap().total, 3);
    let listed = restored_list(&root).unwrap();
    assert_eq!(listed.len(), 1);
    assert_eq!((listed[0].folder.as_str(), listed[0].drafts, listed[0].history), (r.folder.as_str(), 3, 3));
}

#[test]
fn rotation_is_opt_in_and_only_moves_scheduled_backups() {
    let (_tmp, root) = library();
    assert_eq!(set_rotation(&root, 2).unwrap_err(), "keep");
    assert_eq!(set_rotation(&root, MAX_KEEP + 1).unwrap_err(), "keep");
    let manual = create(&root, None, None, false).unwrap();
    touch(&manual.path, 0);
    set_schedule(&root, true, 1).unwrap();
    let mut auto = Vec::new();
    for k in 0..5u64 {
        let info = run_scheduled(&root, now() + k * 3_600_000 * 2).unwrap().expect("due");
        touch(&info.path, 10 + k);
        auto.push(info.name);
    }
    // Rotation off: nothing moves, even on demand.
    assert!(rotate(&root).unwrap().is_empty());
    assert_eq!(list(&root).unwrap().len(), 6);
    assert_eq!(set_rotation(&root, 3).unwrap().keep, 3);
    assert!(schedule(&root).enabled, "rotation keeps the schedule");
    let mut moved = rotate(&root).unwrap();
    moved.sort();
    let mut oldest = auto[..2].to_vec();
    oldest.sort();
    assert_eq!(moved, oldest);
    let left: Vec<_> = list(&root).unwrap().into_iter().map(|i| i.name).collect();
    assert_eq!(left.len(), 4);
    assert!(left.contains(&manual.name), "manual backups are never rotated");
    let o = overview(&root).unwrap();
    assert_eq!(o.retired.len(), 2);
    assert_eq!(o.schedule.keep, 3);
    // Retired archives remain fully verifiable and restorable by path.
    let retired = &o.retired[0];
    assert!(verify(Path::new(&retired.path), None).unwrap().ok);
    let r = restore(&root, &resolve(&root, &retired.path).unwrap(), None).unwrap();
    assert_eq!(r.check.drafts, 3);
    // Bare names never reach into Retired.
    assert!(resolve(&root, &retired.name).is_err());
    // Idempotent.
    assert!(rotate(&root).unwrap().is_empty());
    // Back into the backup folder, never overwriting.
    let back = unretire(&root, &retired.name).unwrap();
    assert!(Path::new(&back.path).starts_with(folder(&root).unwrap()) && back.scheduled);
    assert_eq!(unretire(&root, &retired.name).unwrap_err(), "missing");
    assert_eq!(unretire(&root, "../x.olwbak").unwrap_err(), "path");
}

#[test]
fn rotation_runs_after_each_scheduled_backup_when_enabled() {
    let (_tmp, root) = library();
    set_schedule(&root, true, 1).unwrap();
    set_rotation(&root, MIN_KEEP).unwrap();
    let t0 = now();
    for k in 0..5u64 {
        let info = run_scheduled(&root, t0 + k * 3_600_000).unwrap().expect("due");
        touch(&info.path, k);
    }
    // The last run rotated with the previous mtimes in place: at most two
    // archives moved, and the newest three always stay.
    let kept = list(&root).unwrap();
    let retired = overview(&root).unwrap().retired;
    assert_eq!(kept.len() + retired.len(), 5);
    assert!(kept.len() >= MIN_KEEP as usize, "{kept:?}");
    assert!(!retired.is_empty());
    rotate(&root).unwrap();
    assert_eq!(list(&root).unwrap().len(), MIN_KEEP as usize);
}

#[test]
fn rotation_purge_needs_confirmation_and_only_touches_retired_auto_archives() {
    let (_tmp, root) = library();
    set_schedule(&root, true, 1).unwrap();
    set_rotation(&root, MIN_KEEP).unwrap();
    for k in 0..4u64 {
        let info = run_scheduled(&root, now() + k * 3_600_000 * 2).unwrap().expect("due");
        touch(&info.path, k);
    }
    rotate(&root).unwrap();
    let retired = overview(&root).unwrap().retired;
    assert_eq!(retired.len(), 1);
    let names = vec![retired[0].name.clone()];
    assert_eq!(purge_retired(&root, &names, false).unwrap_err(), "confirm");
    assert!(Path::new(&retired[0].path).exists());
    let live = list(&root).unwrap()[0].name.clone();
    assert!(purge_retired(&root, &[live.clone()], true).is_err(), "live backups are not purgeable");
    assert!(folder(&root).unwrap().join(&live).exists());
    // A manual archive placed in Retired by hand is not purged either.
    let manual = create(&root, None, None, false).unwrap();
    let parked = retired_folder(&root).unwrap().join(&manual.name);
    fs::rename(&manual.path, &parked).unwrap();
    assert_eq!(purge_retired(&root, &[manual.name.clone()], true).unwrap_err(), "path");
    assert!(parked.exists());
    // All-or-nothing: one bad name keeps every file.
    let mixed = vec![names[0].clone(), "missing-auto-x.olwbak".into()];
    assert!(purge_retired(&root, &mixed, true).is_err());
    assert!(Path::new(&retired[0].path).exists());
    assert_eq!(purge_retired(&root, &names, true).unwrap(), names);
    assert!(!Path::new(&retired[0].path).exists());
}

#[test]
fn rotation_schedule_file_from_older_builds_still_loads() {
    let (_tmp, root) = library();
    let dir = folder(&root).unwrap();
    fs::create_dir_all(&dir).unwrap();
    fs::write(dir.join("schedule.json"), br#"{"enabled":true,"hours":12,"last":5}"#).unwrap();
    assert_eq!(schedule(&root), Schedule { enabled: true, hours: 12, last: 5, keep: 0 });
}

#[test]
fn rotation_capacity_and_integrity_report_the_library() {
    let (_tmp, root) = library();
    let png = [137u8, 80, 78, 71, 13, 10, 26, 10, 9, 9];
    let att = root.join("attachments");
    fs::create_dir_all(&att).unwrap();
    fs::write(att.join(format!("{}.png", hex(&Sha256::digest(png)))), png).unwrap();
    let before = capacity(&root).unwrap();
    assert_eq!((before.store.drafts, before.attachments, before.backups), (3, 1, 0));
    assert!(before.estimate >= before.store.database + png.len() as u64);
    assert!(before.fits);
    if let (Some(free), Some(total)) = (before.free, before.total) {
        assert!(free <= total);
    }
    create(&root, None, None, false).unwrap();
    let after = capacity(&root).unwrap();
    assert_eq!(after.backups, 1);
    assert!(after.backup_bytes > 0);
    let check = integrity(&root).unwrap();
    assert!(check.ok, "{check:?}");
    assert_eq!((check.attachments, check.remotes, check.settings), (1, 1, 2));
    // A picture blob referenced by a draft disappears: reported, not fixed.
    let img = format!("data:image/png;base64,{}", base64::Engine::encode(&base64::engine::general_purpose::STANDARD, [7u8; 600]));
    store::save(&root, store::Draft { id: String::new(), title: "pic".into(), html: format!("<img src=\"{img}\">"), revision: 0, updated: 0 }).unwrap();
    let c = Connection::open(root.join(DATABASE)).unwrap();
    c.execute("DELETE FROM blobs", []).unwrap();
    drop(c);
    let check = integrity(&root).unwrap();
    assert!(!check.ok);
    assert!(check.problems.iter().any(|p| p.starts_with("missing-blob:")), "{check:?}");
}

#[cfg(windows)]
#[test]
fn rotation_preview_of_encrypted_archive_needs_the_password() {
    let (_tmp, root) = library();
    let info = create(&root, Some("correct horse 電池"), None, false).unwrap();
    let path = PathBuf::from(&info.path);
    assert_eq!(preview(&path, None).unwrap_err(), "password-required");
    assert_eq!(preview(&path, Some("wrong password")).unwrap_err(), "password");
    let p = preview(&path, Some("correct horse 電池")).unwrap();
    assert!(p.encrypted && p.drafts == 3 && p.bytes > 0);
}
