//! Alpha 39 #7: SQLite stress and large-draft memory behaviour of the store.
//! Synthetic fixtures in temporary folders only; no user data, no network.
//! 壓力測試：多執行緒同時寫入與讀取、大型草稿的長歷史、精確配置記憶體，
//! 以及僅複製主檔（無 -wal）的可攜完整性；全部使用暫存目錄。
use super::*;
use base64::{engine::general_purpose::STANDARD, Engine};
use std::{
    sync::{
        atomic::{AtomicBool, AtomicU64, Ordering},
        Arc, Barrier,
    },
    thread,
};

fn picture(seed: u8, len: usize) -> String {
    let bytes: Vec<u8> = (0..len).map(|i| (i as u8).wrapping_mul(29) ^ seed).collect();
    format!("data:image/jpeg;base64,{}", STANDARD.encode(bytes))
}

fn draft(title: &str, html: String) -> Draft {
    Draft { id: String::new(), title: title.into(), html, revision: 0, updated: 0 }
}

fn integrity(root: &Path) {
    let c = health::read_only(root).unwrap();
    let ok: String = c.query_row("PRAGMA integrity_check", [], |r| r.get(0)).unwrap();
    assert_eq!(ok, "ok");
    assert!(health::problems(&c).is_empty(), "{:?}", health::problems(&c));
}

/// Writers on their own drafts, writers racing on one shared draft and
/// readers paging the library all run at once. Every acknowledged save must
/// survive, no stale save may win, and the file must stay consistent.
#[test]
fn stress_concurrent_writers_and_readers_lose_nothing() {
    const WRITERS: usize = 6;
    const RACERS: usize = 4;
    const SAVES: usize = 15;
    let tmp = tempfile::tempdir().unwrap();
    let root = Arc::new(tmp.path().join("Drafts"));
    let shared = save(&root, draft("shared", "<p>0</p>".into())).unwrap();
    let start = Arc::new(Barrier::new(WRITERS + RACERS + 2));
    let won = Arc::new(AtomicU64::new(0));
    let done = Arc::new(AtomicBool::new(false));
    let mut writers = Vec::new();
    for w in 0..WRITERS {
        let (root, start) = (root.clone(), start.clone());
        writers.push(thread::spawn(move || {
            start.wait();
            let mut d = save(&root, draft(&format!("writer {w}"), format!("<img src=\"{}\">", picture(w as u8, 4096)))).unwrap();
            for i in 0..SAVES {
                d.html.push_str(&format!("<p>{w}:{i}</p>"));
                d = save(&root, d).unwrap();
            }
            d
        }));
    }
    for r in 0..RACERS {
        let (root, start, won, id) = (root.clone(), start.clone(), won.clone(), shared.id.clone());
        writers.push(thread::spawn(move || {
            start.wait();
            for i in 0..SAVES {
                loop {
                    let mut d = load(&root, &id).unwrap();
                    d.html.push_str(&format!("<p>racer {r}:{i}</p>"));
                    match save(&root, d) {
                        Ok(_) => {
                            won.fetch_add(1, Ordering::SeqCst);
                            break;
                        }
                        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => continue,
                        Err(e) => panic!("{e}"),
                    }
                }
            }
            load(&root, &id).unwrap()
        }));
    }
    let reader = {
        let (root, start, done) = (root.clone(), start.clone(), done.clone());
        thread::spawn(move || {
            start.wait();
            let mut pages = 0;
            while !done.load(Ordering::SeqCst) {
                let page = index_page(&root, "", 0, MAX_PAGE).unwrap();
                // Count and page are separate reads; writers may add drafts in between.
                assert!(page.total >= 1 && !page.drafts.is_empty() && page.drafts.len() as u64 <= MAX_PAGE);
                assert!(page.drafts.windows(2).all(|w| (w[0].updated, &w[1].id) >= (w[1].updated, &w[0].id)));
                pages += 1;
            }
            pages
        })
    };
    start.wait();
    let results: Vec<Draft> = writers.into_iter().map(|h| h.join().unwrap()).collect();
    done.store(true, Ordering::SeqCst);
    assert!(reader.join().unwrap() > 0);

    for d in &results[..WRITERS] {
        let now = load(&root, &d.id).unwrap();
        assert_eq!((now.revision, &now.html), (SAVES as u64 + 1, &d.html));
        assert_eq!(history(&root, &d.id).unwrap().len(), SAVES + 1);
    }
    let total = (RACERS * SAVES) as u64;
    assert_eq!(won.load(Ordering::SeqCst), total);
    let last = load(&root, &shared.id).unwrap();
    assert_eq!(last.revision, total + 1, "every acknowledged save is one revision");
    for r in 0..RACERS {
        for i in 0..SAVES {
            assert!(last.html.contains(&format!("<p>racer {r}:{i}</p>")), "lost update racer {r}:{i}");
        }
    }
    assert_eq!(history_index(&root, &shared.id).unwrap().len() as u64, total + 1);
    assert_eq!(index_page(&root, "", 0, 1).unwrap().total, (WRITERS + 1) as u64);
    integrity(&root);
}

/// A large draft with many big pictures and a long history: the version list
/// carries no bodies, single versions load exactly, pictures are stored once
/// and expanded HTML is allocated at its exact size.
#[test]
fn stress_large_draft_history_is_listed_without_bodies() {
    const VERSIONS: usize = 12;
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Drafts");
    let pics: Vec<String> = (0..8).map(|i| picture(i, 300 * 1024)).collect();
    let text = "<p>長篇內容 long body text</p>".repeat(20_000);
    let mut html = text.clone();
    for p in &pics {
        html.push_str(&format!("<figure><img src=\"{p}\"></figure>"));
    }
    let mut d = save(&root, draft("大型草稿", html)).unwrap();
    let mut seen = vec![d.html.clone()];
    for i in 1..VERSIONS {
        d.html.push_str(&format!("<p>edit {i}</p>"));
        d = save(&root, d).unwrap();
        seen.push(d.html.clone());
    }
    let stats = health::stats(&root).unwrap();
    assert_eq!(stats.blobs, 8, "pictures are stored once across all versions");
    let list = history_index(&root, &d.id).unwrap();
    assert_eq!(list.len(), VERSIONS);
    assert!(list[0].current && list.iter().skip(1).all(|v| !v.current));
    assert_eq!(list[0].revision, VERSIONS as u64);
    assert!(list.windows(2).all(|w| w[0].revision > w[1].revision));
    for v in &list {
        let full = history_version(&root, &d.id, v.seq).unwrap();
        assert_eq!(v.bytes, full.html.len() as u64, "size is exact without loading the body");
        assert_eq!(v.images, 8);
        assert_eq!(full.html, seen[(v.revision - 1) as usize]);
        assert!(full.html.capacity() <= full.html.len() + 64, "allocated once at the exact size");
        assert_eq!(v.origin, "save");
    }
    // The whole list is tiny compared with one version.
    let json = serde_json::to_string(&list).unwrap();
    assert!(json.len() < 4096 && json.len() * 500 < seen[0].len());
    // Same order as the full history.
    let full: Vec<u64> = history(&root, &d.id).unwrap().iter().map(|v| v.revision).collect();
    assert_eq!(full, list.iter().map(|v| v.revision).collect::<Vec<_>>());
    let current = load(&root, &d.id).unwrap();
    assert!(current.html.capacity() <= current.html.len() + 64);
    // Foreign or unknown versions are refused.
    let other = save(&root, draft("other", "<p>x</p>".into())).unwrap();
    assert_eq!(history_version(&root, &other.id, list[0].seq).unwrap_err().kind(), io::ErrorKind::NotFound);
    assert_eq!(history_version(&root, "../x", 1).unwrap_err().kind(), io::ErrorKind::InvalidInput);
    assert_eq!(history_index(&root, "nope").unwrap_err().kind(), io::ErrorKind::InvalidInput);
    integrity(&root);
}

/// Many drafts sharing a few large pictures: the bounded decode cache still
/// expands every draft correctly when the library is listed in one go.
#[test]
fn stress_listing_with_bounded_cache_is_exact() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Drafts");
    // Two payloads above the cache item limit and 80 small ones (above the item count).
    let big: Vec<String> = (0..2).map(|i| picture(100 + i, images::CACHE_ITEM)).collect();
    let small: Vec<String> = (0..80).map(|i| picture(i, 1024)).collect();
    let mut expected = HashMap::new();
    for i in 0..120usize {
        let large = if i % 20 == 0 { format!("<img src=\"{}\">", big[i / 20 % 2]) } else { String::new() };
        let html = format!(
            "<p>{i}</p>{large}<img src=\"{}\"><img src=\"{}\">",
            small[i % 80],
            small[(i * 7) % 80]
        );
        let d = save(&root, draft(&format!("d{i}"), html.clone())).unwrap();
        expected.insert(d.id, html);
    }
    let library = list(&root).unwrap();
    assert_eq!(library.drafts.len(), 120);
    for d in &library.drafts {
        assert_eq!(&d.html, &expected[&d.id]);
    }
    assert_eq!(health::stats(&root).unwrap().blobs, 82);
}

/// Saving an unchanged large draft again stores no new picture bytes and keeps
/// the database from growing by the size of its pictures.
#[test]
fn stress_resaving_large_pictures_does_not_grow_the_file() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Drafts");
    let pics: String = (0..4).map(|i| format!("<img src=\"{}\">", picture(i, 512 * 1024))).collect();
    let mut d = save(&root, draft("pics", pics)).unwrap();
    let blob_bytes = health::stats(&root).unwrap().blob_bytes;
    for i in 0..10 {
        d.title = format!("pics {i}");
        d = save(&root, d).unwrap();
    }
    let after = health::stats(&root).unwrap();
    assert_eq!(after.blob_bytes, blob_bytes);
    assert_eq!(after.history, 11);
    // Database plus log stay well below eleven copies of the pictures.
    assert!(after.database + after.wal < blob_bytes * 3, "{after:?}");
}

/// Portable integrity: after a checkpoint the single `drafts.sqlite` file,
/// copied alone to another folder (no `-wal`/`-shm`), is a complete library.
#[test]
fn stress_checkpointed_file_is_self_contained() {
    let tmp = tempfile::tempdir().unwrap();
    let root = tmp.path().join("Drafts");
    let mut ids = Vec::new();
    for i in 0..50 {
        let d = save(&root, draft(&format!("p{i}"), format!("<p>{i}</p><img src=\"{}\">", picture((i % 5) as u8, 2048)))).unwrap();
        ids.push(d.id);
    }
    health::optimize(&root, false).unwrap();
    let copy = tmp.path().join("Elsewhere").join("Drafts");
    fs::create_dir_all(&copy).unwrap();
    fs::copy(root.join(DATABASE), copy.join(DATABASE)).unwrap();
    integrity(&copy);
    for id in &ids {
        assert_eq!(load(&copy, id).unwrap().html, load(&root, id).unwrap().html);
    }
    assert_eq!(index_page(&copy, "", 0, 1).unwrap().total, 50);
}
