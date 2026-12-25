//! Tests for `backup.rs`; synthetic data only, in temporary folders.
use super::*;
use rusqlite::params;
use std::collections::BTreeMap;

const PW: &str = "correct horse 電池";

fn sha(b: &[u8]) -> String {
    hex(&Sha256::digest(b))
}

/// `<tmp>/Drafts` with a WAL database, attachments and remote state.
fn library(extra_html: usize) -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Drafts");
    fs::create_dir_all(root.join("attachments")).unwrap();
    let c = Connection::open(root.join(DATABASE)).unwrap();
    c.pragma_update(None, "journal_mode", "WAL").unwrap();
    c.execute_batch(
        "CREATE TABLE drafts(id TEXT PRIMARY KEY, title TEXT, html TEXT, revision INTEGER, updated INTEGER);
         CREATE TABLE history(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT, title TEXT, html TEXT);",
    )
    .unwrap();
    let big: String = (0..extra_html).map(|i| char::from(b'a' + (i * 7 % 26) as u8)).collect();
    for (i, title) in ["第一篇", "Second"].iter().enumerate() {
        let id = Uuid::new_v4().to_string();
        c.execute(
            "INSERT INTO drafts VALUES(?1,?2,?3,1,?4)",
            params![id, title, format!("<p>{title}</p>{big}"), i as i64],
        )
        .unwrap();
        c.execute("INSERT INTO history(id,title,html) VALUES(?1,?2,'<p>old</p>')", params![id, title]).unwrap();
    }
    c.execute("INSERT INTO history(id,title,html) VALUES('x','y','z')", []).unwrap();
    drop(c);
    let png = [137u8, 80, 78, 71, 13, 10, 26, 10, 1, 2, 3, 4];
    fs::write(root.join("attachments").join(format!("{}.png", sha(&png))), png).unwrap();
    // Name does not match content: must be skipped and reported, never "fixed".
    fs::write(root.join("attachments").join(format!("{}.jpg", "0".repeat(64))), b"tampered").unwrap();
    fs::write(root.join("attachments").join("notes.txt"), b"ignored").unwrap();
    fs::write(root.join(format!("{}.remote", Uuid::new_v4())), br#"{"site":"example.invalid","post":"1"}"#).unwrap();
    fs::write(root.join("legacy.json"), b"{}").unwrap();
    (tmp, root)
}

/// Relative path -> content hash of every file under `dir`.
fn snapshot_tree(dir: &Path) -> BTreeMap<String, String> {
    let mut out = BTreeMap::new();
    let mut stack = vec![dir.to_path_buf()];
    while let Some(d) = stack.pop() {
        for e in fs::read_dir(&d).unwrap().flatten() {
            let p = e.path();
            if p.is_dir() {
                stack.push(p);
            } else {
                let rel = p.strip_prefix(dir).unwrap().to_string_lossy().replace('\\', "/");
                if !rel.ends_with("-shm") && !rel.ends_with("-wal") {
                    out.insert(rel, sha(&fs::read(&p).unwrap()));
                }
            }
        }
    }
    out
}

fn draft_titles(db_path: &Path) -> Vec<String> {
    let c = Connection::open(db_path).unwrap();
    let mut st = c.prepare("SELECT title FROM drafts ORDER BY updated").unwrap();
    st.query_map([], |r| r.get(0)).unwrap().map(|r| r.unwrap()).collect()
}

#[test]
fn backup_stamp_formats_utc() {
    assert_eq!(stamp(0), "19700101-000000");
    assert_eq!(stamp(1_700_000_000_000), "20231114-221320");
    assert_eq!(stamp(951_782_400_000), "20000229-000000");
}

#[test]
fn backup_entry_names_are_whitelisted() {
    let h = "a".repeat(64);
    assert_eq!(kind_of(DATABASE), Some(Kind::Database));
    assert_eq!(kind_of(&format!("attachments/{h}.webp")), Some(Kind::Attachment));
    assert_eq!(kind_of(&format!("{}.remote", Uuid::new_v4())), Some(Kind::Remote));
    for bad in [
        format!("attachments/{h}.exe"),
        format!("attachments/../{h}.png"),
        format!("attachments/{}.png", "A".repeat(64)),
        "../drafts.sqlite".into(),
        "x.remote".into(),
        "C:\\drafts.sqlite".into(),
    ] {
        assert_eq!(kind_of(&bad), None, "{bad}");
    }
}

#[test]
fn backup_user_paths_are_checked() {
    assert!(user_path("relative\\x").is_err());
    assert!(user_path("").is_err());
    assert!(user_path("C:\\a\\..\\b").is_err());
    assert!(user_path("\\\\?\\C:\\x").is_err());
    assert!(user_path("\\\\.\\PhysicalDrive0").is_err());
    #[cfg(windows)]
    {
        assert!(user_path("C:\\Users\\example\\Backups").is_ok());
        assert!(user_path("\\\\server\\share\\dir").is_ok());
    }
}

#[cfg(windows)]
#[test]
fn backup_cng_matches_known_vectors() {
    // RFC 7914 §11 PBKDF2-HMAC-SHA256 vector.
    let mut out = [0u8; 64];
    cng::pbkdf2(b"passwd", b"salt", 1, &mut out).unwrap();
    assert_eq!(
        hex(&out),
        "55ac046e56e3089fec1691c22544b605f94185216dde0465e68b9d57c20dacbc\
         49ca9cccf179b645991664b39d77ef317c71b845b1e30bd509112041d3a19783"
    );
    // GCM spec test cases 13 and 14 (AES-256, zero key and IV).
    let aes = cng::Aes::new(&[0u8; 32]).unwrap();
    let iv = [0u8; 12];
    assert_eq!(hex(&aes.seal(&iv, &[], &[]).unwrap()), "530f8afbc74536b9a963b4f1c4cb738b");
    let sealed = aes.seal(&iv, &[], &[0u8; 16]).unwrap();
    assert_eq!(hex(&sealed), "cea7403d4d606b6e074ec5d3baf39d18d0d1c8a799996bf0265b98b5d48ab919");
    assert_eq!(aes.open(&iv, &[], &sealed).unwrap(), vec![0u8; 16]);
    let mut bad = sealed.clone();
    bad[3] ^= 1;
    assert_eq!(aes.open(&iv, &[], &bad), Err("password"));
    assert_eq!(aes.open(&iv, b"aad", &sealed), Err("password"));
}

#[test]
fn backup_plain_round_trip_restores_into_new_folder() {
    let (_tmp, root) = library(0);
    let before = snapshot_tree(&root);
    let info = create(&root, None, None, false).unwrap();
    assert!(!info.encrypted && !info.scheduled);
    assert!(info.name.starts_with("writer-backup-") && info.name.ends_with(".olwbak"));
    assert_eq!(list(&root).unwrap().len(), 1);

    let check = verify(Path::new(&info.path), None).unwrap();
    assert!(check.ok, "{check:?}");
    assert_eq!((check.drafts, check.history, check.attachments, check.remotes), (2, 3, 1, 1));
    // The damaged attachment of the fixture is reported, not silently dropped.
    assert_eq!(check.problems, [format!("attachment-mismatch:{}.jpg", "0".repeat(64))]);
    assert_eq!(check.completeness, Some(Completeness::Partial));

    let r = restore(&root, &resolve(&root, &info.name).unwrap(), None).unwrap();
    let restored = PathBuf::from(&r.folder);
    assert!(restored.starts_with(root.parent().unwrap().join("Restored")));
    assert_eq!(draft_titles(&restored.join(DATABASE)), vec!["第一篇", "Second"]);
    let got = snapshot_tree(&restored);
    for (name, hash) in &before {
        if name.starts_with("attachments/") && !name.contains("0000000000") && !name.ends_with(".txt")
            || name.ends_with(".remote")
        {
            assert_eq!(got.get(name), Some(hash), "{name}");
        }
    }
    assert!(!got.keys().any(|k| k.ends_with(".txt") || k.ends_with(".json") || k.contains("0000000000")));
    // Current data untouched, second restore goes to another folder.
    assert_eq!(snapshot_tree(&root), before);
    let r2 = restore(&root, Path::new(&info.path), None).unwrap();
    assert_ne!(r.folder, r2.folder);
    // No temporary folders left behind.
    for dir in [folder(&root).unwrap(), restored_folder(&root).unwrap()] {
        assert!(!fs::read_dir(dir).unwrap().flatten().any(|e| e.file_name().to_string_lossy().starts_with('.')));
    }
}

#[cfg(windows)]
#[test]
fn backup_encrypted_round_trip_and_password_errors() {
    // About 3 MiB of HTML so the body spans several encrypted frames.
    let (_tmp, root) = library(1_500_000);
    assert_eq!(create(&root, Some("short"), None, false).unwrap_err(), "password-short");
    let info = create(&root, Some(PW), None, false).unwrap();
    assert!(info.encrypted);
    let raw = fs::read(&info.path).unwrap();
    for needle in ["第一篇".as_bytes(), b"Second", b"SQLite", b"example.invalid"] {
        assert!(!raw.windows(needle.len()).any(|w| w == needle));
    }
    let path = PathBuf::from(&info.path);
    assert_eq!(verify(&path, None).unwrap_err(), "password-required");
    assert_eq!(verify(&path, Some("wrong password")).unwrap_err(), "password");
    let check = verify(&path, Some(PW)).unwrap();
    assert!(check.ok && check.encrypted && check.bytes > 2 * CHUNK as u64);
    let r = restore(&root, &path, Some(PW)).unwrap();
    assert_eq!(draft_titles(&PathBuf::from(r.folder).join(DATABASE)).len(), 2);
}

#[cfg(windows)]
#[test]
fn backup_detects_tampering_truncation_and_appended_data() {
    let (tmp, root) = library(1_200_000);
    for pw in [None, Some(PW)] {
        let info = create(&root, pw, None, false).unwrap();
        let good = fs::read(&info.path).unwrap();
        let probe = tmp.path().join("probe.olwbak");
        let mut flipped = good.clone();
        let mid = good.len() / 2;
        flipped[mid] ^= 0x40;
        fs::write(&probe, &flipped).unwrap();
        assert!(matches!(verify(&probe, pw), Err("corrupt") | Err("integrity")), "{pw:?}");
        fs::write(&probe, &good[..good.len() - 5]).unwrap();
        assert!(matches!(verify(&probe, pw), Err("truncated") | Err("corrupt")), "{pw:?}");
        let mut longer = good.clone();
        longer.push(0);
        fs::write(&probe, &longer).unwrap();
        assert_eq!(verify(&probe, pw).unwrap_err(), "corrupt");
        fs::write(&probe, b"not a backup at all").unwrap();
        assert_eq!(verify(&probe, pw).unwrap_err(), "format");
        // A failed restore leaves nothing behind.
        let before = fs::read_dir(restored_folder(&root).unwrap()).map(|d| d.count()).unwrap_or(0);
        fs::write(&probe, &flipped).unwrap();
        assert!(restore(&root, &probe, pw).is_err());
        assert_eq!(fs::read_dir(restored_folder(&root).unwrap()).unwrap().count(), before);
    }
}

#[test]
fn backup_snapshot_ignores_uncommitted_writes() {
    let (_tmp, root) = library(0);
    let writer = Connection::open(root.join(DATABASE)).unwrap();
    writer.execute_batch("BEGIN IMMEDIATE; INSERT INTO drafts VALUES('u','pending','',1,9);").unwrap();
    let info = create(&root, None, None, false).unwrap();
    writer.execute_batch("ROLLBACK").unwrap();
    assert_eq!(verify(Path::new(&info.path), None).unwrap().drafts, 2);
}

#[test]
fn backup_export_never_overwrites() {
    let (tmp, root) = library(0);
    let info = create(&root, None, None, false).unwrap();
    let out = tmp.path().join("usb");
    fs::create_dir(&out).unwrap();
    let copied = export(&root, &info.name, &out).unwrap();
    assert_eq!(fs::read(&copied).unwrap(), fs::read(&info.path).unwrap());
    assert_eq!(export(&root, &info.name, &out).unwrap_err(), "exists");
    assert!(verify(Path::new(&copied), None).unwrap().ok);
    // A backup written straight to another folder.
    let direct = create(&root, None, Some(&out), false).unwrap();
    assert!(Path::new(&direct.path).starts_with(&out));
    assert_eq!(list(&root).unwrap().len(), 1);
}

#[test]
fn backup_resolve_rejects_unsafe_names() {
    let (_tmp, root) = library(0);
    for bad in ["../x.olwbak", ".hidden.olwbak", "x.txt", "", "a b.olwbak", "relative\\x.olwbak"] {
        assert!(resolve(&root, bad).is_err(), "{bad}");
    }
}

#[test]
fn backup_integrity_reports_mismatched_attachment() {
    let (_tmp, root) = library(0);
    let check = integrity(&root).unwrap();
    assert!(!check.ok);
    assert_eq!((check.drafts, check.attachments, check.remotes), (2, 1, 1));
    assert!(check.problems.iter().any(|p| p.starts_with("attachment-mismatch:")));
    fs::remove_file(root.join("attachments").join(format!("{}.jpg", "0".repeat(64)))).unwrap();
    assert!(integrity(&root).unwrap().ok);
}

#[test]
fn backup_schedule_runs_only_when_due_and_keeps_old_backups() {
    let (_tmp, root) = library(0);
    assert_eq!(schedule(&root), Schedule::default());
    assert_eq!(set_schedule(&root, true, 0).unwrap_err(), "schedule");
    assert_eq!(set_schedule(&root, true, MAX_HOURS + 1).unwrap_err(), "schedule");
    assert!(run_scheduled(&root, now()).unwrap().is_none(), "disabled");
    let manual = create(&root, None, None, false).unwrap();
    set_schedule(&root, true, 24).unwrap();
    let t0 = now();
    let first = run_scheduled(&root, t0).unwrap().expect("due");
    assert!(first.scheduled && first.name.contains("-auto-"));
    assert_eq!(schedule(&root).last, t0);
    assert!(run_scheduled(&root, t0 + 3_600_000).unwrap().is_none());
    assert!(run_scheduled(&root, t0 + 24 * 3_600_000).unwrap().is_some());
    let names: Vec<_> = list(&root).unwrap().into_iter().map(|i| i.name).collect();
    assert_eq!(names.len(), 3);
    assert!(names.contains(&manual.name) && names.contains(&first.name));
    let o = overview(&root).unwrap();
    assert!(o.schedule.enabled && !o.due);
    // Disabling keeps the last run time.
    assert_eq!(set_schedule(&root, false, 48).unwrap().last, t0 + 24 * 3_600_000);
}

#[test]
fn backup_requires_existing_library() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Drafts");
    fs::create_dir(&root).unwrap();
    assert_eq!(create(&root, None, None, false).unwrap_err(), "empty");
    assert!(!root.join(DATABASE).exists(), "must not create a database");
}

/// An attachment folder that exists but cannot be listed must fail the backup
/// instead of producing a "verified" archive without any picture.
#[test]
fn backup_fails_when_attachments_cannot_be_listed() {
    let (_tmp, root) = library(0);
    let dir = root.join("attachments");
    fs::rename(&dir, root.join("aside")).unwrap();
    fs::write(&dir, b"not a folder").unwrap();
    assert!(create(&root, None, None, false).is_err());
    assert!(list(&root).unwrap().is_empty());
    // No attachments at all is still a normal library.
    fs::remove_file(&dir).unwrap();
    let info = create(&root, None, None, false).unwrap();
    assert_eq!(verify(Path::new(&info.path), None).unwrap().attachments, 0);
}

/// Restore after a crash must leave drafts written since the backup untouched.
#[test]
fn backup_restore_leaves_newer_live_drafts_in_place() {
    let (_tmp, root) = library(0);
    let info = create(&root, None, None, false).unwrap();
    let newer = Uuid::new_v4().to_string();
    {
        let c = Connection::open(root.join(DATABASE)).unwrap();
        c.execute(
            "INSERT INTO drafts VALUES(?1,'異常後的新草稿','<p>newer</p>',1,99)",
            params![newer],
        )
        .unwrap();
    }
    let before = snapshot_tree(&root);
    let restored = restore(&root, Path::new(&info.path), None).unwrap();
    assert_eq!(snapshot_tree(&root), before, "restore writes only into Restored/");
    assert_eq!(
        draft_titles(&root.join(DATABASE)),
        vec!["第一篇", "Second", "異常後的新草稿"]
    );
    assert_eq!(
        draft_titles(&PathBuf::from(restored.folder).join(DATABASE)),
        vec!["第一篇", "Second"]
    );
}
