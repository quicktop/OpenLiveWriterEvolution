//! Damaged originals versus temporary read failures. Synthetic pictures in
//! temporary directories only. 原圖損壞與暫時性錯誤的區分，全部使用合成資料。
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

fn picture(seed: u8) -> String {
    let bytes: Vec<u8> = (0..2_000u32).map(|i| (i as u8).wrapping_mul(17) ^ seed).collect();
    format!("data:image/png;base64,{}", STANDARD.encode(bytes))
}

fn db(root: &Path) -> Connection {
    Connection::open(root.join(DATABASE)).unwrap()
}

fn code(root: &Path, src: &str) -> String {
    original_message(original_of(root, src).unwrap_err())
}

/// Every stored original, column by column, whatever its type.
fn rows(root: &Path) -> Vec<String> {
    db(root)
        .prepare(
            "SELECT quote(key)||quote(head)||quote(hash)||quote(text)||quote(stored)
             FROM originals ORDER BY key",
        )
        .unwrap()
        .query_map([], |r| r.get(0))
        .unwrap()
        .map(Result::unwrap)
        .collect()
}
#[test]
fn proven_damage_is_reported_and_left_untouched() {
    for damage in [
        "DELETE FROM blobs",
        "UPDATE blobs SET data=x'00'",
        "UPDATE blobs SET data='text'",
        "UPDATE originals SET head=NULL",
        "UPDATE originals SET head='http://x/'",
        "UPDATE originals SET head=NULL,hash=NULL,text=''",
        "UPDATE originals SET head=NULL,hash=NULL,text=x'ff'",
    ] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let (processed, original) = (picture(1), picture(2));
        remember_original(root, &processed, &original).unwrap();
        db(root).execute_batch(damage).unwrap();
        let before = rows(root);
        assert_eq!(code(root, &processed), "damaged-original", "{damage}");
        assert_eq!(code(root, &processed), "damaged-original", "still damaged: {damage}");
        // Recording again never replaces the damaged entry.
        assert!(!remember_original(root, &processed, &picture(3)).unwrap());
        assert_eq!(code(root, &processed), "damaged-original", "{damage}");
        assert_eq!(rows(root), before);
        // Other pictures are unaffected.
        assert_eq!(original_of(root, &picture(4)).unwrap(), None);
        assert!(remember_original(root, &picture(4), &processed).unwrap());
        assert_eq!(original_of(root, &picture(4)).unwrap().as_deref(), Some(processed.as_str()));
    }
}

#[test]
fn errors_without_proof_are_not_called_damage() {
    let busy = rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_BUSY),
        None,
    );
    let io_read = rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_IOERR_READ),
        None,
    );
    for e in [original_sql(busy), original_sql(io_read), io::ErrorKind::InvalidData.into(),
        io::ErrorKind::PermissionDenied.into(), io::ErrorKind::NotFound.into()]
    {
        assert!(!original_message(e).starts_with("damaged"));
    }
}

#[test]
fn a_corrupt_database_is_not_blamed_on_the_picture() {
    let corrupt = rusqlite::Error::SqliteFailure(
        rusqlite::ffi::Error::new(rusqlite::ffi::SQLITE_CORRUPT),
        None,
    );
    assert_eq!(original_message(original_sql(corrupt)), "damaged-library");
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join(DATABASE), vec![b'x'; 8192]).unwrap();
    assert_eq!(code(dir.path(), &picture(1)), "damaged-library");
}

#[test]
fn reinserting_the_source_file_works_without_overwriting_the_damaged_bytes() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (first, second, original) = (picture(1), picture(3), picture(2));
    remember_original(root, &first, &original).unwrap();
    db(root).execute_batch("UPDATE blobs SET data=x'00'").unwrap();
    // The same source picture hashes to the damaged blob.
    assert!(remember_original(root, &second, &original).unwrap());
    assert_eq!(original_of(root, &second).unwrap().as_deref(), Some(original.as_str()));
    assert_eq!(code(root, &first), "damaged-original");
    let data: Vec<u8> = db(root).query_row("SELECT data FROM blobs", [], |r| r.get(0)).unwrap();
    assert_eq!(data, [0]);
}
