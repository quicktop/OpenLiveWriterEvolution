//! Loopback-only tests for bulk edits and the offline sync cache
//! (`network::sync::bulk`, `cached_posts`). Every server is a scripted
//! `127.0.0.1` listener; no real site, account secret or user data is used.
use super::super::{cache_path, cached_posts_for, load, store_cache, sync_with, Cached, CACHE_VERSION};
use super::*;
use crate::network::tests::settings;
use std::{
    collections::BTreeMap,
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    thread,
    time::{Duration, Instant},
};

const ACCOUNT: &str = "0b5d7c1e-2a3f-4b6c-8d9e-0f1a2b3c4d5e";
const FUTURE: &str = "2099-01-02T03:04:05";

/// `(request line prefix, status, extra headers, body)`; status `0` drops the
/// connection after reading the request (a lost response).
type Step = (&'static str, u16, &'static str, Value);
type Log = Vec<(String, Vec<u8>)>;

fn accept(srv: &TcpListener, wait: Duration) -> Option<TcpStream> {
    srv.set_nonblocking(true).unwrap();
    let end = Instant::now() + wait;
    loop {
        match srv.accept() {
            Ok((s, _)) => {
                s.set_nonblocking(false).unwrap();
                s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
                return Some(s);
            }
            Err(_) if Instant::now() < end => thread::sleep(Duration::from_millis(10)),
            Err(_) => return None,
        }
    }
}
fn read(s: &TcpStream) -> (String, Vec<u8>) {
    let mut r = BufReader::new(s);
    let mut first = String::new();
    r.read_line(&mut first).unwrap();
    let mut length = 0;
    loop {
        let mut line = String::new();
        assert!(r.read_line(&mut line).unwrap() > 0);
        if line == "\r\n" {
            break;
        }
        if let Some(v) = line.to_lowercase().strip_prefix("content-length:") {
            length = v.trim().parse().unwrap();
        }
    }
    let mut body = vec![0; length];
    r.read_exact(&mut body).unwrap();
    (first, body)
}
/// Serve `steps` in order; any request beyond the script fails the test
/// (this is what proves "no retries").
fn serve(srv: TcpListener, steps: Vec<Step>) -> thread::JoinHandle<Log> {
    thread::spawn(move || {
        let mut log = vec![];
        for (want, code, extra, body) in steps {
            let Some(mut s) = accept(&srv, Duration::from_secs(5)) else { break };
            let (first, b) = read(&s);
            assert!(first.starts_with(want), "expected {want:?}, got {first:?}");
            log.push((first, b));
            if code == 0 {
                continue;
            }
            let text = body.to_string();
            write!(
                s,
                "HTTP/1.1 {code} X\r\nConnection: close\r\nContent-Type: application/json\r\n{extra}Content-Length: {}\r\n\r\n{text}",
                text.len()
            )
            .unwrap();
        }
        if let Some(s) = accept(&srv, Duration::from_millis(150)) {
            let (first, _) = read(&s);
            panic!("unexpected request {first:?}");
        }
        log
    })
}
fn setup() -> (TcpListener, Settings) {
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let c: Settings = serde_json::from_value(settings(&srv)).unwrap();
    (srv, c)
}
fn post(id: u64, modified: &str, status: &str) -> Value {
    json!({"id":id,"status":status,"modified_gmt":modified,"date_gmt":"2098-05-05T05:05:05",
        "categories":[3],"tags":[4],"author":1})
}
fn items(list: &[(u64, &str)]) -> Vec<Item> {
    list.iter().map(|(id, m)| Item { id: *id, modified: (*m).to_owned() }).collect()
}
fn changes(v: Value) -> Changes {
    serde_json::from_value(v).unwrap()
}
const GET1: &str = "GET /wp-json/wp/v2/posts/1?context=edit&_fields=";
const GET2: &str = "GET /wp-json/wp/v2/posts/2?context=edit&_fields=";
const GET3: &str = "GET /wp-json/wp/v2/posts/3?context=edit&_fields=";
const POST1: &str = "POST /wp-json/wp/v2/posts/1?context=edit ";
const POST2: &str = "POST /wp-json/wp/v2/posts/2?context=edit ";

#[test]
fn invalid_requests_are_refused_before_any_network() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    // Never served: a request would fail the scripted-empty server.
    let (srv, c) = setup();
    let t = serve(srv, vec![]);
    let ok = items(&[(1, "2026-01-01T00:00:00")]);
    let cats = changes(json!({"categories":[2]}));
    assert_eq!(bulk_with(root, ACCOUNT, &c, &ok, &cats, false).unwrap_err(), "confirm");
    assert_eq!(bulk_with(root, "not-a-uuid", &c, &ok, &cats, true).unwrap_err(), "account");
    assert_eq!(bulk_with(root, ACCOUNT, &c, &[], &cats, true).unwrap_err(), "options");
    let dup = items(&[(1, "2026-01-01T00:00:00"), (1, "2026-01-01T00:00:00")]);
    assert_eq!(bulk_with(root, ACCOUNT, &c, &dup, &cats, true).unwrap_err(), "options");
    for bad in [items(&[(0, "2026-01-01T00:00:00")]), items(&[(1, "")]), items(&[(1, "yesterday")])] {
        assert_eq!(bulk_with(root, ACCOUNT, &c, &bad, &cats, true).unwrap_err(), "options");
    }
    let many: Vec<Item> = (1..=(MAX_ITEMS as u64 + 1)).map(|i| Item { id: i, modified: "2026-01-01T00:00:00".into() }).collect();
    assert_eq!(bulk_with(root, ACCOUNT, &c, &many, &cats, true).unwrap_err(), "options");
    for bad in [json!({}), json!({"categories":[]}), json!({"tags":[0]}), json!({"author":0})] {
        assert_eq!(bulk_with(root, ACCOUNT, &c, &ok, &changes(bad.clone()), true).unwrap_err(), "options", "{bad}");
    }
    for bad in ["2000-01-01T00:00:00", "2099-13-01T00:00:00", "soon"] {
        let ch = changes(json!({"date_gmt": bad}));
        assert_eq!(bulk_with(root, ACCOUNT, &c, &ok, &ch, true).unwrap_err(), "date", "{bad}");
    }
    // Unknown change keys (e.g. a status change) are not accepted at all.
    assert!(serde_json::from_value::<Changes>(json!({"status":"publish"})).is_err());
    assert_eq!(bulk_update_for(root, ACCOUNT, &ok, &cats, false).unwrap_err(), "confirm");
    assert!(t.join().unwrap().is_empty());
}

#[test]
fn writes_once_per_item_and_protects_conflicts() {
    let dir = tempfile::tempdir().unwrap();
    let (srv, c) = setup();
    let mut done = post(1, "2026-03-01T00:00:00", "publish");
    done["categories"] = json!([5, 6]);
    done["tags"] = json!([]);
    let t = serve(srv, vec![
        (GET1, 200, "", post(1, "2026-01-01T00:00:00", "publish")),
        (POST1, 200, "", done),
        // Changed since the user looked: no write.
        (GET2, 200, "", post(2, "2026-02-02T00:00:00", "draft")),
        // Already has the requested values: no write.
        (GET3, 200, "", json!({"id":3,"status":"draft","modified_gmt":"2026-01-01T00:00:00","categories":[6,5],"tags":[]})),
    ]);
    let r = bulk_with(
        dir.path(),
        ACCOUNT,
        &c,
        &items(&[(1, "2026-01-01T00:00:00Z"), (2, "2026-01-01T00:00:00"), (3, "2026-01-01T00:00:00")]),
        &changes(json!({"categories":[6,5,6],"tags":[]})),
        true,
    )
    .unwrap();
    let log = t.join().unwrap();
    assert_eq!(log.len(), 4);
    assert!(log[0].0.contains("modified_gmt"), "{}", log[0].0);
    let sent: Value = serde_json::from_slice(&log[1].1).unwrap();
    assert_eq!(sent, json!({"categories":[5,6],"tags":[]}));
    assert_eq!(r[0], Outcome { id: 1, ok: true, error: None, modified: Some("2026-03-01T00:00:00".into()), unchanged: false });
    assert_eq!(r[1], Outcome::fail(2, "conflict"));
    assert!(r[2].ok);
    assert!(r[2].unchanged);
    let json = serde_json::to_value(&r).unwrap();
    assert_eq!(json[1], json!({"id":2,"ok":false,"error":"conflict"}));
    assert!(json[0].get("error").is_none() && json[0].get("unchanged").is_none());
}

#[test]
fn schedule_only_applies_to_future_posts() {
    let dir = tempfile::tempdir().unwrap();
    let (srv, c) = setup();
    let mut moved = post(2, "2026-03-01T00:00:00", "future");
    moved["date_gmt"] = json!(FUTURE);
    let t = serve(srv, vec![
        (GET1, 200, "", post(1, "2026-01-01T00:00:00", "publish")),
        (GET2, 200, "", post(2, "2026-01-01T00:00:00", "future")),
        (POST2, 200, "", moved),
    ]);
    let r = bulk_with(
        dir.path(),
        ACCOUNT,
        &c,
        &items(&[(1, "2026-01-01T00:00:00"), (2, "2026-01-01T00:00:00")]),
        &changes(json!({"date_gmt": FUTURE})),
        true,
    )
    .unwrap();
    let log = t.join().unwrap();
    assert_eq!(r[0], Outcome::fail(1, "status"));
    assert!(r[1].ok);
    let sent: Value = serde_json::from_slice(&log[2].1).unwrap();
    assert_eq!(sent, json!({"date_gmt": FUTURE}));
}

#[test]
fn lost_unverified_and_refused_writes_are_never_retried() {
    let dir = tempfile::tempdir().unwrap();
    let (srv, c) = setup();
    // Item 1: response lost. Item 2: 2xx without the new author. Item 3:
    // server refuses the read with 401, so the rest are skipped unsent.
    let t = serve(srv, vec![
        (GET1, 200, "", post(1, "2026-01-01T00:00:00", "publish")),
        (POST1, 0, "", Value::Null),
        (GET2, 200, "", post(2, "2026-01-01T00:00:00", "publish")),
        (POST2, 200, "", post(2, "2026-03-03T00:00:00", "publish")),
        (GET3, 401, "", json!({"code":"rest_forbidden"})),
    ]);
    let r = bulk_with(
        dir.path(),
        ACCOUNT,
        &c,
        &items(&[(1, "2026-01-01T00:00:00"), (2, "2026-01-01T00:00:00"), (3, "2026-01-01T00:00:00"), (4, "2026-01-01T00:00:00")]),
        &changes(json!({"author": 9})),
        true,
    )
    .unwrap();
    let log = t.join().unwrap();
    assert_eq!(log.len(), 5, "exactly one attempt per write");
    assert_eq!(r[0], Outcome::fail(1, "unconfirmed"));
    assert_eq!(r[1].error, Some("unverified"));
    assert_eq!(r[1].modified.as_deref(), Some("2026-03-03T00:00:00"));
    assert_eq!(r[2], Outcome::fail(3, "auth"));
    assert_eq!(r[3], Outcome::fail(4, "skipped"));
}

#[test]
fn rejected_and_missing_writes_are_reported_per_item() {
    let dir = tempfile::tempdir().unwrap();
    let (srv, c) = setup();
    let t = serve(srv, vec![
        (GET1, 200, "", post(1, "2026-01-01T00:00:00", "publish")),
        (POST1, 400, "", json!({"code":"rest_invalid_param"})),
        (GET2, 200, "", post(2, "2026-01-01T00:00:00", "publish")),
        (POST2, 410, "", json!({"code":"rest_gone"})),
        (GET3, 404, "", json!({"code":"rest_post_invalid_id"})),
    ]);
    let r = bulk_with(
        dir.path(),
        ACCOUNT,
        &c,
        &items(&[(1, "2026-01-01T00:00:00"), (2, "2026-01-01T00:00:00"), (3, "2026-01-01T00:00:00")]),
        &changes(json!({"tags":[11]})),
        true,
    )
    .unwrap();
    t.join().unwrap();
    assert_eq!(r[0].error, Some("rejected"));
    assert_eq!(r[1].error, Some("missing"));
    assert_eq!(r[2].error, Some("http"));
}

fn cached(id: u64, modified: &str) -> Cached {
    Cached {
        id,
        title: format!("文章 {id}"),
        html: "<p>x</p>".into(),
        status: "future".into(),
        modified: modified.into(),
        categories: vec![3],
        tags: vec![4],
        author: 1,
        featured: 55,
        link: Some("https://example.invalid/?p=1".into()),
        date_gmt: Some("2098-05-05T05:05:05".into()),
        slug: format!("post-{id}"),
    }
}

#[test]
fn successful_writes_update_the_offline_cache() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (srv, c) = setup();
    let site = crate::network::validate(&c).unwrap().to_string();
    std::fs::create_dir_all(root.join("sync")).unwrap();
    let path = cache_path(root, ACCOUNT);
    store_cache(&path, &Cache {
        version: CACHE_VERSION,
        site,
        user: "writer".into(),
        watermark: "2026-01-01T00:00:00".into(),
        posts: vec![cached(1, "2026-01-01T00:00:00"), cached(2, "2025-12-01T00:00:00")],
        ..Cache::default()
    })
    .unwrap();
    let mut done = post(2, "2026-04-04T00:00:00", "future");
    done["date_gmt"] = json!(FUTURE);
    done["author"] = json!(7);
    let t = serve(srv, vec![
        (GET2, 200, "", post(2, "2025-12-01T00:00:00", "future")),
        (POST2, 200, "", done),
    ]);
    let r = bulk_with(root, ACCOUNT, &c, &items(&[(2, "2025-12-01T00:00:00")]), &changes(json!({"author":7,"date_gmt":FUTURE})), true).unwrap();
    t.join().unwrap();
    assert!(r[0].ok);
    let cache = load(&path);
    assert_eq!(cache.watermark, "2026-01-01T00:00:00", "next sync re-reads edited posts");
    assert_eq!(cache.posts[0].id, 2, "re-sorted by modified");
    assert_eq!(cache.posts[0].author, 7);
    assert_eq!(cache.posts[0].modified, "2026-04-04T00:00:00");
    assert_eq!(cache.posts[0].date_gmt.as_deref(), Some(FUTURE));
    assert_eq!(cache.posts[1].author, 1);
}

#[test]
fn sync_adds_link_thumbnail_and_ids_and_looks_media_up_once() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (srv, c) = setup();
    let list = |p1: Value| json!([p1, {
        "id":8,"status":"draft","modified_gmt":"2026-01-01T00:00:00","date_gmt":null,
        "title":{"raw":"草稿"},"content":{"raw":""},"categories":[],"tags":[],
        "author":2,"featured_media":0,"link":"http://insecure.invalid/?p=8"
    }]);
    let p1 = json!({
        "id":9,"status":"publish","modified_gmt":"2026-02-01T00:00:00","date_gmt":"2026-01-31T00:00:00",
        "title":{"raw":"有圖"},"content":{"raw":"<p>a</p>"},"categories":[7],"tags":[],
        "author":3,"featured_media":55,"link":"https://example.invalid/a"
    });
    let page = "GET /wp-json/wp/v2/posts?context=edit&status=any&orderby=modified&order=desc&per_page=100&page=1 ";
    let t = serve(srv.try_clone().unwrap(), vec![
        (page, 200, "X-WP-TotalPages: 1\r\n", list(p1.clone())),
        ("GET /wp-json/wp/v2/categories?include=7&", 200, "", json!([{"id":7,"name":"新聞"}])),
        ("GET /wp-json/wp/v2/media?include=55&", 200, "", json!([{"id":55,"source_url":"https://cdn.example/full.jpg",
            "media_details":{"sizes":{"thumbnail":{"source_url":"https://cdn.example/t.jpg"}}}}])),
    ]);
    let posts = sync_with(root, ACCOUNT, &c, false).unwrap();
    t.join().unwrap();
    assert_eq!(posts[0].id, 9);
    assert_eq!(posts[0].modified, "2026-02-01T00:00:00");
    assert_eq!(posts[0].updated, "2026-02-01T00:00:00Z");
    assert_eq!(posts[0].thumbnail.as_deref(), Some("https://cdn.example/t.jpg"));
    assert_eq!(posts[0].link.as_deref(), Some("https://example.invalid/a"));
    assert_eq!(posts[0].category_ids, vec![7]);
    assert_eq!(posts[0].author, 3);
    assert_eq!(posts[0].date.as_deref(), Some("2026-01-31T00:00:00"));
    assert_eq!(posts[1].link, None, "plain http links are dropped");
    assert_eq!(posts[1].thumbnail, None);
    assert_eq!(posts[1].date, None);
    let v = serde_json::to_value(&posts[0]).unwrap();
    for k in ["modified", "thumbnail", "link", "categoryIds", "tagIds", "author", "date"] {
        assert!(v.get(k).is_some(), "{k}");
    }
    // Incremental: media and terms are cached, so only the list is read.
    let t = serve(srv, vec![(page, 200, "X-WP-TotalPages: 1\r\n", json!([p1]))]);
    let again = sync_with(root, ACCOUNT, &c, false).unwrap();
    assert_eq!(t.join().unwrap().len(), 1);
    assert_eq!(again, posts);
}

#[test]
fn cached_posts_reads_offline_and_only_for_the_same_site_and_user() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let input: crate::accounts::Input = serde_json::from_value(json!({
        "name":"Blog","remember":false,
        "settings":{"site":"https://a.example.org/","user":"alice","password":"x","route":"wp",
            "host":"","port":21,"login":"","secret":"","folder":"","public":""}
    }))
    .unwrap();
    let account = crate::accounts::save(root, input).unwrap()["id"].as_str().unwrap().to_owned();
    assert_eq!(cached_posts_for(root, "nope").unwrap_err(), "account");
    assert!(cached_posts_for(root, &account).unwrap().is_empty(), "no cache yet");
    std::fs::create_dir_all(root.join("sync")).unwrap();
    let site = crate::network::endpoint("https://a.example.org/").unwrap().to_string();
    let path = cache_path(root, &account);
    let mut media = BTreeMap::new();
    media.insert(55, "https://cdn.example/t.jpg".to_owned());
    let mut cache = Cache {
        version: CACHE_VERSION,
        site,
        user: "alice".into(),
        watermark: "2026-01-01T00:00:00".into(),
        posts: vec![cached(1, "2026-01-01T00:00:00")],
        media,
        ..Cache::default()
    };
    cache.categories.insert(3, "分類".into());
    store_cache(&path, &cache).unwrap();
    let posts = cached_posts_for(root, &account).unwrap();
    assert_eq!(posts.len(), 1);
    assert_eq!(posts[0].categories, vec!["分類"]);
    assert_eq!(posts[0].tags, Vec::<String>::new());
    assert_eq!(posts[0].thumbnail.as_deref(), Some("https://cdn.example/t.jpg"));
    assert_eq!(posts[0].modified, "2026-01-01T00:00:00");
    let terms = super::super::cached_terms_for(root, &account, 1).unwrap();
    assert_eq!(terms["post"]["id"], 1);
    assert_eq!(terms["categories"][0]["id"], 3);
    assert!(terms["post"].get("html").is_none());
    assert!(super::super::cached_terms_for(root, &account, 2).unwrap()["post"].is_null());
    cache.user = "bob".into();
    store_cache(&path, &cache).unwrap();
    assert!(super::super::cached_terms_for(root, &account, 1).unwrap().is_null());
    assert!(cached_posts_for(root, &account).unwrap().is_empty(), "other user's cache is hidden");
}
