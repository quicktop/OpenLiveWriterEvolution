//! Schema 2 tests: image extraction/dedup, 1 → 2 migration, FTS5 search and
//! kept originals. Everything runs in temporary directories with fixtures.
//! 第 2 版結構測試：圖片抽出去重、遷移、全文檢索與原圖對照，全部使用暫存目錄。
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};

fn picture(seed: u8, len: usize) -> String {
    let bytes: Vec<u8> = (0..len).map(|i| (i as u8).wrapping_mul(17) ^ seed).collect();
    format!("data:image/png;base64,{}", STANDARD.encode(bytes))
}

fn new(title: &str, html: &str) -> Draft {
    Draft {
        id: String::new(),
        title: title.into(),
        html: html.into(),
        revision: 0,
        updated: 0,
    }
}

fn db(root: &Path) -> Connection {
    Connection::open(root.join(DATABASE)).unwrap()
}

fn count(root: &Path, table: &str) -> i64 {
    db(root)
        .query_row(&format!("SELECT COUNT(*) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

fn largest_html(root: &Path, table: &str) -> i64 {
    db(root)
        .query_row(&format!("SELECT MAX(LENGTH(html)) FROM {table}"), [], |r| r.get(0))
        .unwrap()
}

fn ids(hits: &[Hit]) -> Vec<&str> {
    hits.iter().map(|h| h.title.as_str()).collect()
}

#[test]
fn inline_images_are_stored_once_and_returned_verbatim() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let a = picture(1, 30_000);
    let b = picture(2, 30_000);
    let html1 = format!("<p>甲</p><img src=\"{a}\" alt=\"一\"><img src=\"{a}\">\r\n<!--more-->");
    let html2 = format!("<figure><img src='{a}'><img src='{b}'></figure>");
    let one = save(root, new("one", &html1)).unwrap();
    let two = save(root, new("two", &html2)).unwrap();
    let mut edit = one.clone();
    edit.title = "one edited".into();
    let edited = save(root, edit).unwrap();

    assert_eq!(count(root, "blobs"), 2);
    assert!(largest_html(root, "drafts") < 400);
    assert!(largest_html(root, "history") < 400);
    assert_eq!(load(root, &one.id).unwrap().html, html1);
    assert_eq!(read(&root.join(format!("{}.json", two.id))).unwrap().html, html2);
    let lib = list(root).unwrap();
    assert_eq!(lib.drafts.len(), 2);
    assert!(lib.drafts.iter().any(|d| d.html == html1));
    assert!(lib.drafts.iter().any(|d| d.html == html2));
    let versions = history(root, &one.id).unwrap();
    assert_eq!(versions.len(), 2);
    assert_eq!((versions[0].revision, versions[0].html.as_str()), (edited.revision, html1.as_str()));
    assert_eq!(versions[1].html, html1);
}

#[test]
fn unusual_data_urls_round_trip_untouched() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let a = picture(3, 3_000);
    let payload = &a["data:image/png;base64,".len()..];
    let html = format!(
        "<img src=\"data:image/png;base64,{}\n{}\"><img src=\"Data:Image/JPEG;Base64,{payload}\">\
         <img src=\"data:image/svg+xml;charset=utf-8,%3Csvg%3E\"><code>data:image/png;base64,</code>",
        &payload[..100],
        &payload[100..]
    );
    let d = save(root, new("odd", &html)).unwrap();
    assert_eq!(load(root, &d.id).unwrap().html, html);
    assert_eq!(count(root, "blobs"), 1);
}

#[test]
fn missing_blob_is_reported_not_silently_dropped() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let d = save(root, new("x", &format!("<img src=\"{}\">", picture(4, 2_000)))).unwrap();
    db(root).execute("DELETE FROM blobs", []).unwrap();
    assert_eq!(load(root, &d.id).unwrap_err().kind(), io::ErrorKind::InvalidData);
}

/// Builds a schema 1 database exactly as the previous build wrote it.
fn schema_one(root: &Path, rows: &[(&str, &str, &str, u64)]) {
    fs::create_dir_all(root).unwrap();
    let c = db(root);
    c.execute_batch(
        "CREATE TABLE drafts(id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, html TEXT NOT NULL,
            revision INTEGER NOT NULL CHECK(revision>0), updated INTEGER NOT NULL);
         CREATE TABLE history(seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL,
            revision INTEGER NOT NULL, title TEXT NOT NULL, html TEXT NOT NULL,
            updated INTEGER NOT NULL, hash TEXT NOT NULL, origin TEXT NOT NULL,
            stored INTEGER NOT NULL, UNIQUE(id,hash));
         CREATE INDEX history_by_id ON history(id,revision);
         CREATE TABLE imports(name TEXT PRIMARY KEY NOT NULL, length INTEGER NOT NULL,
            modified INTEGER NOT NULL, outcome TEXT NOT NULL);
         PRAGMA user_version=1;",
    )
    .unwrap();
    for &(id, title, html, revision) in rows {
        let d = Draft {
            id: id.into(),
            title: title.into(),
            html: html.into(),
            revision,
            updated: revision * 1000,
        };
        c.execute(
            "INSERT INTO history(id,revision,title,html,updated,hash,origin,stored)
             VALUES(?1,?2,?3,?4,?5,?6,'save',0)",
            params![d.id, revision as i64, d.title, d.html, d.updated as i64, hash(&d)],
        )
        .unwrap();
        c.execute(
            "INSERT INTO drafts(id,title,html,revision,updated) VALUES(?1,?2,?3,?4,?5)
             ON CONFLICT(id) DO UPDATE SET title=excluded.title,html=excluded.html,
             revision=excluded.revision,updated=excluded.updated",
            params![d.id, d.title, d.html, revision as i64, d.updated as i64],
        )
        .unwrap();
    }
}

#[test]
fn schema_one_is_upgraded_in_place_without_loss() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let id = Uuid::new_v4().to_string();
    let other = Uuid::new_v4().to_string();
    let img = picture(5, 20_000);
    let v1 = format!("<p>舊版本 alpha</p><img src=\"{img}\">");
    let v2 = format!("<p>新版本 beta</p><img src=\"{img}\"><img src=\"{img}\">");
    schema_one(
        root,
        &[(&id, "第一版", &v1, 1), (&id, "第二版", &v2, 2), (&other, "plain", "<p>無圖 gamma</p>", 1)],
    );
    let before = count(root, "history");

    let lib = list(root).unwrap();
    assert_eq!(lib.drafts.len(), 2);
    let version: i64 = db(root).query_row("PRAGMA user_version", [], |r| r.get(0)).unwrap();
    assert_eq!(version, SCHEMA);
    assert_eq!(count(root, "blobs"), 1);
    assert_eq!(count(root, "history"), before);
    assert!(largest_html(root, "history") < 200);
    let current = load(root, &id).unwrap();
    assert_eq!((current.title.as_str(), current.html.as_str(), current.revision), ("第二版", v2.as_str(), 2));
    let versions = history(root, &id).unwrap();
    assert_eq!(versions.iter().map(|v| v.html.as_str()).collect::<Vec<_>>(), vec![v2.as_str(), v1.as_str()]);

    // Saving after the upgrade continues the revision chain and keeps history unique.
    let mut edit = current.clone();
    edit.title = "第三版".into();
    let saved = save(root, edit).unwrap();
    assert_eq!(saved.revision, 3);
    assert_eq!(history(root, &id).unwrap().len(), 3);
    // Re-opening is idempotent.
    list(root).unwrap();
    assert_eq!(count(root, "blobs"), 1);
    assert_eq!(count(root, "history"), before + 1);
    assert_eq!(ids(&search(root, "beta", 0, 10).unwrap()), vec!["第三版"]);
    assert_eq!(ids(&search(root, "gamma", 0, 10).unwrap()), vec!["plain"]);
    assert!(search(root, "alpha", 0, 10).unwrap().is_empty(), "history is not searched");
}

#[test]
fn legacy_json_with_images_is_extracted_and_indexed() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let id = Uuid::new_v4().to_string();
    let html = format!("<p>舊檔匯入</p><img src=\"{}\">", picture(6, 5_000));
    let d = Draft { id: id.clone(), title: "json".into(), html: html.clone(), revision: 4, updated: 9 };
    let bytes = serde_json::to_vec(&d).unwrap();
    fs::write(root.join(format!("{id}.json")), &bytes).unwrap();
    assert_eq!(search(root, "匯入", 0, 10).unwrap()[0].id, id);
    assert_eq!(load(root, &id).unwrap().html, html);
    assert_eq!(count(root, "blobs"), 1);
    assert_eq!(fs::read(root.join(format!("{id}.json"))).unwrap(), bytes);
}

#[test]
fn search_is_paged_ranked_and_handles_cjk_and_punctuation() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let img = picture(7, 4_000);
    // `updated` has millisecond resolution; keep the newest-first order unambiguous.
    let pause = || std::thread::sleep(Duration::from_millis(5));
    save(root, new("Rust 筆記", "<p>學習 <b>Ru</b>st 與 SQLite 全文檢索</p>")).unwrap();
    pause();
    save(root, new("旅遊", &format!("<p>台北一日遊 100% 開心_心情</p><img src=\"{img}\">"))).unwrap();
    pause();
    let mut third = save(root, new("草稿", "<p>Hello &amp; <i>World</i></p><script>secret()</script>")).unwrap();

    // Two-character Chinese terms use LIKE; longer ones MATCH; ASCII is case-insensitive.
    assert_eq!(ids(&search(root, "台北", 0, 10).unwrap()), vec!["旅遊"]);
    assert_eq!(ids(&search(root, "全文檢索", 0, 10).unwrap()), vec!["Rust 筆記"]);
    assert_eq!(ids(&search(root, "rust sqlite", 0, 10).unwrap()), vec!["Rust 筆記"]);
    assert_eq!(ids(&search(root, "hello & world", 0, 10).unwrap()), vec!["草稿"]);
    assert!(search(root, "rust 旅遊", 0, 10).unwrap().is_empty());
    assert_eq!(ids(&search(root, "100%", 0, 10).unwrap()), vec!["旅遊"]);
    assert_eq!(ids(&search(root, "_", 0, 10).unwrap()), vec!["旅遊"]);
    assert!(search(root, "%%", 0, 10).unwrap().is_empty());
    assert!(search(root, "\"\" OR *", 0, 10).unwrap().is_empty());
    assert!(search(root, "secret", 0, 10).unwrap().is_empty(), "scripts are not indexed");
    assert!(search(root, "iVBOR", 0, 10).unwrap().is_empty());
    assert!(search(root, &img[22..60], 0, 10).unwrap().is_empty(), "image data is not indexed");

    let hit = &search(root, "SQLite", 0, 10).unwrap()[0];
    assert!(hit.excerpt.contains("SQLite"));
    assert!(hit.revision == 1 && hit.updated > 0);

    // Empty query: every draft, newest first, paged.
    let page = search(root, "  ", 0, 2).unwrap();
    assert_eq!(page.len(), 2);
    assert_eq!(page[0].title, "草稿");
    let rest = search(root, "", 2, 2).unwrap();
    assert_eq!(rest.len(), 1);
    assert!(search(root, "", 10, 2).unwrap().is_empty());
    assert_eq!(search(root, "", 0, 0).unwrap().len(), 1, "limit is clamped to at least 1");

    // The index follows saves: old text disappears, new text appears.
    third.title = "改名".into();
    third.html = "<p>Goodbye</p>".into();
    save(root, third).unwrap();
    assert!(search(root, "hello", 0, 10).unwrap().is_empty());
    assert_eq!(ids(&search(root, "goodbye", 0, 10).unwrap()), vec!["改名"]);
    assert_eq!(ids(&search(root, "改名", 0, 10).unwrap()), vec!["改名"]);
    assert_eq!(count(root, "search"), 3);
}

#[test]
fn search_ranks_better_matches_first() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    save(root, new("weak", "<p>writer appears once among many other words here</p>")).unwrap();
    save(root, new("writer writer", "<p>writer writer writer</p>")).unwrap();
    save(root, new("none", "<p>nothing</p>")).unwrap();
    assert_eq!(ids(&search(root, "writer", 0, 10).unwrap()), vec!["writer writer", "weak"]);
}

#[test]
fn load_reports_missing_and_invalid_ids() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    assert_eq!(load(root, &Uuid::new_v4().to_string()).unwrap_err().kind(), io::ErrorKind::NotFound);
    assert_eq!(load(root, "../x").unwrap_err().kind(), io::ErrorKind::InvalidInput);
    assert_eq!(message(io::ErrorKind::NotFound.into()), "missing");
    assert_eq!(message(io::ErrorKind::AlreadyExists.into()), "conflict");
}

#[test]
fn originals_are_permanent_deduplicated_and_null_when_missing() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let original = picture(8, 50_000);
    let processed = picture(9, 10_000);
    let other = picture(10, 10_000);
    assert_eq!(original_of(root, &processed).unwrap(), None);

    // The original is also used in a draft: stored only once.
    save(root, new("uses original", &format!("<img src=\"{original}\">"))).unwrap();
    assert!(remember_original(root, &processed, &original).unwrap());
    assert_eq!(count(root, "blobs"), 1);
    assert_eq!(original_of(root, &processed).unwrap().as_deref(), Some(original.as_str()));

    // First original wins; a header in another case maps to the same picture.
    assert!(!remember_original(root, &processed, &other).unwrap());
    let shouted = processed.replacen("data:image/png;base64", "DATA:IMAGE/PNG;BASE64", 1);
    assert_eq!(original_of(root, &shouted).unwrap().as_deref(), Some(original.as_str()));

    // Non-canonical data URLs are kept verbatim by exact string.
    let svg = "data:image/svg+xml;utf8,<svg xmlns='http://www.w3.org/2000/svg'/>";
    assert!(remember_original(root, svg, "data:image/svg+xml;utf8,<svg/>").unwrap());
    assert_eq!(original_of(root, svg).unwrap().as_deref(), Some("data:image/svg+xml;utf8,<svg/>"));

    assert_eq!(
        remember_original(root, "https://example.invalid/a.png", &original).unwrap_err().kind(),
        io::ErrorKind::InvalidInput
    );
    assert_eq!(
        remember_original(root, &other, "file:///c:/a.png").unwrap_err().kind(),
        io::ErrorKind::InvalidInput
    );
    assert_eq!(original_of(root, "blob:x").unwrap_err().kind(), io::ErrorKind::InvalidInput);

    // Survives re-opening and never affects drafts.
    assert_eq!(list(root).unwrap().drafts.len(), 1);
    assert_eq!(original_of(root, &processed).unwrap().as_deref(), Some(original.as_str()));
    assert_eq!(count(root, "originals"), 2);
}
