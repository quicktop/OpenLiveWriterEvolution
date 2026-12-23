//! Reproductions: damaged, missing and unreadable attachments, failed runs and
//! how each of them interacts with rotation. Synthetic libraries only.
//! 重現損毀、遺失、無法讀取的附件與備份失敗時的輪替行為；只使用唯一的暫存文庫。
use super::*;
use crate::store;
use std::time::Duration;

const HOUR: u64 = 3_600_000;

fn png(seed: u8) -> Vec<u8> {
    let mut b = vec![137u8, 80, 78, 71, 13, 10, 26, 10];
    b.extend([seed; 64]);
    b
}

/// A unique library with one article per picture in `attachments/`.
fn library(pictures: u8) -> (tempfile::TempDir, PathBuf, Vec<PathBuf>) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Drafts");
    let dir = root.join("attachments");
    fs::create_dir_all(&dir).unwrap();
    let mut files = Vec::new();
    for i in 0..pictures {
        let bytes = png(i);
        let name = format!("{}.png", hex(&Sha256::digest(&bytes)));
        fs::write(dir.join(&name), bytes).unwrap();
        let html = format!("<p>{i}</p><img src=\"attachments/{name}\">");
        store::save(&root, store::Draft { id: String::new(), title: format!("圖 {i}"), html, revision: 0, updated: 0 }).unwrap();
        files.push(dir.join(name));
    }
    (tmp, root, files)
}

fn touch(path: &str, secs: u64) {
    let at = UNIX_EPOCH + Duration::from_secs(1_000_000_000 + secs);
    File::options().write(true).open(path).unwrap().set_modified(at).unwrap();
}

/// `n` scheduled backups, one per hour starting at hour `from`.
fn scheduled(root: &Path, from: u64, n: u64) -> Vec<Info> {
    (from..from + n)
        .map(|k| {
            let info = run_scheduled(root, now() + k * 2 * HOUR).unwrap().expect("due");
            touch(&info.path, k);
            info
        })
        .collect()
}

fn names(list: &[Info]) -> HashSet<String> {
    list.iter().map(|i| i.name.clone()).collect()
}

#[test]
fn status_damaged_attachments_never_displace_complete_backups() {
    let (_tmp, root, files) = library(2);
    set_schedule(&root, true, 1).unwrap();
    set_rotation(&root, MIN_KEEP).unwrap();
    let good = scheduled(&root, 1, 3);
    fs::write(&files[0], b"bit rot").unwrap();
    let bad = scheduled(&root, 10, 5);
    rotate(&root).unwrap();
    let live = names(&list(&root).unwrap());
    assert!(names(&good).is_subset(&live), "complete backups were rotated out by damaged ones: {live:?}");
    // Partial ones are bounded too: only the newest three stay.
    assert_eq!(live.len(), 6);
    assert!(names(&bad[2..]).is_subset(&live), "{live:?}");
    assert!(bad.iter().all(|i| i.completeness == Completeness::Partial && i.name.contains("-auto-partial-")));
    let file = files[0].file_name().unwrap().to_str().unwrap();
    assert_eq!(bad[0].problems, [format!("attachment-mismatch:{file}")], "reported once, not also as missing");
    // Repaired: complete backups rotate normally again.
    fs::write(&files[0], png(0)).unwrap();
    let fixed = scheduled(&root, 20, 3);
    rotate(&root).unwrap();
    let live = names(&list(&root).unwrap());
    assert!(names(&fixed).is_subset(&live) && names(&good).is_disjoint(&live), "{live:?}");
}

#[cfg(windows)]
#[test]
fn status_locked_attachment_is_skipped_not_fatal() {
    use std::os::windows::fs::OpenOptionsExt;
    let (_tmp, root, files) = library(2);
    let _lock = fs::OpenOptions::new().read(true).share_mode(0).open(&files[0]).unwrap();
    let info = create(&root, None, None, false).expect("one locked picture must not block every backup");
    let file = files[0].file_name().unwrap().to_str().unwrap();
    let expected = [format!("attachment-unreadable:{file}")];
    assert_eq!((info.completeness, &info.problems[..]), (Completeness::Partial, &expected[..]));
    let check = verify(Path::new(&info.path), None).unwrap();
    assert_eq!((check.ok, check.attachments, check.completeness), (true, 1, Some(Completeness::Partial)));
    assert_eq!(check.problems, expected);
    let p = preview(Path::new(&info.path), None).unwrap();
    assert_eq!((p.completeness, &p.problems[..]), (Completeness::Partial, &expected[..]));
    // A partial archive is intact: what it holds can still be restored.
    assert_eq!(restore(&root, Path::new(&info.path), None).unwrap().check.drafts, 2);
    // The migration package shares the collector and reports the same loss.
    let made = migrate::create(&root, None, None, &migrate::Options { consent: true, ..Default::default() }).unwrap();
    assert_eq!((made.info.completeness, &made.info.problems[..]), (Completeness::Partial, &expected[..]));
    let p = migrate::preview(Path::new(&made.info.path), None).unwrap();
    assert_eq!(p.completeness, Completeness::Partial);
    assert_eq!(migrate::list(&root).unwrap()[0].completeness, Completeness::Partial);
}

#[test]
fn status_missing_attachment_is_reported() {
    let (_tmp, root, files) = library(2);
    fs::remove_file(&files[1]).unwrap();
    let info = create(&root, None, None, false).unwrap();
    let check = verify(Path::new(&info.path), None).unwrap();
    assert!(check.problems.iter().any(|p| p.starts_with("attachment-missing:")), "{check:?}");
}

#[test]
fn status_failed_run_rotates_nothing_and_stays_due() {
    let (_tmp, root, _) = library(1);
    set_schedule(&root, true, 1).unwrap();
    let good = scheduled(&root, 1, 5);
    set_rotation(&root, MIN_KEEP).unwrap();
    let before = schedule(&root);
    let dir = root.join("attachments");
    fs::rename(&dir, root.join("aside")).unwrap();
    fs::write(&dir, b"not a folder").unwrap();
    assert!(run_scheduled(&root, now() + 100 * HOUR).is_err());
    assert!(overview(&root).unwrap().failed.is_some_and(|f| !f.code.is_empty()));
    assert_eq!(names(&list(&root).unwrap()), names(&good));
    assert_eq!(schedule(&root), before);
    fs::remove_file(&dir).unwrap();
    fs::rename(root.join("aside"), &dir).unwrap();
    run_scheduled(&root, now() + 100 * HOUR).unwrap().expect("still due");
    assert_eq!(overview(&root).unwrap().failed, None);
}

#[test]
fn status_missing_folder_oversized_and_special_files_are_partial() {
    let (_tmp, root, files) = library(2);
    let dir = root.join("attachments");
    let fake = |c: &str| format!("{}.png", c.repeat(64));
    File::create(dir.join(fake("a"))).unwrap().set_len(MAX_ATTACHMENT + 1).unwrap();
    fs::create_dir(dir.join(fake("b"))).unwrap();
    let mut got = create(&root, None, None, false).unwrap().problems;
    got.sort();
    assert_eq!(got, [format!("attachment-too-large:{}", fake("a")), format!("attachment-unsafe:{}", fake("b"))]);
    // The whole picture folder is gone while articles still use it.
    fs::rename(&dir, root.join("aside")).unwrap();
    let info = create(&root, None, None, false).unwrap();
    assert_eq!((info.completeness, info.problems.len()), (Completeness::Partial, files.len()));
    let live = integrity(&root).unwrap();
    assert!(!live.ok && live.problems.iter().all(|p| p.starts_with("attachment-missing:")), "{live:?}");
}

#[test]
fn status_only_local_references_count() {
    let (_tmp, root, _) = library(1);
    let hash = "c".repeat(64);
    let html = format!("<img src=\"https://example.invalid/attachments/{hash}.png\"><p>attachments/readme.png</p>");
    store::save(&root, store::Draft { id: String::new(), title: "x".into(), html, revision: 0, updated: 0 }).unwrap();
    let info = create(&root, None, None, false).unwrap();
    assert_eq!((info.completeness, info.problems.len()), (Completeness::Complete, 0));
    assert!(info.name.contains("-full-"));
    let check = verify(Path::new(&info.path), None).unwrap();
    assert_eq!((check.completeness, check.problems.len()), (Some(Completeness::Complete), 0));
}

/// Archives of older builds: readable, never called complete, and a loss that
/// can still be recognised is reported.
#[test]
fn status_archives_without_a_record_stay_compatible() {
    let (tmp, root, files) = library(1);
    let old = |name: &str| {
        let work = tempfile::tempdir_in(tmp.path()).unwrap();
        let path = work.path().join(DATABASE);
        let (drafts, history) = snapshot(&root, &path).unwrap();
        let (size, sha256) = hash_file(&path, MAX_DATABASE).unwrap();
        let mut sources = vec![Source { entry: Entry { name: DATABASE.into(), size, sha256 }, path }];
        sources.extend(collect(&root, &mut Vec::new()).unwrap());
        let entries = sources.iter().map(|s| s.entry.clone()).collect();
        let m = Manifest { format: FORMAT, created: 1, app: "old".into(), drafts, history, entries, portable: None, incomplete: None };
        assert!(!serde_json::to_string(&m).unwrap().contains("incomplete"));
        let to = tmp.path().join(name);
        write_archive(&mut File::create(&to).unwrap(), None, &m, &sources).unwrap();
        to
    };
    let path = old("writer-backup-20260101-000000-aaaaaa.olwbak");
    assert_eq!(info_of(&path).unwrap().completeness, Completeness::Unknown);
    assert_eq!(preview(&path, None).unwrap().completeness, Completeness::Unknown);
    let check = restore(&root, &path, None).unwrap().check;
    assert_eq!((check.ok, check.completeness, check.problems.len()), (true, Some(Completeness::Unknown), 0));
    fs::remove_file(&files[0]).unwrap();
    let check = verify(&old("writer-backup-20260101-000000-bbbbbb.olwbak"), None).unwrap();
    assert_eq!((check.ok, check.completeness, check.problems.len()), (true, Some(Completeness::Partial), 1));
}

#[cfg(windows)]
#[test]
fn status_of_encrypted_archives_shows_without_the_password() {
    let (_tmp, root, files) = library(1);
    fs::remove_file(&files[0]).unwrap();
    create(&root, Some("correct horse 電池"), None, false).unwrap();
    let listed = &list(&root).unwrap()[0];
    assert!(listed.encrypted && listed.completeness == Completeness::Partial);
}

/// A truncated archive in the backup folder is not a usable copy, so it must
/// not push an older intact one out.
#[test]
fn status_truncated_archives_do_not_count_towards_rotation() {
    let (_tmp, root, _) = library(1);
    set_schedule(&root, true, 1).unwrap();
    let all = scheduled(&root, 1, 5);
    for (k, info) in all[2..].iter().enumerate() {
        let f = File::options().write(true).open(&info.path).unwrap();
        f.set_len(info.size / 2).unwrap();
        drop(f);
        touch(&info.path, 50 + k as u64);
    }
    set_rotation(&root, MIN_KEEP).unwrap();
    assert!(rotate(&root).unwrap().is_empty());
    assert_eq!(list(&root).unwrap().len(), 5);
}

/// Newer archives without a verdict never evict the last confirmed one.
#[test]
fn status_last_confirmed_complete_backup_always_stays() {
    let info = |name: &str, completeness| Info {
        name: name.into(),
        path: String::new(),
        size: 0,
        modified: 0,
        encrypted: true,
        scheduled: true,
        completeness,
        problems: Vec::new(),
    };
    use Completeness::*;
    let auto = vec![info("u1", Unknown), info("u2", Unknown), info("p1", Partial), info("u3", Unknown), info("c1", Complete), info("c2", Complete)];
    let moved: Vec<_> = status::surplus(auto, 3).into_iter().map(|i| i.name).collect();
    assert_eq!(moved, ["c2"]);
}
