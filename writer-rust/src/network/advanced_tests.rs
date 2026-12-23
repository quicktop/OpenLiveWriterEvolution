//! Loopback-only tests for advanced post fields, term resolution and the
//! read-only `publish_options` / `media_library` helpers.
use super::*;
use crate::network::{
    publish, store,
    tests::{job, post, request, respond, settings},
};
use std::{
    io::{BufRead, BufReader, Write},
    net::{TcpListener, TcpStream},
    thread,
};

fn opts(v: Value) -> Options {
    serde_json::from_value(v).unwrap()
}
/// Accept one request and return it with all its header lines.
fn request_head(server: &TcpListener) -> (TcpStream, String) {
    let (s, _) = server.accept().unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let mut r = BufReader::new(s.try_clone().unwrap());
    let mut head = String::new();
    loop {
        let mut line = String::new();
        if r.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
            break;
        }
        head.push_str(&line);
    }
    (s, head)
}
fn reply(mut s: TcpStream, status: &str, extra: &str, body: &[u8]) {
    write!(
        s,
        "HTTP/1.1 {status}\r\nConnection: close\r\n{extra}Content-Length: {}\r\n\r\n",
        body.len()
    )
    .unwrap();
    s.write_all(body).unwrap();
}

#[test]
fn dates_and_status() {
    assert_eq!(gmt(0), "1970-01-01T00:00:00");
    assert_eq!(gmt(951_782_400), "2000-02-29T00:00:00");
    assert_eq!(gmt(1_797_244_245), "2026-12-14T10:30:45");
    assert!(valid_date("2026-12-31T23:59:59"));
    for bad in ["2026-12-31", "2026-13-01T00:00:00", "2026-12-31 23:59:59", "2026-12-31T24:00:00", "+026-12-31T00:00:00"] {
        assert!(!valid_date(bad), "{bad}");
    }
    let now = "2026-12-15T10:00:00";
    assert_eq!(Options::default().status(false, now), "draft");
    assert_eq!(Options::default().status(true, now), "publish");
    assert_eq!(opts(json!({"date":"2026-12-20T08:00:00"})).status(true, now), "future");
    assert_eq!(opts(json!({"date":"2026-12-20T08:00:00"})).status(false, now), "draft");
    assert_eq!(opts(json!({"date":"2026-01-01T08:00:00"})).status(true, now), "publish");
    assert_eq!(opts(json!({"visibility":"private","date":"2027-01-01T00:00:00"})).status(true, now), "private");
}
#[test]
fn local_validation_rejects_bad_options() {
    assert!(Options::default().check().is_ok());
    assert!(opts(json!({"categories":[1,"新分類"],"tags":["a&b"],"slug":"hello-world","excerpt":"line\nline","visibility":"password","password":"secret","date":"2026-12-20T08:00:00","featured":0,"author":3})).check().is_ok());
    for (bad, code) in [
        (json!({"visibility":"password"}), "password"),
        (json!({"visibility":"password","password":""}), "password"),
        (json!({"visibility":"secret"}), "options"),
        (json!({"slug":"a/b"}), "options"),
        (json!({"tags":["  "]}), "options"),
        (json!({"tags":[0]}), "options"),
        (json!({"categories":["a\u{0}b"]}), "options"),
        (json!({"author":0}), "options"),
        (json!({"date":"tomorrow"}), "date"),
    ] {
        assert_eq!(opts(bad.clone()).check().unwrap_err(), code, "{bad}");
    }
    assert!(serde_json::from_value::<Options>(json!({"tags":[-1]})).is_err());
}
#[test]
fn fill_sends_only_present_fields() {
    let mut body = json!({"title":"t","content":"c","status":"draft"});
    Options::default().fill(&mut body, None, None);
    assert_eq!(body, json!({"title":"t","content":"c","status":"draft"}));
    let o = opts(json!({"visibility":"public","password":"ignored","date":"","featured":0,"slug":" s "}));
    o.fill(&mut body, Some(vec![]), Some(vec![4]));
    assert_eq!(body["password"], "");
    assert_eq!(body["date_gmt"], Value::Null);
    assert_eq!(body["featured_media"], 0);
    assert_eq!(body["categories"], json!([]));
    assert_eq!(body["tags"], json!([4]));
    assert_eq!(body["slug"], "s");
    assert!(body.get("author").is_none() && body.get("excerpt").is_none());
}
#[test]
fn invalid_options_fail_before_any_request() {
    let dir = tempfile::tempdir().unwrap();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    srv.set_nonblocking(true).unwrap();
    let mut j = job(dir.path(), &srv);
    j.options = Some(opts(json!({"visibility":"password"})));
    assert_eq!(publish(dir.path(), j).unwrap_err(), "password");
    assert_eq!(srv.accept().unwrap_err().kind(), std::io::ErrorKind::WouldBlock);
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().filter(|e| e.as_ref().unwrap().path().extension().is_some_and(|x| x == "remote")).count(), 0);
}
#[test]
fn advanced_publish_resolves_terms_names_files_and_schedules() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut j = job(root, &srv);
    j.options = Some(opts(json!({
        "categories": [7, "Travel & Food", "新分類"],
        "tags": ["rust", 9, "Rust"],
        "author": 3,
        "slug": "Trip Notes",
        "excerpt": "短摘要",
        "visibility": "password",
        "password": "pw",
        "date": "2099-12-31T10:00:00",
        "featured": 55
    })));
    let t = thread::spawn(move || {
        let (s, _, _) = request(&srv);
        respond(s, json!({"id":1}));
        // "Travel & Food": exists, rendered with an entity.
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/categories?search=Travel+%26+Food&"), "{r}");
        respond(s, json!([{"id":11,"name":"Travel &amp; Food Extra"},{"id":12,"name":"travel &amp; food"}]));
        // "新分類": missing, created.
        let (s, _, _) = request(&srv);
        respond(s, json!([]));
        let (s, r, b) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/categories "));
        assert_eq!(serde_json::from_slice::<Value>(&b).unwrap(), json!({"name":"新分類"}));
        respond(s, json!({"id":13,"name":"新分類"}));
        // "rust": raced into existence -> term_exists.
        let (s, _, _) = request(&srv);
        respond(s, json!([]));
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/tags "));
        let e = json!({"code":"term_exists","data":{"status":400,"term_id":21}}).to_string();
        reply(s, "400 Bad Request", "Content-Type: application/json\r\n", e.as_bytes());
        // "Rust": found case-insensitively, same id -> deduplicated.
        let (s, _, _) = request(&srv);
        respond(s, json!([{"id":21,"name":"rust"}]));
        let (s, head) = request_head(&srv);
        assert!(head.starts_with("POST /wp-json/wp/v2/media "));
        assert!(head.contains("filename=\"trip-notes-20991231-01.png\""), "{head}");
        drop(s); // no response: a lost media upload is an error, not pending
    });
    assert_eq!(publish(root, j).unwrap_err(), "uncertain");
    t.join().unwrap();

    // Second attempt: images uploaded, post body carries every field.
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut j = job(root, &srv);
    j.options = Some(opts(json!({
        "categories": [7], "tags": [9], "author": 3, "slug": "trip-notes",
        "excerpt": "短摘要", "visibility": "password", "password": "pw",
        "date": "2099-12-31T10:00:00", "featured": 55
    })));
    let t = thread::spawn(move || {
        let (s, _, _) = request(&srv);
        respond(s, json!({"id":1}));
        let (s, _, _) = request(&srv);
        respond(s, json!({"source_url":"https://cdn.example/trip.png"}));
        let (s, r, b) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/posts "));
        let body: Value = serde_json::from_slice(&b).unwrap();
        assert_eq!(body["status"], "future");
        assert_eq!(body["date_gmt"], "2099-12-31T10:00:00");
        assert_eq!(body["password"], "pw");
        assert_eq!(body["categories"], json!([7]));
        assert_eq!(body["tags"], json!([9]));
        assert_eq!(body["author"], 3);
        assert_eq!(body["slug"], "trip-notes");
        assert_eq!(body["excerpt"], "短摘要");
        assert_eq!(body["featured_media"], 55);
        let mut p = post();
        p["status"] = json!("future");
        p["link"] = json!("https://example.org/?p=42");
        respond(s, p);
    });
    let out = publish(root, j).unwrap();
    t.join().unwrap();
    assert_eq!(out["status"], "future");
    assert_eq!(out["link"], "https://example.org/?p=42");
}
#[test]
fn term_creation_without_rights_stops_before_the_post() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut j = job(root, &srv);
    let id = j.id.clone();
    j.options = Some(opts(json!({"tags":["new"]})));
    let t = thread::spawn(move || {
        let (s, _, _) = request(&srv);
        respond(s, json!({"id":1}));
        let (s, _, _) = request(&srv);
        respond(s, json!([]));
        let (s, _, _) = request(&srv);
        reply(s, "403 Forbidden", "", br#"{"code":"rest_cannot_create"}"#);
    });
    assert_eq!(publish(root, j).unwrap_err(), "terms");
    t.join().unwrap();
    assert_eq!(crate::network::status(root, &id).unwrap()["pending"], false);
}
#[test]
fn scheduling_a_published_post_is_a_downgrade() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let first = job(root, &srv);
    let mut next = job(root, &srv);
    next.id = first.id.clone();
    next.parts = vec![first.parts.concat()];
    next.options = Some(opts(json!({"date":"2099-01-01T00:00:00"})));
    // Keep the draft html equal to the single-part job.
    let t = thread::spawn(move || {
        let (s, _, _) = request(&srv);
        respond(s, json!({"id":1}));
        let (s, _, _) = request(&srv);
        respond(s, json!({"source_url":"https://cdn.example/one.png"}));
        let (s, _, _) = request(&srv);
        respond(s, post());
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/posts/42?context=edit"));
        respond(s, post());
    });
    publish(root, first).unwrap();
    // parts with data URLs and a single-part job differ only in the split;
    // the backend sees an odd count (1) and identical html, so this is valid.
    assert_eq!(publish(root, next).unwrap_err(), "downgrade");
    t.join().unwrap();
}
#[test]
fn options_are_read_only_and_include_the_linked_post() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let raw = settings(&srv);
    let first = job(root, &srv);
    let id = first.id.clone();
    let t = thread::spawn(move || {
        // A first publish links the draft to post 42.
        let (s, _, _) = request(&srv);
        respond(s, json!({"id":1}));
        let (s, _, _) = request(&srv);
        respond(s, json!({"source_url":"https://cdn.example/one.png"}));
        let (s, _, _) = request(&srv);
        respond(s, post());
        let mut log = vec![];
        fn answer(srv: &TcpListener, log: &mut Vec<String>, extra: &str, v: Value) {
            let (s, head) = request_head(srv);
            log.push(head.lines().next().unwrap().to_owned());
            reply(s, "200 OK", extra, v.to_string().as_bytes());
        }
        answer(&srv, &mut log, "", json!({"id":1,"name":"Me"}));
        answer(&srv, &mut log, "X-WP-TotalPages: 2\r\n", json!([{"id":1,"name":"A &amp; B","parent":0}]));
        answer(&srv, &mut log, "X-WP-TotalPages: 2\r\n", json!([{"id":2,"name":"C","parent":1}]));
        answer(&srv, &mut log, "", json!([{"id":9,"name":"tag"}]));
        let (s, head) = request_head(&srv);
        log.push(head.lines().next().unwrap().to_owned());
        reply(s, "403 Forbidden", "", b"{}");
        let mut p = post();
        p["categories"] = json!([2]);
        p["slug"] = json!("hello");
        p["excerpt"] = json!({"raw":"ex"});
        p["featured_media"] = json!(5);
        p["date_gmt"] = json!("2026-01-01T00:00:00");
        answer(&srv, &mut log, "", p);
        log
    });
    publish(root, first).unwrap();
    let before = std::fs::read(root.join(format!("{id}.remote"))).unwrap();
    let v = options(root, None, raw, Some(&id)).unwrap();
    let log = t.join().unwrap();
    assert!(log.iter().all(|l| l.starts_with("GET ")), "{log:?}");
    assert_eq!(v["categories"], json!([{"id":1,"name":"A & B","parent":0},{"id":2,"name":"C","parent":1}]));
    assert_eq!(v["authors"], json!([{"id":1,"name":"Me"}]));
    assert_eq!(v["post"]["categories"], json!([2]));
    assert_eq!(v["post"]["excerpt"], "ex");
    assert_eq!(v["post"]["featured"], 5);
    assert_eq!(std::fs::read(root.join(format!("{id}.remote"))).unwrap(), before);
    assert_eq!(store::list(root).unwrap().drafts.len(), 1);
}
#[test]
fn media_library_fetches_thumbnails_without_credentials() {
    let dir = tempfile::tempdir().unwrap();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let files = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://{}", files.local_addr().unwrap());
    let raw = settings(&srv);
    let png = b"\x89PNG\r\n\x1a\nthumb".to_vec();
    let t = thread::spawn(move || {
        let (s, head) = request_head(&srv);
        assert!(head.starts_with("GET /wp-json/wp/v2/media?media_type=image&per_page=20&page=2&"));
        assert!(head.contains("search=cat"));
        assert!(head.to_ascii_lowercase().contains("authorization: basic"));
        let list = json!([
            {"id":5,"title":{"rendered":"Cat &amp; dog"},"alt_text":"a cat","source_url":format!("{base}/full.png"),
             "media_details":{"sizes":{"thumbnail":{"source_url":format!("{base}/thumb.png")}}}},
            {"id":6,"title":{"rendered":"bad"},"source_url":"https://user:pw@example.org/x.png"},
            {"id":7,"title":{"rendered":"svg"},"source_url":format!("{base}/x.svg")}
        ]);
        reply(s, "200 OK", "X-WP-TotalPages: 3\r\n", list.to_string().as_bytes());
        let (s, head) = request_head(&files);
        assert!(head.starts_with("GET /thumb.png "));
        assert!(!head.to_ascii_lowercase().contains("authorization"), "{head}");
        reply(s, "200 OK", "", &png);
        let (s, head) = request_head(&files);
        assert!(head.starts_with("GET /x.svg "));
        reply(s, "200 OK", "", b"<svg/>");
    });
    let v = media(dir.path(), None, raw, 2, " cat ").unwrap();
    t.join().unwrap();
    assert_eq!(v["pages"], 3);
    let items = v["items"].as_array().unwrap();
    assert_eq!(items.len(), 2);
    assert_eq!(items[0]["title"], "Cat & dog");
    assert_eq!(items[0]["thumb"], format!("data:image/png;base64,{}", STANDARD.encode(b"\x89PNG\r\n\x1a\nthumb")));
    assert_eq!(items[1]["id"], 7);
    assert_eq!(items[1]["thumb"], Value::Null);
}

#[test]
fn category_names_are_scoped_to_the_selected_parent() {
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let c: Settings = serde_json::from_value(settings(&srv)).unwrap();
    let wp = Wp::new(&c, &Url::parse(&c.site).unwrap()).unwrap();
    let server = thread::spawn(move || {
        let (s, r, _) = request(&srv);
        assert!(r.contains("parent=7"));
        respond(s, json!([{"id":11,"name":"教學","parent":8}]));
        let (s, r, b) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/categories "));
        assert_eq!(serde_json::from_slice::<Value>(&b).unwrap(), json!({"name":"教學","parent":7}));
        respond(s, json!({"id":12,"name":"教學","parent":7}));
        let (s, r, _) = request(&srv);
        assert!(r.contains("parent=0"));
        respond(s, json!([{"id":11,"name":"教學","parent":8},{"id":13,"name":"教學","parent":0}]));
    });
    let o = opts(json!({"categories":[2,{"name":"教學","parent":7},{"name":"教學","parent":0}]}));
    o.check().unwrap();
    assert_eq!(o.terms(&wp).unwrap().0, Some(vec![2,12,13]));
    server.join().unwrap();
    assert!(opts(json!({"tags":[{"name":"bad","parent":7}]})).check().is_err());
    assert!(opts(json!({"categories":[{"name":" ","parent":7}]})).check().is_err());
}
