//! Loopback-only tests for the site manager (`network::site`). Every server
//! here is a scripted `127.0.0.1` listener; no real site is contacted.
use super::*;
use crate::network::tests::settings;
use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    thread,
    time::{Duration, Instant},
};

/// `(request line prefix, status, extra headers, body)`; status `0` drops the
/// connection after reading the request (a lost response).
type Step = (&'static str, u16, &'static str, Value);
type Log = Vec<(String, Vec<u8>)>;

fn accept(srv: &TcpListener) -> Option<TcpStream> {
    srv.set_nonblocking(true).unwrap();
    let end = Instant::now() + Duration::from_secs(5);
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
/// Serve `steps` in order and return what was requested. Stops early (without
/// hanging) when the code under test sends fewer requests.
fn serve(srv: TcpListener, steps: Vec<Step>) -> thread::JoinHandle<Log> {
    thread::spawn(move || {
        let mut log = vec![];
        for (want, code, extra, body) in steps {
            let Some(mut s) = accept(&srv) else { break };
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
        // Anything beyond the script is a test failure.
        if let Some(s) = accept_quick(&srv) {
            let (first, _) = read(&s);
            panic!("unexpected request {first:?}");
        }
        log
    })
}
fn accept_quick(srv: &TcpListener) -> Option<TcpStream> {
    srv.set_nonblocking(true).unwrap();
    thread::sleep(Duration::from_millis(100));
    srv.accept().ok().map(|(s, _)| {
        s.set_nonblocking(false).unwrap();
        s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
        s
    })
}
fn setup() -> (TcpListener, Settings) {
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let c: Settings = serde_json::from_value(settings(&srv)).unwrap();
    (srv, c)
}
fn post_type() -> Value {
    json!({"slug":"post","name":"Posts","rest_base":"posts","rest_namespace":"wp/v2","hierarchical":false,
        "taxonomies":["category","post_tag"],"supports":{"revisions":true}})
}
fn page_type() -> Value {
    json!({"slug":"page","name":"Pages","rest_base":"pages","rest_namespace":"wp/v2","hierarchical":true,"taxonomies":[],"supports":{"revisions":true}})
}
fn book_type() -> Value {
    json!({"slug":"book","name":"Books &amp; more","rest_base":"books","rest_namespace":"wp/v2","taxonomies":["genre"]})
}
fn item(id: u64, modified: &str) -> Value {
    json!({"id":id,"status":"draft","modified_gmt":modified,"date_gmt":"2026-01-01T00:00:00",
        "title":{"raw":"頁面標題"},"content":{"raw":"<p>內容</p>"},"excerpt":{"raw":""},
        "slug":"x","parent":0,"link":"https://example.invalid/?p=1",
        "categories":[3],"tags":[],"genre":[7],"acf":{"price":"10","tagline":"hi"}})
}
fn never() -> (TcpListener, Settings) {
    // A bound listener that is never served: any request would hang/fail.
    setup()
}

#[test]
fn slugs_and_local_validation_need_no_network() {
    assert!(slug_ok("post") && slug_ok("my_cpt-2"));
    let long = "x".repeat(65);
    for bad in ["", "Post", "../x", "a/b", "a?b", "a b", long.as_str()] {
        assert!(!slug_ok(bad), "{bad}");
    }
    let (_srv, c) = never();
    assert_eq!(status_with(&c, "post", 1, "publish", None, "m", false).unwrap_err(), "confirm");
    assert_eq!(acf_with(&c, "post", 1, &json!({"a":1}), "m", false).unwrap_err(), "confirm");
    assert_eq!(term_save_with(&c, "category", &Term::default(), false).unwrap_err(), "confirm");
    assert_eq!(term_delete_with(&c, "category", 5, "x", false).unwrap_err(), "confirm");
    assert_eq!(status_with(&c, "post", 1, "trash", None, "m", true).unwrap_err(), "options");
    assert_eq!(status_with(&c, "post", 1, "future", None, "m", true).unwrap_err(), "date");
    assert_eq!(status_with(&c, "post", 1, "future", Some("2000-01-01T00:00:00"), "m", true).unwrap_err(), "date");
    assert_eq!(status_with(&c, "post", 1, "draft", Some("soon"), "m", true).unwrap_err(), "date");
    assert_eq!(status_with(&c, "post", 0, "draft", None, "m", true).unwrap_err(), "post");
    assert_eq!(acf_with(&c, "post", 1, &json!({}), "m", true).unwrap_err(), "fields");
    assert_eq!(acf_with(&c, "post", 1, &json!([1]), "m", true).unwrap_err(), "fields");
    assert_eq!(acf_with(&c, "post", 1, &json!({"a":"\u{0}"}), "m", true).unwrap_err(), "fields");
    assert_eq!(items_with(&c, "post", "trash", "", 1).unwrap_err(), "options");
    assert_eq!(items_with(&c, "post", "any", "a\u{1}", 1).unwrap_err(), "options");
    assert_eq!(term_delete_with(&c, "category", 5, "", true).unwrap_err(), "term");
    assert_eq!(import_with(Path::new("."), &c, "page", 0, None).unwrap_err(), "post");
    let term = |v: Value| serde_json::from_value::<Term>(v).unwrap();
    assert!(term(json!({"name":"新分類","slug":"new","description":"a\nb","parent":2})).check().is_ok());
    assert!(term(json!({"id":4,"description":""})).check().is_ok());
    for bad in [json!({}), json!({"name":" "}), json!({"name":"a","slug":"a/b"}), json!({"id":0,"name":"a"}), json!({"id":3,"parent":3}), json!({"name":"a\u{7}"})] {
        assert_eq!(term(bad.clone()).check().unwrap_err(), "term", "{bad}");
    }
}

#[test]
fn hidden_and_foreign_types_are_refused_before_item_access() {
    let (srv, c) = setup();
    // Attachment and path tricks are refused locally.
    assert_eq!(items_with(&c, "attachment", "any", "", 1).unwrap_err(), "kind");
    assert_eq!(item_with(&c, "../users", 1).unwrap_err(), "kind");
    // A type served outside wp/v2 is refused after the type lookup only.
    let t = serve(srv, vec![("GET /wp-json/wp/v2/types/shop?context=edit ", 200, "", json!({"slug":"shop","rest_base":"shop","rest_namespace":"wc/v3"}))]);
    assert_eq!(item_with(&c, "shop", 1).unwrap_err(), "kind");
    assert_eq!(t.join().unwrap().len(), 1);
}

#[test]
fn types_lists_manageable_kinds_posts_first() {
    let (srv, c) = setup();
    let types = json!({
        "book": book_type(), "page": page_type(), "post": post_type(),
        "attachment": {"slug":"attachment","rest_base":"media","rest_namespace":"wp/v2"},
        "wp_block": {"slug":"wp_block","rest_base":"blocks","rest_namespace":"wp/v2"},
        "shop": {"slug":"shop","rest_base":"shop","rest_namespace":"wc/v3"},
        "evil": {"slug":"evil","rest_base":"../users","rest_namespace":"wp/v2"}
    });
    let taxes = json!({
        "category": {"slug":"category","name":"Categories","rest_base":"categories","hierarchical":true,"types":["post"]},
        "genre": {"slug":"genre","name":"Genres","rest_base":"genre","types":["book"]},
        "nav_menu": {"slug":"nav_menu","rest_base":"menus"}
    });
    let t = serve(srv, vec![
        ("GET /wp-json/wp/v2/types?context=edit ", 200, "", types),
        ("GET /wp-json/wp/v2/taxonomies?context=edit ", 200, "", taxes),
    ]);
    let v = types_with(&c).unwrap();
    t.join().unwrap();
    let slugs: Vec<&str> = v["types"].as_array().unwrap().iter().map(|k| k["slug"].as_str().unwrap()).collect();
    assert_eq!(slugs, ["post", "page", "book"]);
    assert_eq!(v["types"][0]["linkable"], true);
    assert_eq!(v["types"][1]["linkable"], true);
    assert_eq!(v["types"][2]["name"], "Books & more");
    assert_eq!(v["types"][0]["revisions"], true);
    let taxes: Vec<&str> = v["taxonomies"].as_array().unwrap().iter().map(|k| k["slug"].as_str().unwrap()).collect();
    assert_eq!(taxes, ["category", "genre"]);
    assert_eq!(v["taxonomies"][0]["hierarchical"], true);
}

#[test]
fn items_pass_status_search_and_paging() {
    let (srv, c) = setup();
    let t = serve(srv, vec![
        ("GET /wp-json/wp/v2/types/page?context=edit ", 200, "", page_type()),
        ("GET /wp-json/wp/v2/pages?", 200, "X-WP-TotalPages: 3\r\n", json!([
            {"id":9,"title":{"raw":"A & B"},"status":"future","modified_gmt":"2026-02-01T00:00:00","link":"http://insecure.invalid/"},
            {"id":0,"title":{"raw":"bad"}},
            {"id":8,"title":{"rendered":"R &amp; D"},"status":"private","link":"https://example.invalid/r"}
        ])),
    ]);
    let v = items_with(&c, "page", "future", " 關於 ", 2).unwrap();
    let log = t.join().unwrap();
    let q = &log[1].0;
    for part in ["context=edit", "status=future", "page=2", "per_page=50", "search=%E9%97%9C%E6%96%BC"] {
        assert!(q.contains(part), "{part} in {q}");
    }
    assert_eq!(v["pages"], 3);
    assert_eq!(v["items"].as_array().unwrap().len(), 2);
    assert_eq!(v["items"][0]["title"], "A & B");
    assert_eq!(v["items"][0]["link"], Value::Null, "only https links are returned");
    assert_eq!(v["items"][1]["title"], "R & D");
}

#[test]
fn item_returns_terms_and_acf_and_revisions_are_sorted() {
    let (srv, c) = setup();
    let t = serve(srv, vec![
        ("GET /wp-json/wp/v2/types/book?context=edit ", 200, "", book_type()),
        ("GET /wp-json/wp/v2/books/5?context=edit ", 200, "", item(5, "m1")),
        ("GET /wp-json/wp/v2/types/book?context=edit ", 200, "", book_type()),
        ("GET /wp-json/wp/v2/books/5/revisions?", 200, "", json!([
            {"id":11,"parent":5,"date_gmt":"2026-01-01T00:00:00","title":{"raw":"old"},"content":{"raw":"<p>a</p>"}},
            {"id":12,"parent":5,"date_gmt":"2026-03-01T00:00:00","title":{"raw":"new"},"content":{"raw":"<p>b</p>"}},
            {"id":13,"parent":99,"date_gmt":"2026-04-01T00:00:00","title":{"raw":"other"},"content":{"raw":""}}
        ])),
    ]);
    let v = item_with(&c, "book", 5).unwrap();
    assert_eq!(v["title"], "頁面標題");
    assert_eq!(v["html"], "<p>內容</p>");
    assert_eq!(v["terms"]["genre"], json!([7]));
    assert_eq!(v["acf"]["price"], "10");
    let r = revisions_with(&c, "book", 5).unwrap();
    t.join().unwrap();
    let ids: Vec<u64> = r["revisions"].as_array().unwrap().iter().map(|x| x["id"].as_u64().unwrap()).collect();
    assert_eq!(ids, [12, 11]);
}

#[test]
fn importing_current_pages_and_posts_links_but_revisions_do_not() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let (srv, c) = setup();
    let post = json!({"id":42,"status":"publish","modified_gmt":"2026-01-01T00:00:00","title":{"raw":"文章"},"content":{"raw":"<p>post</p>"}});
    let mut page_item = item(42, "m");
    page_item["type"] = json!("page");
    let t = serve(srv, vec![
        // Page: linked to pages/42.
        ("GET /wp-json/wp/v2/types/page?context=edit ", 200, "", page_type()),
        ("GET /wp-json/wp/v2/pages/42?context=edit ", 200, "", page_item),
        // Post revision: unlinked.
        ("GET /wp-json/wp/v2/types/post?context=edit ", 200, "", post_type()),
        ("GET /wp-json/wp/v2/posts/42/revisions/7?context=edit ", 200, "", json!({"id":7,"parent":42,"title":{"raw":"舊版"},"content":{"raw":"<p>old</p>"}})),
        // Current post: linked through sync.
        ("GET /wp-json/wp/v2/posts/42?context=edit ", 200, "", post),
    ]);
    let page = import_with(root, &c, "page", 42, None).unwrap();
    assert_eq!(page["linked"], true);
    let pid = page["draft"]["id"].as_str().unwrap().to_owned();
    let state = crate::network::state(root, &pid).unwrap();
    assert_eq!((state.kind.as_str(), state.base.as_str(), state.post), ("page", "pages", 42));
    assert_eq!(store::load(root, &pid).unwrap().html, "<p>內容</p>");
    let rev = import_with(root, &c, "post", 42, Some(7)).unwrap();
    assert_eq!(rev["linked"], false);
    let rid = rev["draft"]["id"].as_str().unwrap().to_owned();
    assert!(!root.join(format!("{rid}.remote")).exists());
    assert_eq!(store::load(root, &rid).unwrap().title, "舊版");
    let linked = import_with(root, &c, "post", 42, None).unwrap();
    t.join().unwrap();
    assert_eq!(linked["linked"], true);
    let lid = linked["draft"]["id"].as_str().unwrap();
    assert_eq!(crate::network::state(root, lid).unwrap().post, 42);
    assert_ne!(pid, rid);
}

#[test]
fn status_change_checks_conflict_then_writes_once() {
    let (srv, c) = setup();
    let t = serve(srv, vec![
        ("GET /wp-json/wp/v2/types/page?context=edit ", 200, "", page_type()),
        ("GET /wp-json/wp/v2/pages/5?context=edit ", 200, "", item(5, "changed")),
    ]);
    assert_eq!(status_with(&c, "page", 5, "private", None, "seen", true).unwrap_err(), "conflict");
    assert_eq!(t.join().unwrap().len(), 2, "no write after a conflict");

    let (srv, c) = setup();
    let mut done = item(5, "m2");
    done["status"] = json!("future");
    let t = serve(srv, vec![
        ("GET /wp-json/wp/v2/types/page?context=edit ", 200, "", page_type()),
        ("GET /wp-json/wp/v2/pages/5?context=edit ", 200, "", item(5, "seen")),
        ("POST /wp-json/wp/v2/pages/5?context=edit ", 200, "", done),
    ]);
    let r = status_with(&c, "page", 5, "future", Some("2999-01-01T08:00:00"), "seen", true).unwrap();
    let log = t.join().unwrap();
    let body: Value = serde_json::from_slice(&log[2].1).unwrap();
    assert_eq!(body, json!({"status":"future","date_gmt":"2999-01-01T08:00:00"}));
    assert_eq!(r["status"], "future");
}

#[test]
fn lost_write_response_is_unconfirmed_and_not_retried() {
    let (srv, c) = setup();
    let t = serve(srv, vec![
        ("GET /wp-json/wp/v2/types/post?context=edit ", 200, "", post_type()),
        ("GET /wp-json/wp/v2/posts/5?context=edit ", 200, "", item(5, "seen")),
        ("POST /wp-json/wp/v2/posts/5?context=edit ", 0, "", Value::Null),
    ]);
    assert_eq!(status_with(&c, "post", 5, "draft", None, "seen", true).unwrap_err(), "unconfirmed");
    assert_eq!(t.join().unwrap().len(), 3);
}

#[test]
fn acf_updates_only_existing_fields() {
    let (srv, c) = setup();
    let t = serve(srv, vec![
        ("GET /wp-json/wp/v2/types/book?context=edit ", 200, "", book_type()),
        ("GET /wp-json/wp/v2/books/5?context=edit ", 200, "", item(5, "seen")),
    ]);
    assert_eq!(acf_with(&c, "book", 5, &json!({"secret_field":"x"}), "seen", true).unwrap_err(), "fields");
    assert_eq!(t.join().unwrap().len(), 2);

    let (srv, c) = setup();
    let mut done = item(5, "m2");
    done["acf"]["price"] = json!("12");
    let t = serve(srv, vec![
        ("GET /wp-json/wp/v2/types/book?context=edit ", 200, "", book_type()),
        ("GET /wp-json/wp/v2/books/5?context=edit ", 200, "", item(5, "seen")),
        ("POST /wp-json/wp/v2/books/5?context=edit ", 200, "", done),
    ]);
    let r = acf_with(&c, "book", 5, &json!({"price":"12"}), "seen", true).unwrap();
    let log = t.join().unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&log[2].1).unwrap(), json!({"acf":{"price":"12"}}));
    assert_eq!(r["acf"]["price"], "12");
}

#[test]
fn terms_list_save_and_delete() {
    let (srv, c) = setup();
    let cat = json!({"slug":"category","rest_base":"categories","hierarchical":true});
    let tag = json!({"slug":"post_tag","rest_base":"tags","hierarchical":false});
    let t = serve(srv, vec![
        ("GET /wp-json/wp/v2/taxonomies/category?context=edit ", 200, "", cat.clone()),
        ("GET /wp-json/wp/v2/categories?", 200, "X-WP-TotalPages: 1\r\n", json!([{"id":3,"name":"A &amp; B","slug":"a-b","parent":0,"count":2}])),
        ("GET /wp-json/wp/v2/taxonomies/category?context=edit ", 200, "", cat.clone()),
        ("POST /wp-json/wp/v2/categories ", 201, "", json!({"id":9,"name":"新","slug":"new","parent":3,"count":0})),
        ("GET /wp-json/wp/v2/taxonomies/post_tag?context=edit ", 200, "", tag.clone()),
        ("GET /wp-json/wp/v2/taxonomies/category?context=edit ", 200, "", cat.clone()),
        ("GET /wp-json/wp/v2/categories/3?", 200, "", json!({"id":3,"name":"Renamed"})),
        ("GET /wp-json/wp/v2/taxonomies/category?context=edit ", 200, "", cat),
        ("GET /wp-json/wp/v2/categories/3?", 200, "", json!({"id":3,"name":"A &amp; B"})),
        ("DELETE /wp-json/wp/v2/categories/3?force=true ", 200, "", json!({"deleted":true,"previous":{"id":3}})),
    ]);
    let list = terms_with(&c, "category", "", 1).unwrap();
    assert_eq!(list["terms"][0]["name"], "A & B");
    assert_eq!(list["hierarchical"], true);
    let term: Term = serde_json::from_value(json!({"name":" 新 ","slug":"new","parent":3})).unwrap();
    assert_eq!(term_save_with(&c, "category", &term, true).unwrap()["id"], 9);
    // A parent is meaningless for a flat taxonomy: refused before any write.
    assert_eq!(term_save_with(&c, "post_tag", &term, true).unwrap_err(), "term");
    assert_eq!(term_delete_with(&c, "category", 3, "A & B", true).unwrap_err(), "conflict");
    assert_eq!(term_delete_with(&c, "category", 3, "A & B", true).unwrap()["deleted"], true);
    let log = t.join().unwrap();
    assert_eq!(serde_json::from_slice::<Value>(&log[3].1).unwrap(), json!({"name":"新","slug":"new","parent":3}));
    assert_eq!(log.len(), 10);
}
