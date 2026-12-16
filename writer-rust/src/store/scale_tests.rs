//! Alpha 27 #7: large-library behaviour of the draft store. Synthetic
//! fixtures in temporary folders only; no user data, no network.
//! 大型文章庫測試：分頁索引、唯讀快速開啟、健康檢查與最佳化，全部使用暫存目錄。
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::time::Instant;

const DRAFTS: usize = 2_500;

fn picture(seed: u8) -> String {
    let bytes: Vec<u8> = (0..2048).map(|i| (i as u8).wrapping_mul(31) ^ seed).collect();
    format!("data:image/png;base64,{}", STANDARD.encode(bytes))
}

/// A library of `n` drafts written in one transaction (the per-save path is
/// covered elsewhere); every 10th draft mentions 關鍵字 and every 50th
/// carries an inline picture shared with its neighbours.
fn fixture(n: usize) -> (tempfile::TempDir, std::path::PathBuf) {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Drafts");
    let first = save(&root, Draft { id: String::new(), title: "seed".into(), html: "<p>seed</p>".into(), revision: 0, updated: 0 }).unwrap();
    let (mut db, _) = open(&root).unwrap();
    let tx = db.transaction().unwrap();
    for i in 1..n {
        let body = if i % 10 == 0 { "關鍵字 alpha" } else { "ordinary text" };
        let img = if i % 50 == 0 { format!("<img src=\"{}\">", picture((i / 100) as u8)) } else { String::new() };
        let d = Draft {
            id: Uuid::new_v4().to_string(),
            title: format!("文章 {i:05}"),
            html: format!("<p>{body} {i}</p>{img}{}", "<p>filler paragraph</p>".repeat(20)),
            revision: 1,
            updated: 1_000_000 + i as u64,
        };
        let packed = pack(&tx, &d.html).unwrap();
        put(&tx, &d, &packed).unwrap();
        remember(&tx, &d, &packed, "save").unwrap();
    }
    tx.commit().unwrap();
    assert_eq!(load(&root, &first.id).unwrap().title, "seed");
    (tmp, root)
}

#[test]
fn scale_index_pages_are_complete_ordered_and_bodiless() {
    let (_tmp, root) = fixture(DRAFTS);
    let started = Instant::now();
    let first = index_page(&root, "", 0, 0).unwrap();
    assert_eq!(first.drafts.len(), 1, "limit clamps to at least 1");
    assert_eq!(first.total, DRAFTS as u64);
    let mut seen = std::collections::HashSet::new();
    let mut last = u64::MAX;
    let mut offset = 0;
    loop {
        let page = index_page(&root, "  ", offset, 1_000).unwrap();
        assert!(page.drafts.len() <= MAX_PAGE as usize);
        assert_eq!(page.total, DRAFTS as u64);
        for d in &page.drafts {
            assert!(d.updated <= last, "newest first");
            last = d.updated;
            assert!(seen.insert(d.id.clone()), "no overlap between pages");
        }
        if page.drafts.is_empty() {
            break;
        }
        offset += page.drafts.len() as u64;
    }
    assert_eq!(seen.len(), DRAFTS);
    // Paging the whole library stays far below any interactive budget even
    // on slow CI disks; printed for the parent's performance notes.
    eprintln!("paged {DRAFTS} summaries in {:?}", started.elapsed());
    // No body crosses IPC: the summary has exactly four fields.
    let json = serde_json::to_value(&first.drafts[0]).unwrap();
    assert_eq!(json.as_object().unwrap().len(), 4);
}

#[test]
fn scale_query_totals_match_search() {
    let (_tmp, root) = fixture(600);
    for q in ["關鍵字", "alpha", "字", "文章 0001", "nothing-here"] {
        let page = index_page(&root, q, 0, MAX_PAGE).unwrap();
        let mut hits = Vec::new();
        let mut offset = 0;
        loop {
            let h = search(&root, q, offset, MAX_PAGE).unwrap();
            if h.is_empty() {
                break;
            }
            offset += h.len() as u64;
            hits.extend(h);
        }
        assert_eq!(page.total, hits.len() as u64, "{q}");
        let ids: Vec<_> = page.drafts.iter().map(|d| d.id.as_str()).collect();
        let expected: Vec<_> = hits.iter().take(ids.len()).map(|h| h.id.as_str()).collect();
        assert_eq!(ids, expected, "same order as search_drafts for {q}");
    }
    assert_eq!(index_page(&root, "關鍵字", 0, 10).unwrap().total, 59);
    // Empty-query search still returns a short excerpt.
    let hit = &search(&root, "", 1, 1).unwrap()[0]; // [0] is the newest: "seed"
    assert!(hit.excerpt.starts_with("ordinary text 599") && hit.excerpt.chars().count() <= 161, "{}", hit.excerpt);
}

#[test]
fn scale_open_skips_write_lock_when_nothing_changed() {
    let (_tmp, root) = fixture(50);
    let db = Connection::open(root.join(DATABASE)).unwrap();
    assert_eq!(ready(&db, &candidates(&root).unwrap()).unwrap(), Some(0));
    // Another writer holds the write lock: reads must not wait for it.
    let writer = Connection::open(root.join(DATABASE)).unwrap();
    writer.execute_batch("BEGIN IMMEDIATE; UPDATE drafts SET title=title;").unwrap();
    let started = Instant::now();
    assert_eq!(index_page(&root, "", 0, 5).unwrap().total, 50);
    assert_eq!(search(&root, "seed", 0, 5).unwrap().len(), 1);
    assert!(started.elapsed() < Duration::from_secs(5), "reads were blocked by a writer");
    writer.execute_batch("ROLLBACK").unwrap();
    // A new legacy JSON file forces the import path again.
    let legacy = Draft { id: Uuid::new_v4().to_string(), title: "legacy".into(), html: "<p>old</p>".into(), revision: 3, updated: 9 };
    fs::write(root.join(format!("{}.json", legacy.id)), serde_json::to_vec(&legacy).unwrap()).unwrap();
    fs::write(root.join("broken.json"), b"{").unwrap();
    assert_eq!(ready(&db, &candidates(&root).unwrap()).unwrap(), None);
    let page = index_page(&root, "legacy", 0, 5).unwrap();
    assert_eq!((page.total, page.skipped), (1, 1));
    assert_eq!(ready(&db, &candidates(&root).unwrap()).unwrap(), Some(1));
}

#[test]
fn scale_old_database_gets_listing_index_once() {
    let (_tmp, root) = fixture(5);
    let db = Connection::open(root.join(DATABASE)).unwrap();
    db.execute_batch("DROP INDEX drafts_by_updated").unwrap();
    assert_eq!(ready(&db, &candidates(&root).unwrap()).unwrap(), None);
    assert_eq!(index_page(&root, "", 0, 50).unwrap().total, 5);
    assert!(ready(&db, &candidates(&root).unwrap()).unwrap().is_some());
    let plan: String = db
        .query_row("EXPLAIN QUERY PLAN SELECT id FROM drafts ORDER BY updated DESC, id LIMIT 5", [], |r| r.get(3))
        .unwrap();
    assert!(plan.contains("drafts_by_updated"), "{plan}");
}

#[test]
fn scale_large_single_draft_round_trips() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path();
    let html = format!("{}<img src=\"{}\">", "<p>長段落 long paragraph</p>".repeat(150_000), picture(7));
    let saved = save(root, Draft { id: String::new(), title: "巨大".into(), html: html.clone(), revision: 0, updated: 0 }).unwrap();
    assert!(html.len() > 4 << 20);
    assert_eq!(load(root, &saved.id).unwrap().html, html);
    let page = index_page(root, "巨大", 0, 1).unwrap();
    assert_eq!((page.total, page.drafts[0].id.as_str()), (1, saved.id.as_str()));
    let stats = health::stats(root).unwrap();
    assert_eq!((stats.drafts, stats.history, stats.blobs, stats.indexed), (1, 1, 1, 1));
}

#[test]
fn scale_health_finds_and_optimize_repairs() {
    let (_tmp, root) = fixture(120);
    let db = health::read_only(&root).unwrap();
    assert!(health::problems(&db).is_empty(), "{:?}", health::problems(&db));
    drop(db);
    let rw = Connection::open(root.join(DATABASE)).unwrap();
    rw.execute_batch("DELETE FROM docs WHERE id IN (SELECT id FROM drafts ORDER BY updated LIMIT 3);").unwrap();
    let hash: String = rw.query_row("SELECT hash FROM blobs LIMIT 1", [], |r| r.get(0)).unwrap();
    rw.execute("DELETE FROM blobs WHERE hash=?1", [&hash]).unwrap();
    drop(rw);
    let problems = health::problems(&health::read_only(&root).unwrap());
    assert!(problems.contains(&format!("missing-blob:{hash}")), "{problems:?}");
    assert!(problems.contains(&"search-index:3".to_owned()), "{problems:?}");
    let before = health::stats(&root).unwrap();
    assert_eq!(before.indexed, 117);
    let done = health::optimize(&root, true).unwrap();
    assert_eq!((done.reindexed, done.vacuumed), (3, true));
    assert_eq!(done.after.indexed, 120);
    assert_eq!(done.after.drafts, before.drafts, "optimize never removes drafts");
    assert_eq!(done.after.history, before.history);
    assert_eq!(index_page(&root, "", 0, 1).unwrap().total, 120);
    // The missing picture cannot be invented; it is still reported.
    let left = health::problems(&health::read_only(&root).unwrap());
    assert_eq!(left, vec![format!("missing-blob:{hash}")]);
}

#[test]
fn scale_health_is_read_only_and_never_creates_a_library() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Drafts");
    fs::create_dir(&root).unwrap();
    assert_eq!(health::stats(&root).unwrap_err().kind(), io::ErrorKind::NotFound);
    assert!(health::optimize(&root, false).is_err());
    assert!(!root.join(DATABASE).exists());
    assert!(health::disk_space(&root.join("not").join("yet")).map_or(true, |(free, total)| free <= total));
}
