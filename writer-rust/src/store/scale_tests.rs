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

/// Bilingual articles of 1–12 KB visible text whose `updated` values repeat
/// in groups of three, so page order also depends on the id tie-break.
/// Words are drawn from a fixed pseudo-random sequence.
/// 中英文合成文章；更新時間每三篇相同，分頁必須依 id 穩定排序。
fn bilingual(n: usize) -> (tempfile::TempDir, std::path::PathBuf) {
    const ZH: [&str; 16] = [
        "軟體", "部落格", "編輯器", "文章", "圖片", "發布", "設定", "搜尋", "資料庫", "備份", "瀏覽器", "使用者", "功能", "更新",
        "網站", "台灣",
    ];
    const EN: [&str; 12] = [
        "WordPress", "editor", "writing", "database", "update", "picture", "layout", "Windows", "publish", "search", "article", "theme",
    ];
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Drafts");
    let (mut db, _) = open(&root).unwrap();
    let tx = db.transaction().unwrap();
    let mut x: u64 = 0x2545_F491_4F6C_DD1D;
    let mut next = move |m: usize| {
        x ^= x << 13;
        x ^= x >> 7;
        x ^= x << 17;
        (x % m as u64) as usize
    };
    for i in 0..n {
        let mut html = String::new();
        for _ in 0..4 + next(36) {
            html.push_str("<!-- wp:paragraph --><p class=\"wp-block-paragraph\">");
            for _ in 0..12 {
                html.push_str(ZH[next(ZH.len())]);
                html.push_str(["的", "與", "，", "可以"][next(4)]);
                html.push_str(EN[next(EN.len())]);
                html.push(' ');
            }
            html.push_str("</p><!-- /wp:paragraph -->");
        }
        if i % 97 == 0 {
            html.push_str("<p>稀有詞彙 needle 貓</p>");
        }
        if i % 1_000 == 0 {
            html.push_str("<p>罕字 100%_x</p>");
        }
        let d = Draft {
            id: Uuid::from_u128((next(usize::MAX) as u128) << 64 | i as u128).to_string(),
            title: format!("{} {} {i:05}", ZH[i % ZH.len()], EN[i % EN.len()]),
            html,
            revision: 1,
            updated: 1_700_000_000_000 + (i / 3) as u64,
        };
        put(&tx, &d, &(d.html.clone(), String::new())).unwrap();
    }
    tx.commit().unwrap();
    (tmp, root)
}

/// The alpha 65 statements, kept as the reference for order and totals.
/// alpha.65 的原始查詢，作為排序與總數的對照。
mod reference {
    use super::*;
    use rusqlite::types::Value;

    fn filter(query: &str) -> (String, Vec<Value>, bool) {
        let terms = search::terms(query);
        if terms.is_empty() {
            let from = " FROM drafts d LEFT JOIN docs m ON m.id=d.id LEFT JOIN search ON search.rowid=m.n WHERE 1";
            return (from.into(), Vec::new(), false);
        }
        let mut sql = String::from(" FROM search JOIN docs m ON m.n=search.rowid JOIN drafts d ON d.id=m.id WHERE 1");
        let mut values = Vec::new();
        let (long, short): (Vec<_>, Vec<_>) = terms.iter().partition(|t| t.chars().count() >= 3);
        if !long.is_empty() {
            sql.push_str(" AND search MATCH ?");
            let quoted: Vec<_> = long.iter().map(|t| format!("\"{}\"", t.replace('"', "\"\""))).collect();
            values.push(Value::Text(quoted.join(" AND ")));
        }
        for t in short {
            sql.push_str(" AND (search.title LIKE ? ESCAPE '\\' OR search.body LIKE ? ESCAPE '\\')");
            let escaped = t.replace('\\', "\\\\").replace('%', "\\%").replace('_', "\\_");
            values.extend([Value::Text(format!("%{escaped}%")), Value::Text(format!("%{escaped}%"))]);
        }
        (sql, values, !long.is_empty())
    }

    pub fn count(db: &Connection, query: &str) -> u64 {
        let (from, values, _) = filter(query);
        db.query_row(&format!("SELECT count(*){from}"), params_from_iter(values), |r| r.get::<_, i64>(0)).unwrap() as u64
    }

    /// `(id,title,updated,revision,excerpt)`; the excerpt is empty without `body`.
    pub fn page(db: &Connection, query: &str, offset: u64, limit: u64, body: bool) -> Vec<(String, String, u64, u64, String)> {
        let terms = search::terms(query);
        let (from, mut values, ranked) = filter(query);
        let column = match (body, terms.is_empty()) {
            (false, _) => "''",
            (_, true) => "COALESCE(substr(search.body,1,400),'')",
            _ => "search.body",
        };
        let rank = if ranked { "bm25(search)," } else { "" };
        values.extend([Value::Integer(limit as i64), Value::Integer(offset as i64)]);
        db.prepare(&format!(
            "SELECT d.id,d.title,d.updated,d.revision,{column}{from} ORDER BY {rank}d.updated DESC,d.id LIMIT ? OFFSET ?"
        ))
        .unwrap()
        .query_map(params_from_iter(values), |r| {
            Ok((r.get(0)?, r.get(1)?, r.get::<_, i64>(2)? as u64, r.get::<_, i64>(3)? as u64, r.get::<_, String>(4)?))
        })
        .unwrap()
        .map(|r| r.map(|(id, title, updated, revision, b)| (id, title, updated, revision, search::excerpt(&b, &terms))).unwrap())
        .collect()
    }
}

/// Every page of both commands equals the alpha 65 order, without gaps,
/// repeats or a different total.
fn assert_same_pages(root: &Path, queries: &[&str]) {
    let db = health::read_only(root).unwrap();
    for q in queries {
        let expected = reference::page(&db, q, 0, 100_000, true);
        let total = expected.len() as u64;
        let (mut hits, mut drafts) = (Vec::new(), Vec::new());
        for offset in (0..=total).step_by(MAX_PAGE as usize) {
            hits.extend(search(root, q, offset, MAX_PAGE).unwrap().into_iter().map(|h| (h.id, h.title, h.updated, h.revision, h.excerpt)));
            let page = index_page(root, q, offset, MAX_PAGE).unwrap();
            assert_eq!(page.total, total, "{q}");
            drafts.extend(page.drafts.into_iter().map(|d| (d.id, d.title, d.updated, d.revision)));
        }
        assert!(hits == expected, "search_drafts pages differ for {q:?}");
        let expected: Vec<_> = expected.into_iter().map(|(a, b, c, d, _)| (a, b, c, d)).collect();
        assert!(drafts == expected, "draft_index pages differ for {q:?}");
        // Past the end: no rows, and the total is still right.
        let past = index_page(root, q, total + 1, 50).unwrap();
        assert_eq!((past.total, past.drafts.len()), (total, 0), "{q}");
        assert!(index_page(root, q, u64::MAX, 50).unwrap().drafts.is_empty());
        assert!(search(root, q, u64::MAX, 50).unwrap().is_empty());
    }
}

const QUERIES: [&str; 17] = [
    "", "needle", "WordPress", "wordpress", "資料庫", "資料庫 editor", "文章", "貓", "罕字", "文章 WordPress", "貓 needle",
    "ED", "0%", "%_", "無此", "不存在的詞", "\"",
];

#[test]
fn scale_bilingual_pages_keep_order_and_totals() {
    let (_tmp, root) = bilingual(1_200);
    assert_same_pages(&root, &QUERIES);
    assert_eq!(index_page(&root, "貓", 0, 1).unwrap().total, 13);
    assert_eq!(index_page(&root, "%_", 0, 1).unwrap().total, 2, "wildcards are literal");
    assert_eq!(index_page(&root, "ED", 0, 1).unwrap().total, index_page(&root, "ed", 0, 1).unwrap().total);
}

#[test]
fn scale_index_follows_updates() {
    let (_tmp, root) = bilingual(450);
    let total = |q: &str| index_page(&root, q, 0, 1).unwrap().total;
    let (cats, all) = (total("貓"), total(""));
    let target = index_page(&root, "貓", 2, 1).unwrap().drafts.remove(0);
    let mut d = load(&root, &target.id).unwrap();
    d.title = "改寫 rewritten".into();
    d.html = "<p>全新內容 龜 turtle</p>".into();
    let saved = save(&root, d).unwrap();
    assert_eq!((total("貓"), total("needle"), total("")), (cats - 1, cats - 1, all), "old text is gone");
    for q in ["龜", "改寫", "全新內容", "turtle", "rewritten 龜"] {
        let page = index_page(&root, q, 0, 5).unwrap();
        assert_eq!((page.total, page.drafts[0].id.as_str(), page.drafts[0].revision), (1, saved.id.as_str(), 2), "{q}");
        assert_eq!(search(&root, q, 0, 5).unwrap()[0].id, saved.id, "{q}");
    }
    assert_eq!(index_page(&root, "", 0, 1).unwrap().drafts[0].id, saved.id, "the saved draft moves to the top");
    // A stale save changes neither the draft nor its index entry.
    let stale = Draft { revision: 1, html: "<p>過期 stale</p>".into(), ..saved.clone() };
    assert!(save(&root, stale).is_err());
    assert_eq!((total("stale"), total("過期"), total("turtle")), (0, 0, 1));
    let added = save(&root, Draft { id: String::new(), title: "新增".into(), html: "<p>貓 needle</p>".into(), revision: 0, updated: 0 }).unwrap();
    assert_eq!((total("貓"), total("needle"), total("")), (cats, cats, all + 1));
    assert_eq!(index_page(&root, "貓", 0, 1).unwrap().drafts[0].id, added.id);
    assert_same_pages(&root, &QUERIES);
    let db = Connection::open(root.join(DATABASE)).unwrap();
    db.execute_batch("INSERT INTO search(search,rank) VALUES('integrity-check',1)").unwrap();
    assert!(health::problems(&db).is_empty());
}

/// Machine independent guard for the deep-page cost: sorting happens before
/// bodies are joined, and the plain listing needs no sort at all.
#[test]
fn scale_sorting_never_carries_bodies() {
    let (_tmp, root) = bilingual(30);
    let db = health::read_only(&root).unwrap();
    for q in ["WordPress", "文章", ""] {
        let (sql, _) = search::statement(&search::terms(q), 20, 5);
        let (inner, outer) = sql.split_once(") p CROSS JOIN").unwrap();
        let sorted = inner.split_once("FROM (").unwrap().1;
        assert!(!sorted.split_once(" FROM ").unwrap().0.contains("body"), "{sorted}");
        assert!(outer.contains("LEFT JOIN search"), "{outer}");
    }
    let (sql, values) = search::summaries(20, 5);
    let plan: Vec<String> = db
        .prepare(&format!("EXPLAIN QUERY PLAN {sql}"))
        .unwrap()
        .query_map(params_from_iter(values), |r| r.get(3))
        .unwrap()
        .collect::<Result<_, _>>()
        .unwrap();
    assert!(plan.iter().any(|p| p.contains("COVERING INDEX drafts_by_updated")), "{plan:?}");
    assert!(!plan.iter().any(|p| p.contains("search") || p.contains("VIRTUAL")), "{plan:?}");
}

/// Manual timing of a 10,000-article library; not part of the normal run:
/// `cargo test --release scale_benchmark -- --ignored --nocapture`.
/// alpha 65 and current statements alternate, so other load on the machine
/// affects both alike; each cell is the median of three.
#[test]
#[ignore = "manual timing run"]
fn scale_benchmark_ten_thousand_articles() {
    let started = Instant::now();
    let (_tmp, root) = bilingual(10_000);
    eprintln!("built in {:?}, {} MB", started.elapsed(), fs::metadata(root.join(DATABASE)).unwrap().len() >> 20);
    let ms = |f: &dyn Fn() -> usize| {
        let s = Instant::now();
        std::hint::black_box(f());
        s.elapsed().as_secs_f64() * 1e3
    };
    eprintln!("query | offset | total | index before | index now | search before | search now (ms)");
    for q in ["", "needle", "WordPress", "文章", "貓", "文章 WordPress"] {
        let total = index_page(&root, q, 0, 1).unwrap().total;
        let mut offsets = vec![0, total.saturating_sub(50)];
        offsets.dedup();
        for offset in offsets {
            let runs: [&dyn Fn() -> usize; 4] = [
                &|| {
                    let (db, _) = open(&root).unwrap();
                    reference::count(&db, q) as usize + reference::page(&db, q, offset, 50, false).len()
                },
                &|| index_page(&root, q, offset, 50).unwrap().drafts.len(),
                &|| reference::page(&open(&root).unwrap().0, q, offset, 50, true).len(),
                &|| search(&root, q, offset, 50).unwrap().len(),
            ];
            let mut times = [[0.0; 3]; 4];
            for round in 0..3 {
                for (t, run) in times.iter_mut().zip(runs) {
                    t[round] = ms(run);
                }
            }
            let m = times.map(|mut t| {
                t.sort_by(f64::total_cmp);
                t[1]
            });
            eprintln!("{q} | {offset} | {total} | {:.1} | {:.1} | {:.1} | {:.1}", m[0], m[1], m[2], m[3]);
        }
    }
}

fn median_ms(rounds: usize, f: &dyn Fn() -> usize) -> f64 {
    let mut times: Vec<f64> = (0..rounds)
        .map(|_| {
            let s = Instant::now();
            std::hint::black_box(f());
            s.elapsed().as_secs_f64() * 1e3
        })
        .collect();
    times.sort_by(f64::total_cmp);
    times[rounds / 2]
}

fn long_html(marker: &str) -> String {
    format!(
        "{}<p>needle {marker}</p>{}",
        "<!-- wp:paragraph --><p>軟體與 editor 可以 WordPress 長段落 filler text.</p><!-- /wp:paragraph -->".repeat(800),
        "<p>tail</p>".repeat(40)
    )
}

/// Long drafts keep search order, excerpts and exact HTML when switching.
/// 長文搜尋維持分頁順序與摘要，切換後 HTML 必須完全相同。
#[test]
fn scale_long_drafts_search_excerpt_and_switch_are_exact() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Drafts");
    let mut saved = Vec::new();
    for i in 0..6 {
        let html = format!("{}<p>draft {i}</p>", long_html("長文關鍵字"));
        saved.push(save(&root, Draft { id: String::new(), title: format!("長文 {i}"), html, revision: 0, updated: 0 }).unwrap());
    }
    let page = index_page(&root, "長文關鍵字", 0, 50).unwrap();
    assert_eq!(page.total, 6);
    assert_eq!(page.drafts.len(), 6);
    let hits = search(&root, "長文關鍵字", 0, 50).unwrap();
    assert_eq!(hits.iter().map(|h| h.id.as_str()).collect::<Vec<_>>(), page.drafts.iter().map(|d| d.id.as_str()).collect::<Vec<_>>());
    for hit in &hits {
        assert!(hit.excerpt.contains("長文關鍵字"), "{}", hit.excerpt);
        let loaded = load(&root, &hit.id).unwrap();
        let original = saved.iter().find(|d| d.id == hit.id).unwrap();
        assert_eq!(loaded.html, original.html);
        let body = search::text(&original.html);
        assert_eq!(hit.excerpt, search::excerpt(&body, &search::terms("長文關鍵字")));
    }
    let mixed = search(&root, "WordPress 軟體", 0, 3).unwrap();
    assert_eq!(mixed.len(), 3);
    let rest = search(&root, "WordPress 軟體", 3, 3).unwrap();
    assert_eq!(rest.len(), 3);
    assert!(mixed.iter().all(|a| rest.iter().all(|b| a.id != b.id)));
    assert_eq!(index_page(&root, "WordPress 軟體", 0, 1).unwrap().total, 6);
    assert_same_pages(&root, &["", "長文關鍵字", "WordPress", "軟體", "needle", "draft 5"]);
}

/// Repeatable timing of long-article excerpt, search and switching.
/// Median of seven; not a pass/fail timing assertion.
/// `cargo test --release scale_benchmark_long_articles -- --ignored --nocapture`
/// 長文摘錄、搜尋與切換的可重複計時；只印中位數。
#[test]
#[ignore = "manual timing run"]
fn scale_benchmark_long_articles() {
    let html = format!(
        "{}<p>needle 長文關鍵字</p>{}",
        "<!-- wp:paragraph --><p>軟體與 editor 可以 WordPress 長段落 filler text.</p><!-- /wp:paragraph -->".repeat(4_000),
        "<p>tail</p>".repeat(200)
    );
    let extracted = search::text(&html);
    eprintln!(
        "long html {} KB, text {} KB; excerpt hit {:.1} ms  miss {:.1} ms  text {:.1} ms",
        html.len() >> 10,
        extracted.len() >> 10,
        median_ms(7, &|| search::excerpt(&extracted, &["長文關鍵字".into()]).len()),
        median_ms(7, &|| search::excerpt(&extracted, &["無此詞".into()]).len()),
        median_ms(7, &|| search::text(&html).len())
    );
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Drafts");
    let mut ids = Vec::new();
    for i in 0..12 {
        ids.push(save(&root, Draft { id: String::new(), title: format!("長文 {i}"), html: format!("{html}<p>draft {i}</p>"), revision: 0, updated: 0 }).unwrap().id);
    }
    eprintln!(
        "search 長文關鍵字 {:.1}  WordPress {:.1}  軟體 {:.1}  empty {:.1} ms; switch load {:.1}  index 軟體 {:.1} ms",
        median_ms(7, &|| search(&root, "長文關鍵字", 0, 50).unwrap().len()),
        median_ms(7, &|| search(&root, "WordPress", 0, 50).unwrap().len()),
        median_ms(7, &|| search(&root, "軟體", 0, 50).unwrap().len()),
        median_ms(7, &|| search(&root, "", 0, 50).unwrap().len()),
        median_ms(7, &|| ids.iter().map(|id| load(&root, id).unwrap().html.len()).sum()),
        median_ms(7, &|| index_page(&root, "軟體", 0, 50).unwrap().drafts.len())
    );
}

#[test]
fn scale_search_all_matches_every_page() {
    let (_tmp, root) = fixture(450);
    for q in ["", "關鍵字", "59", "ordinary text"] {
        let mut paged = Vec::new();
        loop {
            let page = search(&root, q, paged.len() as u64, MAX_PAGE).unwrap();
            let last = page.len() < MAX_PAGE as usize;
            paged.extend(page);
            if last {
                break;
            }
        }
        let json = |hits: &Vec<Hit>| serde_json::to_string(hits).unwrap();
        assert_eq!(json(&search_all(&root, q).unwrap()), json(&paged), "{q}");
    }
}
