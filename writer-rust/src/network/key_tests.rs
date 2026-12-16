//! Key-file checks. Local temporary files only; the keys below are synthetic, not real.
use super::*;

fn openssh(cipher: &str) -> String {
    let mut body = b"openssh-key-v1\0".to_vec();
    body.extend((cipher.len() as u32).to_be_bytes());
    body.extend(cipher.as_bytes());
    body.extend([0u8; 24]);
    format!("-----BEGIN OPENSSH PRIVATE KEY-----\n{}\n-----END OPENSSH PRIVATE KEY-----\n", STANDARD.encode(body))
}
const PEM_PLAIN: &str = "-----BEGIN RSA PRIVATE KEY-----\nAAAA\n-----END RSA PRIVATE KEY-----\n";
const PEM_LOCKED: &str = "-----BEGIN RSA PRIVATE KEY-----\nProc-Type: 4,ENCRYPTED\nDEK-Info: AES-128-CBC,00\n\nAAAA\n-----END RSA PRIVATE KEY-----\n";
const ID: &str = "6f1d3c2e-0b5a-4f7e-9a51-2d3c4b5a6f70";

#[test]
fn upload_options_map_generated_names_and_preserve_explicit_paths() {
    let options = UploadOptions { folders: Folders::DatePost, cdn: None, pattern: None };
    let name = "my-post-20261215-01.png";
    assert_eq!(options.path(name), "2026/12/my-post/my-post-20261215-01.png");
    assert_eq!(options.path("picked/my-post-20261215-01.png"), "picked/my-post-20261215-01.png");
    assert_eq!(options.path("my-post-invalid-01.png"), "my-post-invalid-01.png");
    assert_eq!(UploadOptions::default().path(name), name);
}

#[test]
fn key_formats_are_classified_without_material_leaving() {
    assert_eq!(classify(&openssh("none")), Ok(("openssh", false)));
    assert_eq!(classify(&openssh("aes256-ctr")), Ok(("openssh", true)));
    assert_eq!(classify(PEM_PLAIN), Ok(("pem", false)));
    assert_eq!(classify(PEM_LOCKED), Ok(("pem", true)));
    assert_eq!(classify("-----BEGIN PRIVATE KEY-----\nAAAA\n-----END PRIVATE KEY-----"), Ok(("pkcs8", false)));
    assert_eq!(
        classify("-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----"),
        Ok(("pkcs8", true))
    );
    assert_eq!(classify(&format!("\u{feff}\n{}", openssh("none"))), Ok(("openssh", false)), "BOM / blank lines");
    assert_eq!(classify("PuTTY-User-Key-File-3: ssh-ed25519\n"), Err("ppk"));
    assert_eq!(classify("ssh-ed25519 AAAAC3Nz user@host"), Err("public"));
    assert_eq!(classify("-----BEGIN SSH2 PUBLIC KEY-----\n"), Err("public"));
    for bad in [
        "",
        "hello",
        "-----BEGIN OPENSSH PRIVATE KEY-----\nAAAA\n-----END OPENSSH PRIVATE KEY-----",
        "-----BEGIN OPENSSH PRIVATE KEY-----\nnot ended",
        "-----BEGIN RSA PRIVATE KEY-----\n-----END RSA PRIVATE KEY-----",
    ] {
        assert_eq!(classify(bad), Err("key"), "{bad:?}");
    }
}

#[test]
fn key_paths_must_be_local_absolute_files() {
    for bad in [
        "",
        "id_rsa",
        "..\\id_rsa",
        "C:\\keys\\..\\id_rsa",
        "\\\\server\\share\\id_rsa",
        "//server/share/id_rsa",
        "\\\\?\\C:\\id_rsa",
        "C:\\keys\\id\0rsa",
        "C:\\keys\\id\nrsa",
    ] {
        assert_eq!(local_path(bad), Err("key"), "{bad:?}");
    }
    let dir = tempfile::tempdir().unwrap();
    assert_eq!(inspect(dir.path().to_str().unwrap()), Err("key"), "folder");
    assert_eq!(inspect(dir.path().join("missing").to_str().unwrap()), Err("key"));
    let empty = dir.path().join("empty");
    fs::write(&empty, "").unwrap();
    assert_eq!(inspect(empty.to_str().unwrap()), Err("key"));
    let big = dir.path().join("big");
    fs::write(&big, vec![b'A'; MAX_KEY_BYTES as usize + 1]).unwrap();
    assert_eq!(inspect(big.to_str().unwrap()), Err("key"));
    let ok = dir.path().join("id_test");
    fs::write(&ok, openssh("aes256-ctr")).unwrap();
    let info = inspect(&format!("  {}  ", ok.display())).unwrap();
    assert_eq!((info.format, info.encrypted, info.path), ("openssh", true, ok.display().to_string()));
}

#[test]
fn key_store_keeps_paths_only_per_account() {
    let root = tempfile::tempdir().unwrap();
    let keys = tempfile::tempdir().unwrap();
    let k = keys.path().join("id_test");
    fs::write(&k, PEM_PLAIN).unwrap();
    assert_eq!(get(root.path(), ID), Ok(None));
    assert_eq!(get(root.path(), "not-an-id"), Err("account"));
    assert_eq!(set(root.path(), "not-an-id", Some(k.to_str().unwrap())), Err("account"));
    // A rejected file is not remembered.
    let ppk = keys.path().join("id.ppk");
    fs::write(&ppk, "PuTTY-User-Key-File-3: ssh-rsa\n").unwrap();
    assert_eq!(set(root.path(), ID, Some(ppk.to_str().unwrap())), Err("ppk"));
    assert!(!root.path().join(FILE).exists());

    let info = set(root.path(), ID, Some(k.to_str().unwrap())).unwrap().unwrap();
    assert_eq!(info.format, "pem");
    assert_eq!(get(root.path(), ID).unwrap().as_deref(), Some(k.to_str().unwrap()));
    let stored = fs::read_to_string(root.path().join(FILE)).unwrap();
    assert!(!stored.contains("AAAA") && !stored.contains("BEGIN"), "no key material on disk");

    let other = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
    set(root.path(), other, Some(k.to_str().unwrap())).unwrap();
    assert_eq!(prune(root.path(), &[other.to_owned()]), Ok(1));
    assert_eq!(get(root.path(), ID), Ok(None));
    assert_eq!(set(root.path(), other, Some("  ")), Ok(None));
    assert_eq!(get(root.path(), other), Ok(None));
}

#[test]
fn generated_upload_paths_stay_below_the_account_folder() {
    let name = "my-post-20261215-02.webp";
    assert_eq!(patterned("images/{year}/{month}/{slug}/{seq}.{ext}",name).unwrap(),"images/2026/12/my-post/02.webp");
    for pattern in ["../{seq}.{ext}", "/{seq}.{ext}", "{date}/{seq}.html", "{slug}.{ext}", "{other}/{seq}.{ext}", "x//{seq}.{ext}", "%2e%2e/{seq}.{ext}"] {
        assert!(patterned(pattern,name).is_err(),"{pattern}");
    }
}
