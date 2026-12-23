//! Tests for `backup/migrate.rs`; synthetic fixtures only, in temporary
//! folders. Fixture passwords are fake strings, never real credentials, and
//! no network is used.
use super::*;
use crate::store;
use std::collections::BTreeMap;

const PW: &str = "移轉 test passphrase";
const FAKE_WP: &str = "fixture-wp-secret-a39";
const FAKE_SFTP: &str = "fixture-sftp-secret-a39";
const PIN: &str = "SHA256:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA";

fn sha(b: &[u8]) -> String {
    hex(&Sha256::digest(b))
}

fn picture(seed: u8) -> String {
    use base64::{engine::general_purpose::STANDARD, Engine};
    let bytes: Vec<u8> = (0..2048u32).map(|i| (i as u8).wrapping_mul(13) ^ seed).collect();
    format!("data:image/png;base64,{}", STANDARD.encode(bytes))
}

/// `<tmp>/Data/Drafts` with real store drafts (inline images, history), an
/// attachment, publish state, organizer labels and two account profiles.
fn library(drafts: usize) -> (tempfile::TempDir, PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Data").join("Drafts");
    fs::create_dir_all(root.join("attachments")).unwrap();
    for i in 0..drafts {
        let d = store::save(
            &root,
            store::Draft {
                id: String::new(),
                title: format!("文章 {i}"),
                html: format!("<p>內容 {i}</p><img src=\"{}\">", picture((i % 3) as u8)),
                revision: 0,
                updated: 0,
            },
        )
        .unwrap();
        let mut next = d.clone();
        next.html.push_str("<p>edit</p>");
        store::save(&root, next).unwrap();
    }
    let png = [137u8, 80, 78, 71, 13, 10, 26, 10, 9, 9, 9];
    fs::write(root.join("attachments").join(format!("{}.png", sha(&png))), png).unwrap();
    fs::write(root.join(format!("{}.remote", Uuid::new_v4())), br#"{"post":"7"}"#).unwrap();
    fs::write(root.join("organizer.json"), br#"{"labels":["a"]}"#).unwrap();
    let remember = cfg!(windows);
    let wp = json!({"name":"部落格","remember":remember,
        "settings":{"site":"https://blog.example.invalid","user":"writer","route":"wp","password":FAKE_WP}});
    let sftp = json!({"name":"Files","remember":remember,
        "settings":{"site":"https://files.example.invalid","user":"writer","route":"sftp","host":"sftp.example.invalid",
                    "port":22,"login":"upload","folder":"/img","public":"https://cdn.example.invalid/img",
                    "fingerprint":PIN,"verify":true,"password":FAKE_WP,"secret":FAKE_SFTP}});
    for a in [wp, sftp] {
        crate::accounts::save(&root, serde_json::from_value(a).unwrap()).unwrap();
    }
    (tmp, root)
}

fn settings() -> Map<String, Value> {
    let mut m = Map::new();
    m.insert("lang".into(), json!("zh"));
    m.insert("olw.theme".into(), json!("dark"));
    m.insert("olw.ribbon.layout".into(), json!("{\"tabs\":[1]}"));
    m.insert("writer.articleTemplates".into(), json!("[{\"name\":\"t\"}]"));
    // Not on the allowlist, wrong values or wrong types: all dropped.
    m.insert("olw.accounts".into(), json!("[{\"password\":\"x\"}]"));
    m.insert("writer.recovery.journal".into(), json!("{}"));
    m.insert("olw.ribbon.qat".into(), json!("not json"));
    m.insert("olw.picture.logo".into(), json!("https://example.invalid/logo.png"));
    m.insert("olw.toolbar.layout".into(), json!({"object": true}));
    m
}

/// Relative path -> content hash of every file under `dir` (SQLite side files excluded).
fn tree(dir: &Path) -> BTreeMap<String, String> {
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

fn all_opts() -> Options {
    Options { settings: Some(settings()), accounts: true, consent: true }
}

fn restore_opts() -> RestoreOptions {
    RestoreOptions { settings: true, accounts: true, consent: true, dest: None }
}

#[test]
fn portable_settings_follow_the_allowlist_and_js_rules() {
    let (clean, dropped) = portable_settings(&settings());
    let keys: Vec<_> = clean.keys().cloned().collect();
    assert_eq!(keys, ["lang", "olw.ribbon.layout", "olw.theme", "writer.articleTemplates"]);
    assert_eq!(dropped, 5);
    let mut m = Map::new();
    m.insert("lang".into(), json!("fr"));
    m.insert("olw.picture.logo".into(), json!("DATA:image/PNG;base64,AAAA"));
    m.insert("olw.picture.presets".into(), json!("null"));
    let (clean, dropped) = portable_settings(&m);
    assert_eq!(clean.keys().collect::<Vec<_>>(), ["olw.picture.logo"]);
    assert_eq!(dropped, 2);
    assert_eq!(PORTABLE_KEYS.iter().collect::<std::collections::HashSet<_>>().len(), PORTABLE_KEYS.len());
}

#[test]
fn profiles_keep_only_allowlisted_fields() {
    let p = sanitize_profile(
        &json!(" Site "),
        &json!({"site":"https://a.invalid","user":"u","route":"wp","password":"p","secret":"s","remember":true,"id":"x","port":21,"verify":"yes"}),
    )
    .unwrap();
    assert_eq!(p["name"], "Site");
    let s = p["settings"].as_object().unwrap();
    assert!(s.get("password").is_none() && s.get("secret").is_none() && s.get("remember").is_none() && s.get("id").is_none());
    assert_eq!(s["verify"], false);
    assert!(!has_forbidden(&p));
    assert!(sanitize_profile(&json!(""), &json!({})).is_none());
    assert!(sanitize_profile(&json!("x"), &json!({"user":"a\nb"})).is_none());
    assert!(sanitize_profile(&json!("x"), &json!({"port":70000})).is_none());
    assert!(has_forbidden(&json!({"profiles":[{"settings":{"Password":"x"}}]})));
}

#[test]
fn consent_is_required_and_ordinary_backups_stay_account_free() {
    let (_tmp, root) = library(2);
    assert_eq!(create(&root, None, None, &Options::default()).unwrap_err(), "consent");
    assert!(list(&root).unwrap().is_empty(), "nothing written without consent");
    // Ordinary backup entry rules never accept the portable files.
    assert!(kind_of(SETTINGS).is_none() && kind_of(ACCOUNTS).is_none() && kind_of("accounts.json").is_none());
    let made = create(&root, None, None, &all_opts()).unwrap();
    let path = PathBuf::from(&made.info.path);
    // A package is never accepted as a backup and the other way round.
    assert_eq!(super::super::verify(&path, None).unwrap_err(), "format");
    let backup = super::super::create(&root, None, None, false).unwrap();
    assert_eq!(verify(Path::new(&backup.path), None).unwrap_err(), "format");
    assert!(super::super::list(&root).unwrap().iter().all(|i| !i.name.ends_with(EXTENSION)));
    assert_eq!(list(&root).unwrap().len(), 1);
    let rest = restore(&root, &path, None, &RestoreOptions { consent: false, ..restore_opts() });
    assert_eq!(rest.unwrap_err(), "consent");
}

#[test]
fn package_carries_no_secret_and_restores_into_a_new_independent_folder() {
    let (_tmp, root) = library(3);
    let live_accounts = fs::read_to_string(root.join("accounts.json")).unwrap();
    let before = tree(root.parent().unwrap());
    let made = create(&root, None, None, &all_opts()).unwrap();
    assert_eq!(made.portable.settings, 4);
    assert_eq!(made.portable.accounts, 2);
    assert_eq!(made.portable.names, ["部落格", "Files"]);
    assert_eq!(made.dropped, 5);
    let path = PathBuf::from(&made.info.path);
    let raw = fs::read(&path).unwrap();
    let text = String::from_utf8_lossy(&raw);
    for secret in [FAKE_WP, FAKE_SFTP, "\"remember\"", "\"password\"", "\"secret\""] {
        assert!(!text.contains(secret), "{secret} leaked into the package");
    }
    // DPAPI blobs (Windows) never leave the machine either.
    let stored: Value = serde_json::from_str(&live_accounts).unwrap();
    for a in stored["accounts"].as_array().unwrap() {
        for k in ["password", "secret"] {
            if let Some(blob) = a.get(k).and_then(Value::as_str) {
                assert!(!text.contains(blob));
            }
        }
    }
    let p = preview(&path, None).unwrap();
    assert_eq!((p.drafts, p.attachments, p.remotes, p.settings), (3, 1, 1, 1));
    assert_eq!(p.portable, made.portable);
    assert!(verify(&path, None).unwrap().ok);

    let done = restore(&root, &path, None, &restore_opts()).unwrap();
    assert!(done.check.ok, "{:?}", done.check.problems);
    assert_eq!((done.accounts, done.skipped, done.settings), (2, 0, 4));
    assert_eq!(done.reenter, ["部落格", "Files"]);
    let folder = PathBuf::from(&done.folder);
    assert!(folder.starts_with(root.parent().unwrap().join("Restored")));
    assert!(folder.file_name().unwrap().to_string_lossy().starts_with("writer-migration-"));
    let new_root = PathBuf::from(&done.drafts);
    assert!(!new_root.join("portable").exists(), "staging copies are removed");

    // Drafts, history and images arrive byte for byte.
    let old = store::list(&root).unwrap().drafts;
    let new = store::list(&new_root).unwrap().drafts;
    assert_eq!(old.len(), new.len());
    for (a, b) in old.iter().zip(&new) {
        assert_eq!((&a.id, &a.html, a.revision), (&b.id, &b.html, b.revision));
        assert_eq!(store::history(&root, &a.id).unwrap().len(), store::history(&new_root, &b.id).unwrap().len());
    }
    assert!(new_root.join("organizer.json").exists());
    // Profiles exist without any password; the user must enter each again.
    let profiles = crate::accounts::list(&new_root).unwrap();
    assert_eq!(profiles.len(), 2);
    for a in &profiles {
        assert_eq!(a["remember"], false);
        assert_eq!(a["stored"], json!({"password": false, "secret": false}));
    }
    let sftp = profiles.iter().find(|a| a["name"] == "Files").unwrap();
    assert_eq!(sftp["settings"]["fingerprint"], PIN);
    assert_eq!(sftp["settings"]["verify"], true);
    let new_accounts = fs::read_to_string(new_root.join("accounts.json")).unwrap();
    assert!(!new_accounts.contains(FAKE_WP) && !new_accounts.contains(FAKE_SFTP));
    // Portable settings sit where `settings_file` reads them for that folder.
    let s: Map<String, Value> = serde_json::from_slice(&fs::read(folder.join("settings.json")).unwrap()).unwrap();
    assert_eq!(s.len(), 4);
    assert_eq!(done.settings_file, Some(folder.join("settings.json").to_string_lossy().into_owned()));
    let record: Value = serde_json::from_slice(&fs::read(folder.join(RECORD)).unwrap()).unwrap();
    assert_eq!(record["reenter"], json!(["部落格", "Files"]));

    // The live library, its accounts and the package itself are untouched.
    let mut after = tree(root.parent().unwrap());
    after.retain(|k, _| !k.starts_with("Restored/") && !k.starts_with("Backups/"));
    let mut expected = before;
    expected.retain(|k, _| !k.starts_with("Backups/"));
    assert_eq!(after, expected);
    assert_eq!(fs::read_to_string(root.join("accounts.json")).unwrap(), live_accounts);
}

#[test]
fn opting_out_restores_drafts_only_and_destinations_must_be_independent() {
    let (tmp, root) = library(1);
    let made = create(&root, None, None, &Options { settings: None, accounts: false, consent: true }).unwrap();
    assert_eq!(made.portable, Portable::default());
    let path = PathBuf::from(&made.info.path);
    // Opting in to restore portable data that is not in the package is harmless.
    let done = restore(&root, &path, None, &restore_opts()).unwrap();
    assert_eq!((done.accounts, done.settings), (0, 0));
    assert!(done.settings_file.is_none());
    assert!(!PathBuf::from(&done.drafts).join("accounts.json").exists());

    // A full package restored with both opt-ins off keeps settings and accounts out.
    let full = PathBuf::from(create(&root, None, None, &all_opts()).unwrap().info.path);
    let other = tmp.path().join("Elsewhere");
    fs::create_dir(&other).unwrap();
    let off = RestoreOptions { settings: false, accounts: false, consent: true, dest: Some(other.clone()) };
    let done = restore(&root, &full, None, &off).unwrap();
    assert!(PathBuf::from(&done.folder).starts_with(&other));
    assert!(!PathBuf::from(&done.folder).join("settings.json").exists());
    assert!(!PathBuf::from(&done.drafts).join("accounts.json").exists());
    assert_eq!(done.reenter.len(), 0);

    // Never inside the live library.
    for inside in [root.clone(), root.join("attachments")] {
        let bad = RestoreOptions { dest: Some(inside), ..restore_opts() };
        assert_eq!(restore(&root, &full, None, &bad).unwrap_err(), "path");
    }
}

#[cfg(windows)]
#[test]
fn encrypted_packages_need_the_password_and_detect_damage() {
    let (_tmp, root) = library(2);
    let made = create(&root, Some(PW), None, &all_opts()).unwrap();
    assert!(made.info.encrypted);
    let path = PathBuf::from(&made.info.path);
    let raw = fs::read(&path).unwrap();
    for needle in ["部落格", "blog.example.invalid", "lang"] {
        assert!(!String::from_utf8_lossy(&raw).contains(needle));
    }
    assert_eq!(preview(&path, None).unwrap_err(), "password-required");
    assert!(preview(&path, Some("wrong password")).is_err());
    assert_eq!(preview(&path, Some(PW)).unwrap().portable.accounts, 2);
    let mut bad = raw.clone();
    let at = bad.len() / 2;
    bad[at] ^= 0x40;
    let damaged = path.with_file_name("damaged.olwmig");
    fs::write(&damaged, bad).unwrap();
    assert!(verify(&damaged, Some(PW)).is_err());
    assert!(restore(&root, &damaged, Some(PW), &restore_opts()).is_err());
    assert!(!root.parent().unwrap().join("Restored").read_dir().map_or(false, |mut d| d
        .any(|e| e.unwrap().file_name().to_string_lossy().starts_with("writer-migration-"))));
    let done = restore(&root, &path, Some(PW), &restore_opts()).unwrap();
    assert_eq!(done.accounts, 2);
}

/// Hand-built package whose accounts file smuggles a secret: verify flags it
/// and restore refuses before anything becomes visible.
#[test]
fn tampered_portable_files_are_refused() {
    let (tmp, root) = library(1);
    let work = tmp.path().join("craft");
    fs::create_dir(&work).unwrap();
    let db = work.join(DATABASE);
    let (drafts, history) = snapshot(&root, &db).unwrap();
    let (size, sha256) = hash_file(&db, MAX_DATABASE).unwrap();
    let doc = json!({"version":1,"profiles":[{"name":"x","settings":{"site":"https://a.invalid","user":"u","route":"wp","password":"smuggled"}}]});
    let mut sources = vec![Source { entry: Entry { name: DATABASE.into(), size, sha256 }, path: db }];
    sources.push(stage(&work, "accounts.json", ACCOUNTS, &doc).unwrap());
    let manifest = Manifest {
        format: FORMAT,
        created: now(),
        app: "test".into(),
        drafts,
        history,
        entries: sources.iter().map(|s| s.entry.clone()).collect(),
        portable: Some(Portable { settings: 0, accounts: 1, names: vec!["x".into()] }),
        incomplete: None,
    };
    let path = tmp.path().join("crafted.olwmig");
    let mut f = File::create(&path).unwrap();
    write_archive_as(MAGIC, &mut f, None, &manifest, &sources).unwrap();
    drop(f);
    let check = verify(&path, None).unwrap();
    assert!(!check.ok);
    assert!(check.problems.contains(&"portable-accounts".to_owned()));
    assert_eq!(restore(&root, &path, None, &restore_opts()).unwrap_err(), "integrity");
    let restored = root.parent().unwrap().join("Restored");
    assert!(fs::read_dir(&restored).unwrap().next().is_none(), "no folder is left behind");
}

#[test]
fn names_paths_and_listing() {
    let (_tmp, root) = library(1);
    assert_eq!(resolve(&root, "..\\x.olwmig").unwrap_err(), "path");
    assert_eq!(resolve(&root, "writer.olwbak").unwrap_err(), "path");
    assert_eq!(resolve(&root, "C:relative.olwmig").unwrap_err(), "path");
    let made = create(&root, None, None, &Options { consent: true, ..Options::default() }).unwrap();
    assert!(made.info.name.starts_with("writer-migration-") && made.info.name.ends_with(".olwmig"));
    assert_eq!(resolve(&root, &made.info.name).unwrap(), PathBuf::from(&made.info.path));
    assert_eq!(resolve(&root, &made.info.path).unwrap(), PathBuf::from(&made.info.path));
    let listed = list(&root).unwrap();
    assert_eq!(listed.len(), 1);
    assert!(!listed[0].encrypted && !listed[0].scheduled);
}

/// Larger library: many drafts sharing images, many attachments; the package
/// verifies and the restored database passes the store health checks.
#[test]
fn larger_library_round_trips_with_integrity() {
    let (_tmp, root) = library(60);
    for i in 0..40u32 {
        let bytes: Vec<u8> = (0..4096u32).map(|j| (j ^ i) as u8).collect();
        fs::write(root.join("attachments").join(format!("{}.jpg", sha(&bytes))), bytes).unwrap();
    }
    let made = create(&root, None, None, &all_opts()).unwrap();
    let check = verify(Path::new(&made.info.path), None).unwrap();
    assert!(check.ok, "{:?}", check.problems);
    assert_eq!((check.drafts, check.attachments), (60, 41));
    let done = restore(&root, Path::new(&made.info.path), None, &restore_opts()).unwrap();
    let new_root = PathBuf::from(&done.drafts);
    let c = crate::store::health::read_only(&new_root).unwrap();
    assert!(crate::store::health::problems(&c).is_empty());
    assert_eq!(crate::store::health::stats(&new_root).unwrap().blobs, 3);
    let page = store::index_page(&new_root, "文章 5", 0, 200).unwrap();
    assert!(page.total >= 1);
}
