//! Transfer manager logic with an in-memory server. Nothing connects: every case either
//! uses the mock `Remote` or is refused before any socket is opened.
use super::*;
use std::collections::BTreeMap;
use std::fs;

/// In-memory tree: absolute folder → entries. Records every write.
#[derive(Default)]
struct Mock {
    tree: BTreeMap<String, Vec<Entry>>,
    login: String,
    cwd: String,
    made: Vec<String>,
    fail_make: bool,
    silent_make: bool,
}
fn dir(name: &str) -> Entry {
    Entry { name: name.into(), kind: "dir", size: None, modified: None }
}
fn file(name: &str, size: u64) -> Entry {
    Entry { name: name.into(), kind: "file", size: Some(size), modified: Some(1_700_000_000) }
}
impl Mock {
    fn new() -> Self {
        let mut m = Mock { login: "/home/up".into(), ..Default::default() };
        m.tree.insert("/".into(), vec![dir("home"), dir("srv")]);
        m.tree.insert("/home".into(), vec![dir("up")]);
        m.tree.insert("/home/up".into(), vec![dir("www"), file("notes.txt", 3)]);
        m.tree.insert(
            "/home/up/www".into(),
            vec![file("b.jpg", 10), dir("img"), dir("."), dir(".."), file("A.png", 4), dir("Zeta")],
        );
        m.tree.insert("/home/up/www/img".into(), vec![]);
        m.tree.insert("/home/up/www/Zeta".into(), vec![]);
        m.tree.insert("/srv".into(), vec![]);
        m
    }
}
impl Remote for Mock {
    fn open(&mut self, d: &str) -> Result<String> {
        // Each real call is a fresh session: relative folders start at the login folder.
        let abs = join(&self.login, d)?;
        if !self.tree.contains_key(&abs) {
            return Err("path");
        }
        self.cwd = abs.clone();
        Ok(abs)
    }
    fn entries(&mut self) -> Result<Vec<Entry>> {
        Ok(self.tree[&self.cwd].clone())
    }
    fn make(&mut self, name: &str) -> Result<()> {
        if self.fail_make {
            return Err("path");
        }
        let full = join(&self.cwd, name)?;
        self.made.push(full.clone());
        if !self.silent_make {
            self.tree.get_mut(&self.cwd).unwrap().push(dir(name));
            self.tree.insert(full, vec![]);
        }
        Ok(())
    }
}

fn names(l: &Listing) -> Vec<&str> {
    l.entries.iter().map(|e| e.name.as_str()).collect()
}

#[test]
fn manager_paths_normalise_and_stay_contained() {
    assert_eq!(normalize(""), Ok(String::new()));
    assert_eq!(normalize("/"), Ok("/".into()));
    assert_eq!(normalize("//a/./b//c/"), Ok("/a/b/c".into()));
    assert_eq!(normalize("a/b/../c"), Ok("a/c".into()));
    assert_eq!(normalize("/a/.."), Ok("/".into()));
    for bad in ["..", "/..", "a/../..", "a\\b", "a\nb", "a\0b"] {
        assert_eq!(normalize(bad), Err("path"), "{bad:?}");
    }
    assert_eq!(normalize(&"a/".repeat(600)), Err("path"), "too long");
    assert_eq!(join("/www", "img"), Ok("/www/img".into()));
    assert_eq!(join("/www", "/srv"), Ok("/srv".into()));
    assert_eq!(join("/www", ".."), Ok("/".into()));
    assert_eq!(join("/", ".."), Err("path"));
    assert!(inside("/www", "/www") && inside("/www", "/www/img") && inside("/", "/srv"));
    assert!(!inside("/www", "/www2") && !inside("/www", "/") && !inside("/www", "www/img"));
    assert!(inside("", "img") && !inside("", "/img"));
}

#[test]
fn manager_folder_names_are_single_safe_segments() {
    for ok in ["img", "2026-12", "My Photos", "資料夾", "a.b"] {
        assert!(valid_name(ok), "{ok}");
    }
    for bad in ["", ".", "..", "a/b", "a\\b", "-rf", " lead", "trail ", "dot.", "a:b", "a*b", "a?b", "a|b", "a\nb", &"x".repeat(256)] {
        assert!(!valid_name(bad), "{bad:?}");
    }
}

#[test]
fn manager_upload_hook_maps_picked_folder_to_relative_name() {
    assert_eq!(upload_path("/home/up/www", "/home/up/www", "a.jpg"), Ok("a.jpg".into()));
    assert_eq!(upload_path("/home/up/www/", "/home/up/www/img/2026", "a.jpg"), Ok("img/2026/a.jpg".into()));
    assert_eq!(upload_path("/", "/srv/x", "a.jpg"), Ok("srv/x/a.jpg".into()));
    assert_eq!(upload_path("/home/up/www", "/home/up/www2", "a.jpg"), Err("outside"));
    assert_eq!(upload_path("/home/up/www", "/home/up", "a.jpg"), Err("outside"));
    assert_eq!(upload_path("/home/up/www", "/home/up/www", "../a.jpg"), Err("name"));
    // Key-only profiles cannot use the password-only upload engine; refused before I/O.
    let c = Settings { route: "sftp".into(), host: "sftp.example.invalid".into(), ..Default::default() };
    assert_eq!(upload(&c, "/w", "/w", "a.jpg", b"x"), Err("secret"));
}

#[test]
fn manager_listing_is_tidy_sorted_and_capped() {
    let (e, cut) = tidy(vec![file("b", 1), dir("."), dir(".."), file("a/b", 1), file("x\ny", 1), dir("Z"), dir("a"), file("A", 1)]);
    assert_eq!(e.iter().map(|e| e.name.as_str()).collect::<Vec<_>>(), ["a", "Z", "A", "b"]);
    assert!(!cut);
    let (e, cut) = tidy((0..MAX_ENTRIES + 5).map(|i| file(&format!("f{i:05}"), 1)).collect());
    assert_eq!((e.len(), cut), (MAX_ENTRIES, true));
    let v = serde_json::to_value(&file("a", 2)).unwrap();
    assert_eq!(v, json!({"name":"a","kind":"file","size":2,"modified":1_700_000_000u64}));
    assert_eq!(serde_json::to_value(&dir("d")).unwrap(), json!({"name":"d","kind":"dir"}));
}

#[test]
fn manager_browse_starts_at_account_folder_and_reports_containment() {
    let mut m = Mock::new();
    let l = browse(&mut m, "www", "").unwrap();
    assert_eq!((l.base.as_str(), l.path.as_str(), l.inside), ("/home/up/www", "/home/up/www", true));
    assert_eq!(names(&l), ["img", "Zeta", "A.png", "b.jpg"]);
    let l = browse(&mut m, "www", "img").unwrap();
    assert_eq!((l.path.as_str(), l.inside), ("/home/up/www/img", true));
    let l = browse(&mut m, "www", "..").unwrap();
    assert_eq!((l.path.as_str(), l.inside), ("/home/up", false));
    let l = browse(&mut m, "", "/srv").unwrap();
    assert_eq!((l.base.as_str(), l.path.as_str(), l.inside), ("/home/up", "/srv", false));
    assert_eq!(browse(&mut m, "www", "missing").unwrap_err(), "path");
    assert_eq!(browse(&mut m, "www", "../../../..").unwrap_err(), "path");
    assert!(m.made.is_empty(), "browsing never writes");
}

#[test]
fn manager_create_writes_one_new_folder_only() {
    let mut m = Mock::new();
    let l = create(&mut m, "www", "img", "2026").unwrap();
    assert_eq!(m.made, ["/home/up/www/img/2026"]);
    assert_eq!((l.path.as_str(), names(&l)), ("/home/up/www/img", vec!["2026"]));
    // Existing names (any case), files included, are never touched.
    for taken in ["img", "IMG", "b.jpg", "a.PNG"] {
        assert_eq!(create(&mut m, "www", "", taken).unwrap_err(), "exists", "{taken}");
    }
    assert_eq!(create(&mut m, "www", "..", "new").unwrap_err(), "outside");
    assert_eq!(create(&mut m, "www", "/srv", "new").unwrap_err(), "outside");
    assert_eq!(create(&mut m, "www", "", "../x").unwrap_err(), "name");
    assert_eq!(m.made.len(), 1, "refusals wrote nothing");
    m.fail_make = true;
    assert_eq!(create(&mut m, "www", "", "new").unwrap_err(), "path");
    m.fail_make = false;
    m.silent_make = true;
    assert_eq!(create(&mut m, "www", "", "ghost").unwrap_err(), "path", "unconfirmed folder");
}

fn settings(route: &str) -> Settings {
    Settings {
        route: route.into(),
        host: "files.example.invalid".into(),
        port: 0,
        login: "up".into(),
        secret: "dummy-secret-not-real".into(),
        folder: "/www/./img/".into(),
        fingerprint: Some(format!("SHA256:{}", "A".repeat(43))),
        ..Default::default()
    }
}

#[test]
fn manager_plan_refuses_unsafe_settings_before_connecting() {
    let p = plan(&settings("ftps"), None, "").unwrap();
    assert_eq!((p.route, p.port, p.folder.as_str(), p.pin.as_str()), (Route::Ftps, 21, "/www/img", ""));
    let p = plan(&settings("sftp"), None, "").unwrap();
    assert_eq!((p.port, p.pin.len()), (22, 50));
    assert_eq!(plan(&settings("wp"), None, "").err(), Some("settings"));
    let mut c = settings("sftp");
    c.fingerprint = None;
    assert_eq!(plan(&c, None, "").err(), Some("hostkey"), "SFTP without pin never connects");
    c.fingerprint = Some("SHA256:short".into());
    assert_eq!(plan(&c, None, "").err(), Some("hostkey"));
    for (k, v) in [("host", "a b"), ("host", ""), ("host", "evil/host"), ("login", ""), ("login", "a\r\nPASS x"), ("secret", "x\ny")] {
        let mut c = settings("ftp");
        match k {
            "host" => c.host = v.into(),
            "login" => c.login = v.into(),
            _ => c.secret = v.into(),
        }
        assert_eq!(plan(&c, None, "").err(), Some("ftp"), "{k}={v:?}");
    }
    let mut c = settings("ftp");
    c.secret.clear();
    assert_eq!(plan(&c, None, "").err(), Some("secret"));
    c.folder = "../x".into();
    c.secret = "s".into();
    assert_eq!(plan(&c, None, "").err(), Some("settings"));
    let mut c = settings("sftp");
    c.port = 2222;
    c.host = "[::1]".into();
    assert_eq!(plan(&c, None, "").map(|p| p.port).ok(), Some(2222));
}

#[test]
fn manager_plan_key_auth_rules() {
    let keys = tempfile::tempdir().unwrap();
    let locked = keys.path().join("locked");
    fs::write(&locked, "-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\n\nAAAA\n-----END RSA PRIVATE KEY-----\n").unwrap();
    let open = keys.path().join("open");
    fs::write(&open, "-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----\n").unwrap();
    let mut c = settings("sftp");
    c.secret.clear();
    let p = plan(&c, Some(open.to_str().unwrap()), "").unwrap();
    assert_eq!(p.key.as_deref(), Some(open.as_path()), "key alone is enough");
    assert_eq!(plan(&c, Some(locked.to_str().unwrap()), "").err(), Some("passphrase"));
    assert!(plan(&c, Some(locked.to_str().unwrap()), "dummy-passphrase").is_ok());
    assert_eq!(plan(&c, Some(keys.path().join("none").to_str().unwrap()), "").err(), Some("key"));
    assert_eq!(plan(&settings("ftps"), Some(open.to_str().unwrap()), "").err(), Some("settings"), "keys are SFTP only");
}

fn account(root: &Path, settings: Value, remember: bool) -> String {
    let input: crate::accounts::Input =
        serde_json::from_value(json!({"name":"Files","settings":settings,"remember":remember})).unwrap();
    crate::accounts::save(root, input).unwrap()["id"].as_str().unwrap().to_owned()
}
fn file_account(route: &str, pin: &str) -> Value {
    json!({"site":"https://blog.example.invalid/","user":"alice","password":"","route":route,
           "host":"files.example.invalid","port":0,"login":"up","secret":"","folder":"/www",
           "public":"https://cdn.example.invalid/","fingerprint":pin})
}

#[test]
fn manager_profiles_list_file_accounts_without_secrets() {
    let root = tempfile::tempdir().unwrap();
    let pin = format!("SHA256:{}", "B".repeat(43));
    let sftp = account(root.path(), file_account("sftp", &pin), false);
    let ftps = account(root.path(), file_account("ftps", ""), false);
    let mut wp = file_account("wp", "");
    wp["host"] = json!("");
    account(root.path(), wp, false);
    let keys = tempfile::tempdir().unwrap();
    let k = keys.path().join("id");
    fs::write(&k, "-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----\n").unwrap();
    key::set(root.path(), &sftp, Some(k.to_str().unwrap())).unwrap();
    // A key remembered for an account that no longer exists is pruned.
    let gone = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    key::set(root.path(), gone, Some(k.to_str().unwrap())).unwrap();

    let all = profiles(root.path()).unwrap();
    assert_eq!(all.len(), 2, "WordPress-media accounts are not transfer profiles");
    let s = all.iter().find(|p| p["id"] == sftp.as_str()).unwrap();
    assert_eq!((s["route"].as_str(), s["port"].as_u64(), s["pinned"].as_bool()), (Some("sftp"), Some(22), Some(true)));
    assert_eq!(s["key"]["format"], "pem");
    assert_eq!(s["keyError"], Value::Null);
    let f = all.iter().find(|p| p["id"] == ftps.as_str()).unwrap();
    assert_eq!((f["pinned"].as_bool(), &f["key"]), (Some(false), &Value::Null));
    let text = serde_json::to_string(&all).unwrap();
    assert!(!text.contains("secret\"") && !text.contains("password"), "{text}");
    assert_eq!(key::get(root.path(), gone), Ok(None));

    fs::remove_file(&k).unwrap();
    let all = profiles(root.path()).unwrap();
    let s = all.iter().find(|p| p["id"] == sftp.as_str()).unwrap();
    assert_eq!(s["keyError"], "key", "a moved key is reported, path kept");
}

#[test]
fn manager_commands_refuse_before_any_connection() {
    let root = tempfile::tempdir().unwrap();
    let unpinned = account(root.path(), file_account("sftp", ""), false);
    let ftp = account(root.path(), file_account("ftp", ""), false);
    let ask = |account: &str| Ask { account: account.into(), ..Default::default() };
    assert_eq!(list(root.path(), &ask("not-an-id")).unwrap_err(), "account");
    assert_eq!(list(root.path(), &ask("6f1d3c2e-0b5a-4f7e-9a51-2d3c4b5a6f70")).unwrap_err(), "account");
    assert_eq!(list(root.path(), &ask(&unpinned)).unwrap_err(), "hostkey");
    assert_eq!(list(root.path(), &ask(&ftp)).unwrap_err(), "secret", "no remembered or typed secret");
    let mut m = Ask { name: "new".into(), ..ask(&ftp) };
    assert_eq!(mkdir(root.path(), &m).unwrap_err(), "confirm");
    m.confirm = true;
    m.name = "../x".into();
    assert_eq!(mkdir(root.path(), &m).unwrap_err(), "name");
    let parsed: Ask = serde_json::from_value(json!({"account":ftp,"path":"img","name":"n","secret":"s","passphrase":"p","confirm":true})).unwrap();
    assert_eq!((parsed.path.as_str(), parsed.confirm, parsed.passphrase.as_str()), ("img", true, "p"));
}
