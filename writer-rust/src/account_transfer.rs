//! Transfer one profile, independently of backups. Only ciphertext crosses IPC.
use super::*;
use crate::backup::{cng, key_from, password_problem};
const MAGIC: &[u8; 8] = b"OLWACCT1";
const MAX: usize = 1 << 20;
const ROUNDS: u32 = 600_000;

pub(super) fn run(
    root: &Path,
    pass: &str,
    id: Option<String>,
    file: Option<String>,
) -> Result<String> {
    if password_problem(pass).is_some() {
        return Err("password");
    }
    match (id, file) {
        (Some(id), None) => {
            let a = list(root)?
                .into_iter()
                .find(|a| a["id"] == id)
                .ok_or("account")?;
            let settings = resolve(root, &id, a["settings"].clone())?;
            let mut data =
                serde_json::to_vec(&(a["name"].clone(), settings, a["remember"].clone()))
                    .map_err(|_| "account")?;
            let mut salt = [0; 16];
            let mut nonce = [0; 12];
            cng::random(&mut salt)?;
            cng::random(&mut nonce)?;
            let key = key_from(pass, &salt, ROUNDS)?;
            let sealed = key.seal(&nonce, MAGIC, &data);
            data.fill(0);
            let mut out = MAGIC.to_vec();
            out.extend(salt);
            out.extend(nonce);
            out.extend(sealed?);
            let text = STANDARD.encode(out);
            if text.len() > MAX {
                return Err("size");
            }
            Ok(text)
        }
        (None, Some(text)) if text.len() <= MAX => {
            let data = STANDARD.decode(text).map_err(|_| "file")?;
            if data.len() < 52 || !data.starts_with(MAGIC) {
                return Err("file");
            }
            let key = key_from(pass, data[8..24].try_into().unwrap(), ROUNDS)?;
            let mut bytes = key.open(data[24..36].try_into().unwrap(), MAGIC, &data[36..])?;
            let parsed = serde_json::from_slice::<(String, Value, bool)>(&bytes);
            bytes.fill(0);
            let (name, settings, remember) = parsed.map_err(|_| "file")?;
            // Never take an account ID from an imported file.
            save(
                root,
                Input {
                    id: String::new(),
                    name: name.clone(),
                    settings,
                    remember,
                },
            )?;
            Ok(name)
        }
        _ => Err("file"),
    }
}

#[cfg(all(test, windows))]
#[test]
fn encrypted_copy_rejects_bad_password_and_damage_without_touching_profiles() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let a=save(root,Input{id:String::new(),name:"Move".into(),remember:true,settings:json!({"site":"https://test.invalid","user":"test","password":"fixture credential","route":"wp"})}).unwrap();
    let file = run(
        root,
        "test only pass",
        Some(a["id"].as_str().unwrap().into()),
        None,
    )
    .unwrap();
    let mut bytes = STANDARD.decode(&file).unwrap();
    assert!(!String::from_utf8_lossy(&bytes).contains("fixture credential"));
    *bytes.last_mut().unwrap() ^= 1;
    assert!(run(root, "test only pass", None, Some(STANDARD.encode(bytes))).is_err());
    assert!(run(root, "wrong password", None, Some(file.clone())).is_err());
    assert_eq!(list(root).unwrap().len(), 1);
    run(root, "test only pass", None, Some(file)).unwrap();
    let accounts = list(root).unwrap();
    assert_eq!(accounts.len(), 2);
    let copy = accounts.iter().find(|b| b["id"] != a["id"]).unwrap();
    assert_eq!(
        resolve(root, copy["id"].as_str().unwrap(), copy["settings"].clone()).unwrap()["password"],
        "fixture credential"
    );
}
