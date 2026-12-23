//! Loopback-only tests for `center_search` / `center_trash` and the new
//! quick-edit fields: every server is a scripted `127.0.0.1` listener that
//! fails the test on any request beyond its script (no retries).
use super::*;
use crate::network::center::tests::{changes, item, list_req, seed, serve, setup, site, step, stored, Step, ACCOUNT, M};
use crate::network::center::{update_with, Changes};

const GET1: &str = "GET /wp-json/wp/v2/posts/1?context=edit ";
const POST1: &str = "POST /wp-json/wp/v2/posts/1?context=edit ";
const DEL1: &str = "DELETE /wp-json/wp/v2/posts/1?force=false ";

fn trashed(kind: &str, id: u64, modified: &str) -> Value {
    let mut v = item(kind, id, modified);
    v["status"] = json!("trash");
    v["slug"] = json!(format!("item-{id}__trashed"));
    v
}

fn ids(w: &Window) -> Vec<u64> {
    w.posts.iter().map(|r| r.post.id).collect()
}

/// Serve `steps` on an existing listener (same port, so the same site).
fn again(srv: &std::net::TcpListener, steps: Vec<Step>) -> std::thread::JoinHandle<Vec<(String, Vec<u8>)>> {
    serve(srv.try_clone().unwrap(), steps)
}

fn journal(root: &Path, c: &Settings) -> Journal {
    Journal::load(root, ACCOUNT, &site(c), &c.user)
}

#[test]
fn search_input_is_refused_before_any_request() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (srv, c) = setup();
    let t = serve(srv, vec![]);
    let s = |field, q: &str, o, l| search_with(root, ACCOUNT, &c, Kind::Posts, field, q, o, l);
    assert_eq!(Field::parse("everything").unwrap_err(), "field");
    assert_eq!(search_for(root, ACCOUNT, "posts", "body", "x", 0, 10).unwrap_err(), "field");
    assert_eq!(search_for(root, ACCOUNT, "media", "id", "1", 0, 10).unwrap_err(), "kind");
    for (o, l) in [(0, 0), (0, 201), (super::super::MAX_OFFSET + 1, 10)] {
        assert_eq!(s(Field::Keyword, "x", o, l).unwrap_err(), "options");
    }
    assert_eq!(search_with(root, "nope", &c, Kind::Posts, Field::Id, "1", 0, 10).unwrap_err(), "account");
    for (field, q) in [
        (Field::Id, ""),
        (Field::Id, "0"),
        (Field::Id, "-1"),
        (Field::Id, "1e3"),
        (Field::Id, "99999999999999999999999"),
        (Field::Slug, "a,b"),
        (Field::Title, "   "),
        (Field::Keyword, "a\u{0}b"),
        (Field::Trash, "line\nbreak"),
    ] {
        assert_eq!(s(field, q, 0, 10).unwrap_err(), "query", "{field:?} {q:?}");
    }
    assert_eq!(s(Field::Keyword, &"x".repeat(201), 0, 10).unwrap_err(), "query");
    assert!(t.join().unwrap().is_empty());
}

#[test]
fn id_search_reads_one_item_and_forgets_missing_ones() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (srv, c) = setup();
    seed(root, &c, Kind::Posts, &[(1, "2026-01-01T00:00:00"), (2, M)]);
    let mut found = item("post", 1, M);
    found["excerpt"] = json!({"raw": "Short", "rendered": "<p>Short</p>"});
    found["featured_media"] = json!(0);
    let t = again(&srv, vec![step(GET1, 200, found)]);
    let w = search_with(root, ACCOUNT, &c, Kind::Posts, Field::Id, " 1 ", 0, 10).unwrap();
    assert_eq!(t.join().unwrap().len(), 1);
    assert_eq!((ids(&w), w.more), (vec![1], false));
    assert_eq!(w.posts[0].excerpt.as_deref(), Some("Short"));
    assert_eq!(w.posts[0].featured_media, Some(0));
    let v = serde_json::to_value(&w.posts[0]).unwrap();
    assert_eq!((v["excerpt"].clone(), v["featuredMedia"].clone()), (json!("Short"), json!(0)));
    assert!(v.get("previousStatus").is_none());
    assert_eq!(stored(root, Kind::Posts).posts.iter().find(|p| p.id == 1).unwrap().modified, M, "cache refreshed");

    // A later offset never asks again; a 404 is an empty result and leaves the cache.
    let t = again(&srv, vec![step("GET /wp-json/wp/v2/posts/2?context=edit ", 404, json!({"code": "rest_post_invalid_id"}))]);
    assert_eq!(search_with(root, ACCOUNT, &c, Kind::Posts, Field::Id, "1", 5, 10).unwrap(), Window { posts: vec![], more: false });
    let w = search_with(root, ACCOUNT, &c, Kind::Posts, Field::Id, "2", 0, 10).unwrap();
    assert!(w.posts.is_empty());
    assert_eq!(t.join().unwrap().len(), 1);
    assert_eq!(stored(root, Kind::Posts).posts.iter().map(|p| p.id).collect::<Vec<_>>(), vec![1]);

    // Wrong type and real errors are errors.
    let t = again(&srv, vec![step(GET1, 200, item("page", 1, M)), step(GET1, 403, json!({"code": "rest_forbidden_context"}))]);
    assert_eq!(search_with(root, ACCOUNT, &c, Kind::Posts, Field::Id, "1", 0, 10).unwrap_err(), "response");
    assert_eq!(search_with(root, ACCOUNT, &c, Kind::Posts, Field::Id, "1", 0, 10).unwrap_err(), "forbidden");
    t.join().unwrap();
}

#[test]
fn text_searches_page_directly_and_only_refresh_an_existing_cache() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (srv, c) = setup();
    let t = serve(srv, vec![
        step(&format!("{}&search=hello+world&search_columns=post_title ", list_req("posts", 3, 0).trim_end()), 200,
            json!([item("post", 9, "2026-03-09T00:00:00"), item("post", 8, "2026-03-08T00:00:00"), item("post", 7, M)])),
        step(&format!("{}&search=hello ", list_req("pages", 11, 20).trim_end()), 200, json!([item("page", 4, M)])),
        step(&format!("{}&slug=%E4%B8%AD-x ", list_req("posts", 2, 0).trim_end()), 200, json!([item("post", 5, M)])),
    ]);
    let w = search_with(root, ACCOUNT, &c, Kind::Posts, Field::Title, "hello world", 0, 2).unwrap();
    assert_eq!((ids(&w), w.more), (vec![9, 8], true));
    let w = search_with(root, ACCOUNT, &c, Kind::Pages, Field::Keyword, "hello", 20, 10).unwrap();
    assert_eq!((ids(&w), w.more), (vec![4], false));
    let w = search_with(root, ACCOUNT, &c, Kind::Posts, Field::Slug, "中-x", 0, 1).unwrap();
    assert_eq!(ids(&w), vec![5]);
    assert_eq!(t.join().unwrap().len(), 3);
    assert!(stored(root, Kind::Posts).posts.is_empty(), "no cache is built by a search");
    assert!(stored(root, Kind::Pages).posts.is_empty());

    // With a matching cache, found items are merged in and nothing else is dropped.
    let (srv, c) = setup();
    seed(root, &c, Kind::Posts, &[(1, "2026-01-01T00:00:00"), (5, "2026-01-05T00:00:00")]);
    let t = serve(srv, vec![step(&format!("{}&search=x ", list_req("posts", 11, 0).trim_end()), 200,
        json!([item("post", 5, "2026-03-05T00:00:00"), item("post", 6, "2026-03-06T00:00:00")]))]);
    search_with(root, ACCOUNT, &c, Kind::Posts, Field::Keyword, "x", 0, 10).unwrap();
    t.join().unwrap();
    let cache = stored(root, Kind::Posts);
    assert_eq!(cache.posts.iter().map(|p| (p.id, p.modified.as_str())).collect::<Vec<_>>(),
        vec![(6, "2026-03-06T00:00:00"), (5, "2026-03-05T00:00:00"), (1, "2026-01-01T00:00:00")]);
    assert!(cache.watermark.is_empty(), "the sync watermark never moves");
}

#[test]
fn trash_search_lists_trash_with_previous_status() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (srv, c) = setup();
    seed(root, &c, Kind::Posts, &[(3, M)]);
    let mut j = journal(root, &c);
    j.record(Kind::Posts, 3, "publish", "trashed");
    j.save().unwrap();
    let trash_req = |extra: &str| {
        format!("GET /wp-json/wp/v2/posts?context=edit&status=trash&orderby=modified&order=desc&per_page=11&offset=0{extra} ")
    };
    let t = serve(srv, vec![
        step(&trash_req(""), 200, json!([trashed("post", 3, M), trashed("post", 2, M)])),
        step(&trash_req("&search=old"), 200, json!([])),
        step(&trash_req(""), 200, json!([trashed("post", 3, M), item("post", 1, M)])),
        step(&trash_req(""), 400, json!({"code": "rest_invalid_param", "data": {"params": {"status": "x"}}})),
    ]);
    let w = search_with(root, ACCOUNT, &c, Kind::Posts, Field::Trash, "", 0, 10).unwrap();
    assert_eq!(ids(&w), vec![3, 2]);
    assert_eq!(w.posts[0].previous_status.as_deref(), Some("publish"));
    assert_eq!(w.posts[1].previous_status, None, "trashed elsewhere: unknown");
    assert!(stored(root, Kind::Posts).posts.is_empty(), "trashed items leave the cache");
    assert!(search_with(root, ACCOUNT, &c, Kind::Posts, Field::Trash, " old ", 0, 10).unwrap().posts.is_empty());
    assert_eq!(search_with(root, ACCOUNT, &c, Kind::Posts, Field::Trash, "", 0, 10).unwrap_err(), "response", "live item in trash");
    assert_eq!(search_with(root, ACCOUNT, &c, Kind::Posts, Field::Trash, "", 0, 10).unwrap_err(), "rejected", "no fallback");
    t.join().unwrap();
}

/// One scripted server per test, so every run talks to the same site.
struct Site {
    srv: std::net::TcpListener,
    c: Settings,
}

impl Site {
    fn new() -> Self {
        let (srv, c) = setup();
        Site { srv, c }
    }
    fn trash(&self, root: &Path, steps: Vec<Step>, restore: bool) -> (Result<Row>, Vec<(String, Vec<u8>)>, &Settings) {
        let t = again(&self.srv, steps);
        let r = trash_with(root, ACCOUNT, &self.c, Kind::Posts, 1, M, restore, true);
        (r, t.join().unwrap(), &self.c)
    }
}

#[test]
fn trash_needs_consent_and_valid_input_before_any_request() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (srv, c) = setup();
    let t = serve(srv, vec![]);
    assert_eq!(trash_with(root, ACCOUNT, &c, Kind::Posts, 1, M, false, false).unwrap_err(), "confirm");
    assert_eq!(trash_with(root, "nope", &c, Kind::Posts, 1, M, false, true).unwrap_err(), "account");
    assert_eq!(trash_with(root, ACCOUNT, &c, Kind::Posts, 0, M, false, true).unwrap_err(), "post");
    assert_eq!(trash_with(root, ACCOUNT, &c, Kind::Posts, 1, "now", false, true).unwrap_err(), "modified");
    assert_eq!(trash_for(root, ACCOUNT, "posts", 1, M, Some(false), false).unwrap_err(), "confirm");
    assert_eq!(trash_for(root, ACCOUNT, "posts", 1, M, None, true).unwrap_err(), "options", "restore is explicit");
    assert_eq!(trash_for(root, ACCOUNT, "media", 1, M, Some(false), true).unwrap_err(), "kind");
    // Busy while another confirmed write job of the account runs.
    fs::create_dir_all(root.join(sync::DIR)).unwrap();
    let held = File::options().create(true).truncate(false).write(true)
        .open(root.join(sync::DIR).join(format!("{ACCOUNT}.bulk.lock"))).unwrap();
    held.try_lock().unwrap();
    assert_eq!(trash_with(root, ACCOUNT, &c, Kind::Posts, 1, M, false, true).unwrap_err(), "busy");
    drop(held);
    assert!(t.join().unwrap().is_empty());
}

#[test]
fn trash_rereads_sends_one_non_forced_delete_and_records_the_status() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let w = Site::new();
    seed(root, &w.c, Kind::Posts, &[(1, M), (2, "2026-02-01T00:00:00")]);
    let mut now = item("post", 1, M);
    now["status"] = json!("private");
    let (r, log, c) = w.trash(root, vec![step(GET1, 200, now), step(DEL1, 200, trashed("post", 1, "2026-03-02T00:00:00"))], false);
    let r = r.unwrap();
    assert_eq!(log.len(), 2);
    assert!(log[1].1.is_empty(), "no body: nothing but the trash request");
    assert_eq!((r.post.status.as_str(), r.previous_status.as_deref()), ("trash", Some("private")));
    assert_eq!(stored(root, Kind::Posts).posts.iter().map(|p| p.id).collect::<Vec<_>>(), vec![2], "left the cache");
    let e = journal(root, &c).items[&key(Kind::Posts, 1)].clone();
    assert_eq!((e.status.as_str(), e.outcome.as_str()), ("private", "trashed"));

    // Already trashed: returned as is, nothing written.
    let (r, log, _) = w.trash(root, vec![step(GET1, 200, trashed("post", 1, M))], false);
    assert_eq!(r.unwrap().previous_status.as_deref(), Some("private"));
    assert_eq!(log.len(), 1);
    // Changed since the user looked: conflict, nothing written.
    let (r, log, _) = w.trash(root, vec![step(GET1, 200, item("post", 1, "2026-03-01T10:00:01"))], false);
    assert_eq!((r.unwrap_err(), log.len()), ("conflict", 1));
    // Only real article statuses are trashed.
    let mut odd = item("post", 1, M);
    odd["status"] = json!("auto-draft");
    let (r, log, _) = w.trash(root, vec![step(GET1, 200, odd)], false);
    assert_eq!((r.unwrap_err(), log.len()), ("status", 1));
}

#[test]
fn trash_failures_are_precise_and_never_retried() {
    for (code, body, want, kept) in [
        (0, json!({}), "unconfirmed", true),
        (500, json!({}), "unconfirmed", true),
        (400, json!({}), "rejected", false),
        (401, json!({}), "auth", false),
        (403, json!({"code": "rest_cannot_delete"}), "forbidden", false),
        (403, json!({}), "blocked", false),
        (404, json!({}), "missing", false),
        (405, json!({}), "method", false),
        (410, json!({"code": "rest_already_trashed"}), "conflict", false),
        (429, json!({}), "rate_limited", false),
        (501, json!({"code": "rest_cannot_delete"}), "unconfirmed", true),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let w = Site::new();
        let (r, log, c) = w.trash(root, vec![step(GET1, 200, item("post", 1, M)), (DEL1.into(), code, String::new(), body)], false);
        assert_eq!(r.unwrap_err(), want, "{code}");
        assert_eq!(log.len(), 2, "{code}: one write");
        // A possibly applied request keeps the previous status known.
        let j = journal(root, &c);
        assert_eq!(j.items.get(&key(Kind::Posts, 1)).map(|e| e.outcome.as_str()), kept.then_some("sent"), "{code}");
    }

    // Unexpected answers.
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let w = Site::new();
    let (r, _, c) = w.trash(root, vec![step(GET1, 200, item("post", 1, M)), step(DEL1, 200, json!({"deleted": true, "previous": item("post", 1, M)}))], false);
    assert_eq!(r.unwrap_err(), "deleted");
    assert!(journal(root, &c).items.is_empty());
    let (r, _, _) = w.trash(root, vec![step(GET1, 200, item("post", 1, M)), step(DEL1, 200, item("post", 1, "2026-03-02T00:00:00"))], false);
    assert_eq!(r.unwrap_err(), "unverified", "still published");
    let (r, _, _) = w.trash(root, vec![step(GET1, 200, item("post", 1, M)), step(DEL1, 200, json!({"id": 2}))], false);
    assert_eq!(r.unwrap_err(), "unconfirmed");
}

#[test]
fn disabled_trash_stops_further_delete_requests_for_the_day() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let w = Site::new();
    let (r, log, c) = w.trash(root, vec![
        step(GET1, 200, item("post", 1, M)),
        step(DEL1, 501, json!({"code": "rest_trash_not_supported"})),
    ], false);
    assert_eq!((r.unwrap_err(), log.len()), ("trash_disabled", 2));
    assert!(journal(root, &c).is_disabled(Kind::Posts));
    assert!(!journal(root, &c).is_disabled(Kind::Pages));
    // Not even the re-read is sent now.
    let (r, log, _) = w.trash(root, vec![], false);
    assert_eq!((r.unwrap_err(), log.len()), ("trash_disabled", 0));
    // Restoring is still possible.
    let (r, log, _) = w.trash(root, vec![step(GET1, 200, item("post", 1, M))], true);
    assert_eq!((r.unwrap().post.status.as_str(), log.len()), ("publish", 1), "not in the trash: nothing written");
    // Another day lifts the block.
    let mut j = journal(root, &c);
    j.disabled.insert("posts".into(), "2000-01-01".into());
    j.save().unwrap();
    assert!(!journal(root, &c).is_disabled(Kind::Posts));
}

#[test]
fn restore_always_sets_draft_once_and_verifies() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let w = Site::new();
    seed(root, &w.c, Kind::Posts, &[(2, "2026-02-01T00:00:00")]);
    let mut j = journal(root, &w.c);
    j.record(Kind::Posts, 1, "publish", "trashed");
    j.save().unwrap();
    let mut back = item("post", 1, "2026-03-03T00:00:00");
    back["status"] = json!("draft");
    let (r, log, c) = w.trash(root, vec![step(GET1, 200, trashed("post", 1, M)), step(POST1, 200, back)], true);
    let r = r.unwrap();
    assert_eq!(log.len(), 2);
    assert_eq!(serde_json::from_slice::<Value>(&log[1].1).unwrap(), json!({"status": "draft"}), "never republished");
    assert_eq!((r.post.status.as_str(), r.previous_status.clone()), ("draft", None));
    assert!(journal(root, &c).items.is_empty());
    assert_eq!(stored(root, Kind::Posts).posts.iter().map(|p| p.id).collect::<Vec<_>>(), vec![1, 2], "back in the cache");

    for (code, body, want) in [
        (200, item("post", 1, "2026-03-03T00:00:00"), "unverified"),
        (0, json!({}), "unconfirmed"),
        (403, json!({"code": "rest_cannot_edit"}), "forbidden"),
        (403, json!({}), "blocked"),
    ] {
        let (r, log, _) = w.trash(root, vec![step(GET1, 200, trashed("post", 1, M)), step(POST1, code, body)], true);
        assert_eq!((r.unwrap_err(), log.len()), (want, 2), "{code}");
    }
    let (r, log, _) = w.trash(root, vec![step(GET1, 200, trashed("post", 1, "2026-03-09T00:00:00"))], true);
    assert_eq!((r.unwrap_err(), log.len()), ("conflict", 1));
}

#[test]
fn quick_edit_handles_title_excerpt_and_featured_media() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (srv, c) = setup();
    let t = serve(srv, vec![]);
    let up = |ch: &Changes, kind| update_with(root, ACCOUNT, &c, kind, 1, M, ch, true);
    for bad in ["", "  ", "a\nb", "tab\there"] {
        assert_eq!(up(&changes(json!({"title": bad})), Kind::Posts).unwrap_err(), "title", "{bad:?}");
    }
    assert_eq!(up(&changes(json!({"title": "x".repeat(1001)})), Kind::Posts).unwrap_err(), "title");
    assert_eq!(up(&changes(json!({"excerpt": "a\u{7}"})), Kind::Posts).unwrap_err(), "excerpt");
    assert_eq!(up(&changes(json!({"excerpt": "x".repeat(10_001)})), Kind::Posts).unwrap_err(), "excerpt");
    assert!(serde_json::from_value::<Changes>(json!({"featured_media": -1})).is_err());
    assert!(t.join().unwrap().is_empty());

    let (srv, c) = setup();
    seed(root, &c, Kind::Posts, &[(1, M)]);
    let mut now = item("post", 1, M);
    now["excerpt"] = json!({"raw": ""});
    let mut done = now.clone();
    done["title"] = json!({"raw": "新標題"});
    done["excerpt"] = json!({"raw": "Line one\nLine two"});
    done["featured_media"] = json!(9);
    done["modified_gmt"] = json!("2026-03-02T00:00:00");
    let t = serve(srv, vec![
        step(GET1, 200, now.clone()),
        step(POST1, 200, done),
        step("GET /wp-json/wp/v2/media?include=9&per_page=100&_fields=id,source_url,media_details ", 200,
            json!([{"id": 9, "source_url": "https://example.invalid/full.jpg"}])),
    ]);
    let ch = changes(json!({"title": "新標題", "excerpt": "Line one\r\nLine two", "featured_media": 9}));
    let r = update_with(root, ACCOUNT, &c, Kind::Posts, 1, M, &ch, true).unwrap();
    let log = t.join().unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&log[1].1).unwrap(),
        json!({"title": "新標題", "excerpt": "Line one\r\nLine two", "featured_media": 9}));
    assert_eq!((r.post.title.as_str(), r.excerpt.as_deref(), r.featured_media), ("新標題", Some("Line one\nLine two"), Some(9)));
    assert_eq!(r.post.thumbnail.as_deref(), Some("https://example.invalid/full.jpg"));

    // Removing the image (0) needs no lookup; a type without excerpt is unsupported.
    let (srv, c) = setup();
    let mut with = item("post", 1, M);
    with["featured_media"] = json!(9);
    let mut cleared = item("post", 1, "2026-03-04T00:00:00");
    cleared["featured_media"] = json!(0);
    let page = |v: Value| { let mut v = v; v["type"] = json!("page"); v };
    let t = serve(srv, vec![
        step(GET1, 200, with),
        step(POST1, 200, cleared),
        step("GET /wp-json/wp/v2/pages/1?context=edit ", 200, page(item("page", 1, M))),
    ]);
    assert_eq!(update_with(root, ACCOUNT, &c, Kind::Posts, 1, M, &changes(json!({"featured_media": 0})), true).unwrap().featured_media, Some(0));
    assert_eq!(update_with(root, ACCOUNT, &c, Kind::Pages, 1, M, &changes(json!({"excerpt": "x"})), true).unwrap_err(), "unsupported");
    assert_eq!(t.join().unwrap().len(), 3);

    // The server changed the title (e.g. filtered markup): unverified.
    let (srv, c) = setup();
    let mut filtered = item("post", 1, "2026-03-05T00:00:00");
    filtered["title"] = json!({"raw": "alert(1)"});
    let t = serve(srv, vec![step(GET1, 200, item("post", 1, M)), step(POST1, 200, filtered)]);
    let ch = changes(json!({"title": "<script>alert(1)</script>"}));
    assert_eq!(update_with(root, ACCOUNT, &c, Kind::Posts, 1, M, &ch, true).unwrap_err(), "unverified");
    t.join().unwrap();
}
