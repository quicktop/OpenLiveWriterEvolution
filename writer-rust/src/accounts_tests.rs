use super::*;

const PW: &str = "dummy-app-pass 1234 abcd";
const FTP: &str = "dummy-ftp-secret-5678";

fn wp(site: &str, user: &str) -> Value {
    json!({"site":site,"user":user,"password":"","route":"wp","host":"","port":21,
           "login":"","secret":"","folder":"","public":""})
}
fn ftps(route: &str) -> Value {
    json!({"site":"https://blog.example.org/","user":"alice","password":"","route":route,
           "host":"ftp.example.org","port":990,"login":"up","secret":"","folder":"/img",
           "public":"https://cdn.example.org/img/"})
}
fn with(mut v: Value, k: &str, s: &str) -> Value {
    v[k] = json!(s);
    v
}
fn add(root: &Path, settings: Value, remember: bool) -> String {
    save(
        root,
        Input { id: String::new(), name: "Blog".into(), settings, remember },
    )
    .unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned()
}
fn raw(root: &Path) -> String {
    fs::read_to_string(root.join(FILE)).unwrap()
}

#[test]
fn not_remembered_stores_no_secret() {
    let dir = tempfile::tempdir().unwrap();
    let id = add(dir.path(), with(wp("https://a.example.org", "alice"), "password", PW), false);
    let file = raw(dir.path());
    assert!(!file.contains(PW) && !file.contains("\"password\""));
    let listed = list(dir.path()).unwrap();
    assert_eq!(listed[0]["settings"]["password"], "");
    assert_eq!(listed[0]["stored"]["password"], false);
    let r = resolve(dir.path(), &id, wp("https://a.example.org/", "alice")).unwrap();
    assert_eq!(r["password"], "");
}

#[cfg(windows)]
#[test]
fn remembered_secret_is_encrypted_and_fills_only_identical_target() {
    let dir = tempfile::tempdir().unwrap();
    let id = add(dir.path(), with(wp("https://a.example.org", "alice"), "password", PW), true);
    let file = raw(dir.path());
    assert!(!file.contains(PW) && !file.contains("dummy-app-pass"));
    let listed = list(dir.path()).unwrap();
    assert_eq!(listed[0]["settings"]["password"], "");
    assert_eq!(listed[0]["stored"]["password"], true);
    assert!(!listed[0].to_string().contains(PW));
    // identical endpoint (normalised trailing slash) + user
    let r = resolve(dir.path(), &id, wp("https://a.example.org", "alice")).unwrap();
    assert_eq!(r["password"], PW);
    // other site, other path, other user, http downgrade
    for s in [
        wp("https://b.example.org/", "alice"),
        wp("https://a.example.org/blog/", "alice"),
        wp("https://a.example.org/", "bob"),
    ] {
        assert_eq!(resolve(dir.path(), &id, s).unwrap_err(), "account");
    }
    assert_eq!(resolve(dir.path(), &id, wp("http://a.example.org/", "alice")).unwrap_err(), "url");
    // typed values are never replaced
    let typed = with(wp("https://b.example.org/", "x"), "password", "typed");
    assert_eq!(resolve(dir.path(), &id, typed).unwrap()["password"], "typed");
    // no account id: untouched
    assert_eq!(resolve(dir.path(), "", wp("https://a.example.org/", "alice")).unwrap()["password"], "");
    // unknown / malformed id
    let other = uuid::Uuid::new_v4().to_string();
    assert_eq!(resolve(dir.path(), &other, wp("https://a.example.org/", "alice")).unwrap_err(), "account");
    assert_eq!(resolve(dir.path(), "../x", wp("https://a.example.org/", "alice")).unwrap_err(), "account");
}

#[cfg(windows)]
#[test]
fn ftp_secret_never_downgrades_or_moves_host() {
    let dir = tempfile::tempdir().unwrap();
    let s = with(with(ftps("ftps"), "password", PW), "secret", FTP);
    let id = add(dir.path(), s, true);
    assert!(!raw(dir.path()).contains(FTP));
    let r = resolve(dir.path(), &id, ftps("ftps")).unwrap();
    assert_eq!((r["password"].as_str(), r["secret"].as_str()), (Some(PW), Some(FTP)));
    assert_eq!(resolve(dir.path(), &id, ftps("ftp")).unwrap_err(), "account");
    for (k, v) in [("host", json!("evil.example.org")), ("port", json!(21)), ("login", json!("root"))] {
        let mut s = ftps("ftps");
        s[k] = v;
        assert_eq!(resolve(dir.path(), &id, s).unwrap_err(), "account");
    }
    // port as string, host case: same target
    let mut s = ftps("ftps");
    s["port"] = json!("990");
    s["host"] = json!("FTP.example.org");
    assert_eq!(resolve(dir.path(), &id, s).unwrap()["secret"], FTP);
    // WordPress media route never receives the FTP secret
    let mut s = ftps("wp");
    s["secret"] = json!("");
    assert_eq!(resolve(dir.path(), &id, s).unwrap()["secret"], "");
}

#[cfg(windows)]
#[test]
fn swapped_blob_cannot_be_decrypted_by_other_account() {
    let dir = tempfile::tempdir().unwrap();
    let a = add(dir.path(), with(wp("https://a.example.org/", "alice"), "password", PW), true);
    let b = add(dir.path(), with(wp("https://a.example.org/", "alice"), "password", "other"), true);
    let mut book = load(dir.path()).unwrap();
    let blob = book.accounts[0].password.clone();
    book.accounts[1].password = blob;
    store(dir.path(), &book).unwrap();
    assert_eq!(resolve(dir.path(), &b, wp("https://a.example.org/", "alice")).unwrap_err(), "vault");
    assert_eq!(resolve(dir.path(), &a, wp("https://a.example.org/", "alice")).unwrap()["password"], PW);
    // edited settings in the file cannot redirect the secret either
    let mut book = load(dir.path()).unwrap();
    book.accounts[0].settings.insert("site".into(), json!("https://evil.example.org/"));
    store(dir.path(), &book).unwrap();
    assert_eq!(resolve(dir.path(), &a, wp("https://evil.example.org/", "alice")).unwrap_err(), "vault");
}

#[cfg(windows)]
#[test]
fn update_keeps_drops_and_forgets_secrets() {
    let dir = tempfile::tempdir().unwrap();
    let id = add(dir.path(), with(wp("https://a.example.org/", "alice"), "password", PW), true);
    let edit = |settings: Value, remember: bool| {
        save(dir.path(), Input { id: id.clone(), name: "Renamed".into(), settings, remember }).unwrap()
    };
    // blank password + same binding keeps it
    let v = edit(wp("https://a.example.org/", "alice"), true);
    assert_eq!(v["stored"]["password"], true);
    assert_eq!(resolve(dir.path(), &id, wp("https://a.example.org/", "alice")).unwrap()["password"], PW);
    // changing the site drops the stored password
    let v = edit(wp("https://b.example.org/", "alice"), true);
    assert_eq!(v["stored"]["password"], false);
    assert_eq!(resolve(dir.path(), &id, wp("https://b.example.org/", "alice")).unwrap()["password"], "");
    // unticking remember erases it
    edit(with(wp("https://b.example.org/", "alice"), "password", PW), true);
    let v = edit(wp("https://b.example.org/", "alice"), false);
    assert_eq!(v["stored"]["password"], false);
    assert!(!raw(dir.path()).contains("\"password\""));
    // delete
    delete(dir.path(), &id).unwrap();
    assert!(list(dir.path()).unwrap().is_empty());
    assert_eq!(delete(dir.path(), &id).unwrap_err(), "account");
}

#[test]
fn invalid_settings_rejected() {
    let dir = tempfile::tempdir().unwrap();
    let bad = [
        wp("http://a.example.org/", "alice"),
        wp("https://u:p@a.example.org/", "alice"),
        wp("https://a.example.org/?x=1", "alice"),
        wp("https://a.example.org/", ""),
        wp("https://a.example.org/", "a:b"),
        with(wp("https://a.example.org/", "alice"), "route", "sftp"),
        with(ftps("ftps"), "host", "user@ftp.example.org"),
        json!("not an object"),
    ];
    for s in bad {
        assert!(save(dir.path(), Input { id: String::new(), name: "x".into(), settings: s, remember: false }).is_err());
    }
    assert_eq!(
        save(dir.path(), Input { id: String::new(), name: " ".into(), settings: wp("https://a.example.org/", "a"), remember: false })
            .unwrap_err(),
        "name"
    );
    assert!(!dir.path().join(FILE).exists());
}
