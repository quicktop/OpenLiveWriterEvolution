//! SFTP route, pinned host key, `verify` flag and `settings_for`. Local files only.
use super::*;

const SECRET: &str = "dummy-sftp-secret-9012";

fn key(c: char) -> String {
    format!("SHA256:{}", c.to_string().repeat(43))
}
fn sftp(pin: &str) -> Value {
    json!({"site":"https://blog.example.org/","user":"alice","password":"","route":"sftp",
           "host":"sftp.example.org","port":22,"login":"up","secret":"","folder":"/srv/img",
           "public":"https://cdn.example.org/img/","fingerprint":pin,"verify":true})
}
fn add(root: &Path, settings: Value, remember: bool) -> String {
    save(root, Input { id: String::new(), name: "SFTP".into(), settings, remember }).unwrap()["id"]
        .as_str()
        .unwrap()
        .to_owned()
}

#[test]
fn sftp_settings_are_validated_and_normalised() {
    let dir = tempfile::tempdir().unwrap();
    let raw = format!(" sha256:{}= ", "A".repeat(43));
    let mut first = sftp(&raw);
    first["port"] = json!(0);
    let id = add(dir.path(), first, false);
    let s = &list(dir.path()).unwrap()[0]["settings"];
    assert_eq!(s["route"], "sftp");
    assert_eq!(s["port"], 22, "SFTP default port");
    assert_eq!(s["fingerprint"], key('A'));
    assert_eq!(s["verify"], true);
    // A malformed pin is refused; a blank one may be saved and fetched later.
    for bad in ["SHA256:short", "MD5:aa:bb:cc", &format!("SHA256:{}", "*".repeat(43))] {
        let r = save(dir.path(), Input { id: id.clone(), name: "x".into(), settings: sftp(bad), remember: false });
        assert_eq!(r.unwrap_err(), "hostkey", "{bad}");
    }
    let v = save(dir.path(), Input { id: id.clone(), name: "x".into(), settings: sftp(""), remember: false }).unwrap();
    assert_eq!(v["settings"]["fingerprint"], "");
    // Other routes never keep a pin; WordPress media never keeps `verify`.
    let mut ftps = sftp(&key('A'));
    ftps["route"] = json!("ftps");
    ftps["port"] = json!(0);
    let v = save(dir.path(), Input { id: id.clone(), name: "x".into(), settings: ftps, remember: false }).unwrap();
    assert_eq!((v["settings"]["fingerprint"].as_str(), v["settings"]["port"].as_u64()), (Some(""), Some(21)));
    assert_eq!(v["settings"]["verify"], true);
    let mut wp = sftp("");
    wp["route"] = json!("wp");
    let v = save(dir.path(), Input { id, name: "x".into(), settings: wp, remember: false }).unwrap();
    assert_eq!(v["settings"]["verify"], false);
}

#[cfg(windows)]
#[test]
fn sftp_secret_is_bound_to_route_target_and_pin() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = sftp(&key('A'));
    s["secret"] = json!(SECRET);
    let id = add(dir.path(), s, true);
    assert!(!fs::read_to_string(dir.path().join(FILE)).unwrap().contains(SECRET));
    let r = resolve(dir.path(), &id, sftp(&format!("sha256:{}", "A".repeat(43)))).unwrap();
    assert_eq!(r["secret"], SECRET);
    // Another pin, no pin, another route or host: never filled.
    for (k, v) in [
        ("fingerprint", json!(key('B'))),
        ("fingerprint", json!("")),
        ("route", json!("ftp")),
        ("route", json!("ftps")),
        ("host", json!("evil.example.org")),
        ("port", json!(2222)),
        ("login", json!("root")),
    ] {
        let mut s = sftp(&key('A'));
        s[k] = v;
        assert_eq!(resolve(dir.path(), &id, s).unwrap_err(), "account", "{k}");
    }
    // Saving a new pin without the password again forgets the old secret.
    let v = save(dir.path(), Input { id: id.clone(), name: "SFTP".into(), settings: sftp(&key('B')), remember: true }).unwrap();
    assert_eq!(v["stored"]["secret"], false);
    assert_eq!(resolve(dir.path(), &id, sftp(&key('B'))).unwrap()["secret"], "");
}

#[cfg(windows)]
#[test]
fn ftp_bindings_are_unchanged_so_old_secrets_still_resolve() {
    // A pre-SFTP accounts.json: no fingerprint / verify keys, FTPS secret bound the old way.
    let dir = tempfile::tempdir().unwrap();
    let id = uuid::Uuid::new_v4().to_string();
    let settings: Map<String, Value> = serde_json::from_value(json!({
        "site":"https://blog.example.org/","user":"alice","route":"ftps","host":"ftp.example.org",
        "port":990,"login":"up","folder":"/img","public":"https://cdn.example.org/img/"}))
    .unwrap();
    let old = json!(["ftp-secret","https://blog.example.org/","alice","ftps","ftp.example.org",990,"up"]).to_string();
    let blob = STANDARD.encode(vault::protect(SECRET.as_bytes(), &entropy(&id, &old)).unwrap());
    store(dir.path(), &Book { accounts: vec![Stored { id: id.clone(), name: "Old".into(), settings, remember: true, password: None, secret: Some(blob) }] }).unwrap();
    let listed = list(dir.path()).unwrap();
    assert_eq!((listed[0]["settings"]["fingerprint"].as_str(), listed[0]["settings"]["verify"].as_bool()), (Some(""), Some(false)));
    let mut req = sftp("");
    req["route"] = json!("ftps");
    req["host"] = json!("ftp.example.org");
    req["port"] = json!(990);
    req["folder"] = json!("/img");
    assert_eq!(resolve(dir.path(), &id, req).unwrap()["secret"], SECRET);
}

#[test]
fn settings_for_returns_saved_settings_without_secrets() {
    let dir = tempfile::tempdir().unwrap();
    let mut s = sftp(&key('A'));
    s["password"] = json!("typed-wp-password");
    s["secret"] = json!(SECRET);
    let id = add(dir.path(), s, false);
    let v = settings_for(dir.path(), &id).unwrap();
    assert_eq!((v["password"].as_str(), v["secret"].as_str()), (Some(""), Some("")));
    assert_eq!((v["route"].as_str(), v["host"].as_str()), (Some("sftp"), Some("sftp.example.org")));
    assert_eq!(v["fingerprint"], key('A'));
    assert!(!v.to_string().contains(SECRET));
    // Round trip through resolve keeps blanks when nothing is remembered.
    assert_eq!(resolve(dir.path(), &id, v).unwrap()["secret"], "");
    for bad in ["", "../x", "not-a-uuid", &uuid::Uuid::new_v4().to_string()] {
        assert_eq!(settings_for(dir.path(), bad).unwrap_err(), "account", "{bad}");
    }
}
