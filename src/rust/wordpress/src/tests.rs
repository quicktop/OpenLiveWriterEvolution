//! Local mock-server tests only. They never contact a real site.
//! 僅使用本機模擬伺服器，不連線到任何真實網站。

use super::*;
use serde_json::json;
use std::{
    io::{BufRead, BufReader, ErrorKind, Write},
    net::{TcpListener, TcpStream},
    thread::{self, JoinHandle},
    time::Instant,
};

#[derive(Debug, Clone)]
struct Request {
    line: String,
    headers: Vec<(String, String)>,
}

impl Request {
    fn header(&self, name: &str) -> Option<&str> {
        self.headers.iter().find(|(n, _)| n.eq_ignore_ascii_case(name)).map(|(_, v)| v.as_str())
    }
    fn target(&self) -> &str {
        self.line.split(' ').nth(1).unwrap()
    }
}

fn read_request(stream: &mut TcpStream) -> Request {
    stream.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let mut reader = BufReader::new(stream);
    let mut line = String::new();
    reader.read_line(&mut line).unwrap();
    let mut headers = Vec::new();
    loop {
        let mut header = String::new();
        assert!(reader.read_line(&mut header).unwrap() > 0);
        if header == "\r\n" {
            break;
        }
        let (name, value) = header.trim_end().split_once(':').unwrap();
        headers.push((name.trim().to_owned(), value.trim().to_owned()));
    }
    Request { line: line.trim_end().to_owned(), headers }
}

/// Serves `count` connections; every request must be a GET carrying the test credentials.
fn serve(
    count: usize,
    mut handler: impl FnMut(&Request, &mut TcpStream) + Send + 'static,
) -> (String, JoinHandle<Vec<Request>>) {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let root = format!("http://{}/wp-json/", listener.local_addr().unwrap());
    let handle = thread::spawn(move || {
        let mut seen = Vec::new();
        for _ in 0..count {
            let (mut stream, _) = listener.accept().unwrap();
            let request = read_request(&mut stream);
            assert!(request.line.starts_with("GET "), "only GET is allowed: {}", request.line);
            assert_eq!(request.header("authorization"), Some("Basic d3JpdGVyOmFiY2RlZmdo"));
            assert_eq!(request.header("cookie"), None);
            handler(&request, &mut stream);
            seen.push(request);
        }
        seen
    });
    (root, handle)
}

fn reply(stream: &mut TcpStream, status: &str, headers: &str, body: &str) {
    let _ = write!(
        stream,
        "HTTP/1.1 {status}\r\nConnection: close\r\nContent-Type: application/json\r\n{headers}Content-Length: {}\r\n\r\n{body}",
        body.len()
    );
}

fn account(root: &str) -> Account {
    Account { root: root.to_owned(), username: "writer".into(), password: Secret::new("abcd efgh") }
}

fn reader(root: &str) -> Reader {
    Reader::new(account(root), Cancel::new()).unwrap()
}

fn post(id: u64, categories: &[u64], tags: &[u64]) -> Value {
    json!({
        "id": id, "status": "draft", "date_gmt": "2026-12-13T05:00:00", "modified_gmt": "2026-12-14T06:30:00",
        "title": {"raw": format!("文章 {id} &amp;"), "rendered": "x"},
        "content": {"raw": "<!-- wp:html --><p>內容</p><!-- /wp:html --><!--more-->", "rendered": "r"},
        "categories": categories, "tags": tags, "meta": {"seo": "a\u{0}b"}
    })
}

#[test]
fn reads_page_and_referenced_terms_without_changing_items() {
    let items = json!([post(42, &[5, 7], &[9]), post(43, &[7], &[])]);
    let expected = items.clone();
    let (root, server) = serve(3, move |request, stream| match request.target() {
        "/wp-json/wp/v2/posts?context=edit&status=any&per_page=50&page=1" => {
            reply(stream, "200 OK", "X-WP-TotalPages: 3\r\n", &items.to_string())
        }
        "/wp-json/wp/v2/categories?context=view&include=5,7&per_page=2&page=1" => reply(
            stream,
            "200 OK",
            "",
            &json!([{"id":5,"name":"軟體 &amp; 硬體","parent":0},{"id":7,"name":"AI","parent":5},{"id":7,"name":"dup"}]).to_string(),
        ),
        "/wp-json/wp/v2/tags?context=view&include=9&per_page=1&page=1" => {
            reply(stream, "200 OK", "", &json!([{"id":9,"name":"標籤"}]).to_string())
        }
        other => panic!("unexpected {other}"),
    });
    let page = reader(&root).fetch_posts_page(1).unwrap();
    assert!(page.editable);
    assert_eq!(Value::Array(page.items.clone()), expected, "items must round-trip unchanged");
    assert_eq!(page.categories.len(), 2, "duplicate term ids are removed");
    assert_eq!(page.tags[0]["name"], "標籤");
    assert_eq!(page.total_pages, Some(3));
    assert!(page.has_more);
    assert_eq!(server.join().unwrap().len(), 3);
}

#[test]
fn falls_back_to_view_context_only_on_401() {
    let (root, server) = serve(2, |request, stream| {
        if request.target().contains("context=edit") {
            reply(stream, "401 Unauthorized", "", r#"{"code":"rest_forbidden_context"}"#)
        } else {
            assert_eq!(request.target(), "/wp-json/wp/v2/posts?context=view&per_page=50&page=4");
            reply(stream, "200 OK", "", "[]")
        }
    });
    let page = reader(&root).fetch_posts_page(4).unwrap();
    assert!(!page.editable);
    assert!(page.items.is_empty() && !page.has_more);
    server.join().unwrap();

    let (root, server) = serve(1, |_, stream| reply(stream, "403 Forbidden", "", r#"{"code":"rest_forbidden"}"#));
    assert_eq!(reader(&root).fetch_posts_page(1).unwrap_err(), Error::Forbidden);
    assert_eq!(server.join().unwrap().len(), 1, "403 is not retried");
}

#[test]
fn page_past_the_end_is_empty() {
    let (root, server) = serve(1, |_, stream| {
        reply(stream, "400 Bad Request", "", r#"{"code":"rest_post_invalid_page_number","message":"x"}"#)
    });
    let page = reader(&root).fetch_posts_page(9).unwrap();
    assert!(page.items.is_empty());
    assert!(!page.has_more);
    server.join().unwrap();

    let (root, server) =
        serve(1, |_, stream| reply(stream, "400 Bad Request", "", r#"{"code":"rest_post_invalid_page_number"}"#));
    assert_eq!(reader(&root).fetch_posts_page(1).unwrap_err(), Error::Http, "page 1 is never past the end");
    server.join().unwrap();
}

#[test]
fn redirects_are_refused_and_never_followed() {
    let elsewhere = TcpListener::bind("127.0.0.1:0").unwrap();
    elsewhere.set_nonblocking(true).unwrap();
    let target = format!("http://{}/wp-json/wp/v2/posts", elsewhere.local_addr().unwrap());
    let (root, server) = serve(1, move |_, stream| {
        reply(stream, "302 Found", &format!("Location: {target}\r\n"), "")
    });
    assert_eq!(reader(&root).fetch_posts_page(1).unwrap_err(), Error::Redirect);
    server.join().unwrap();
    thread::sleep(Duration::from_millis(100));
    assert_eq!(elsewhere.accept().unwrap_err().kind(), ErrorKind::WouldBlock, "credentials went elsewhere");
}

#[test]
fn failures_map_to_stable_codes() {
    let cases: Vec<(&str, &str, &str, Error)> = vec![
        ("404 Not Found", "", r#"{"code":"rest_no_route"}"#, Error::NotFound),
        ("429 Too Many Requests", "", "{}", Error::RateLimited),
        ("500 Internal Server Error", "", "<html>", Error::Http),
        ("200 OK", "", "not json", Error::Response),
        ("200 OK", "", r#"{"id":1}"#, Error::Response),
        ("200 OK", "", "[1]", Error::Response),
        ("200 OK", "", r#"[{"id":1,"categories":"x"}]"#, Error::Response),
        ("200 OK", "", "[] trailing", Error::Response),
    ];
    for (status, headers, body, expected) in cases {
        let (root, server) = serve(1, move |_, stream| reply(stream, status, headers, body));
        assert_eq!(reader(&root).fetch_posts_page(1).unwrap_err(), expected, "{status} {body}");
        server.join().unwrap();
    }

    let (root, server) = serve(1, |_, stream| {
        let _ = write!(stream, "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: {}\r\n\r\n", 64 * 1024 * 1024);
    });
    assert_eq!(reader(&root).fetch_posts_page(1).unwrap_err(), Error::TooLarge);
    server.join().unwrap();

    let (root, server) = serve(1, |_, stream| {
        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 100\r\n\r\n[");
    });
    assert_eq!(reader(&root).fetch_posts_page(1).unwrap_err(), Error::Network, "truncated body");
    server.join().unwrap();

    let closed = TcpListener::bind("127.0.0.1:0").unwrap();
    let root = format!("http://{}/wp-json/", closed.local_addr().unwrap());
    drop(closed);
    assert_eq!(reader(&root).fetch_posts_page(1).unwrap_err(), Error::Network);
}

#[test]
fn invalid_requests_never_connect() {
    for raw in ["https://user:pw@example.org/wp-json/", "http://example.org/wp-json/", "ftp://example.org/"] {
        assert_eq!(Reader::new(account(raw), Cancel::new()).unwrap_err(), Error::Address);
    }
    let bad = |username: &str, password: &str| {
        Reader::new(
            Account { root: "https://example.org/wp-json/".into(), username: username.into(), password: Secret::new(password) },
            Cancel::new(),
        )
        .unwrap_err()
    };
    assert_eq!(bad("", "x"), Error::Request);
    assert_eq!(bad("a:b", "x"), Error::Request);
    assert_eq!(bad("writer", "   "), Error::Request);
    assert_eq!(bad("writer\r\nX: y", "x"), Error::Request);
    let r = reader("https://example.org/wp-json/");
    assert_eq!(r.fetch_posts_page(0).unwrap_err(), Error::Request);
    assert_eq!(r.fetch_posts_page(MAX_PAGE + 1).unwrap_err(), Error::Request);
}

#[test]
fn cancel_before_the_request_makes_no_connection() {
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let cancel = Cancel::new();
    cancel.cancel();
    let r = Reader::new(account(&format!("http://{}/wp-json/", listener.local_addr().unwrap())), cancel).unwrap();
    assert_eq!(r.fetch_posts_page(1).unwrap_err(), Error::Cancelled);
    assert_eq!(r.sync_posts(1, 5, |_| true).unwrap_err(), Error::Cancelled);
    assert_eq!(listener.accept().unwrap_err().kind(), ErrorKind::WouldBlock);
}

#[test]
fn cancel_while_reading_stops_promptly() {
    let (root, server) = serve(1, |_, stream| {
        let _ = stream.write_all(b"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 4000000\r\n\r\n[");
        for _ in 0..200 {
            if stream.write_all(&[b' '; 16 * 1024]).is_err() {
                break;
            }
            thread::sleep(Duration::from_millis(20));
        }
    });
    let cancel = Cancel::new();
    let r = Reader::new(account(&root), cancel.clone()).unwrap();
    let canceller = thread::spawn(move || {
        thread::sleep(Duration::from_millis(150));
        cancel.cancel();
    });
    let started = Instant::now();
    assert_eq!(r.fetch_posts_page(1).unwrap_err(), Error::Cancelled);
    assert!(started.elapsed() < Duration::from_secs(3));
    canceller.join().unwrap();
    drop(r);
    server.join().unwrap();
}

#[test]
fn sync_delivers_each_page_and_stops_at_the_last() {
    let (root, server) = serve(2, |request, stream| {
        let (page, total) = if request.target().ends_with("page=1") { (1, 2) } else { (2, 2) };
        let items = json!([post(100 + page, &[], &[])]);
        reply(stream, "200 OK", &format!("X-WP-TotalPages: {total}\r\n"), &items.to_string())
    });
    let mut seen = Vec::new();
    let summary = reader(&root)
        .sync_posts(1, 10, |page| {
            seen.push(page.page);
            true
        })
        .unwrap();
    assert_eq!(seen, [1, 2]);
    assert_eq!(summary, SyncSummary { pages: 2, items: 2, next_page: None });
    server.join().unwrap();

    let (root, server) = serve(1, |_, stream| reply(stream, "200 OK", "X-WP-TotalPages: 5\r\n", "[]"));
    let summary = reader(&root).sync_posts(3, 10, |_| false).unwrap();
    assert_eq!(summary.next_page, Some(4), "the callback can stop the sync");
    server.join().unwrap();
}

#[test]
fn terms_are_read_in_chunks_of_one_hundred() {
    let ids: Vec<u64> = (1..=150).collect();
    let item = post(1, &ids, &[]);
    let (root, server) = serve(3, move |request, stream| {
        let target = request.target().to_owned();
        if target.contains("/posts?") {
            reply(stream, "200 OK", "", &json!([item.clone()]).to_string());
        } else if target.ends_with("&per_page=100&page=1") {
            assert!(target.contains("include=1,2,3,"));
            let terms: Vec<Value> = (1..=100).map(|id| json!({"id": id, "name": id.to_string()})).collect();
            reply(stream, "200 OK", "", &Value::Array(terms).to_string());
        } else {
            assert!(target.contains("include=101,") && target.ends_with("&per_page=50&page=1"), "{target}");
            let terms: Vec<Value> = (101..=150).map(|id| json!({"id": id, "name": id.to_string()})).collect();
            reply(stream, "200 OK", "", &Value::Array(terms).to_string());
        }
    });
    let page = reader(&root).fetch_posts_page(1).unwrap();
    assert_eq!(page.categories.len(), 150);
    assert!(page.tags.is_empty());
    server.join().unwrap();
}

#[test]
fn secrets_never_appear_in_debug_or_errors() {
    let a = Account { root: "https://example.org/wp-json/".into(), username: "writer".into(), password: Secret::new("s3cret-pass") };
    assert!(!format!("{a:?}").contains("s3cret"));
    let r = Reader::new(a, Cancel::new()).unwrap();
    assert!(!format!("{r:?}").contains("s3cret"));
    for code in 1..=14 {
        let e = Error::from_code(code).unwrap();
        assert_eq!(e.code(), code);
        assert!(!e.to_string().is_empty());
    }
    assert_eq!(Error::from_code(0), None);
    assert_eq!(Error::from_code(15), None);
}

mod abi {
    use super::*;
    use crate::ffi::*;
    use olw_bridge::Buffer;

    fn call(f: unsafe extern "C" fn(*const u8, usize, *mut Buffer) -> i32, input: &[u8]) -> (i32, Vec<u8>) {
        let mut out = Buffer { data: std::ptr::null_mut(), len: 0 };
        let status = unsafe { f(input.as_ptr(), input.len(), &mut out) };
        let bytes = if out.data.is_null() { Vec::new() } else { unsafe { std::slice::from_raw_parts(out.data, out.len) }.to_vec() };
        unsafe { olw_wordpress_release(&mut out) };
        assert!(out.data.is_null() && out.len == 0);
        (status, bytes)
    }

    #[test]
    fn abi_describes_a_read_only_reader() {
        let (status, bytes) = call(olw_wordpress_abi, b"");
        assert_eq!(status, 0);
        let v: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(v["abi"], ABI_VERSION);
        assert_eq!(v["read_only"], true);
        assert_eq!(v["per_page"], POSTS_PER_PAGE);
    }

    #[test]
    fn fetch_round_trip_and_error_codes() {
        let (root, server) = serve(1, |_, stream| reply(stream, "200 OK", "X-WP-TotalPages: 1\r\n", &json!([post(7, &[], &[])]).to_string()));
        let input = json!({"root": root, "username": "writer", "password": "abcd efgh", "page": 1, "ticket": 77}).to_string();
        let (status, bytes) = call(olw_wordpress_fetch_page, input.as_bytes());
        assert_eq!(status, 0);
        let page: PostPage = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(page.items[0]["id"], 7);
        assert!(!page.has_more);
        server.join().unwrap();

        assert_eq!(call(olw_wordpress_fetch_page, b"{").0, Error::Request.code());
        let unknown = json!({"root": "https://example.org/", "username": "u", "password": "p", "page": 1, "method": "POST"});
        assert_eq!(call(olw_wordpress_fetch_page, unknown.to_string().as_bytes()).0, Error::Request.code());
        let insecure = json!({"root": "http://example.org/", "username": "u", "password": "p", "page": 1});
        assert_eq!(call(olw_wordpress_fetch_page, insecure.to_string().as_bytes()).0, Error::Address.code());
        let mut out = Buffer { data: std::ptr::null_mut(), len: 0 };
        assert_eq!(unsafe { olw_wordpress_fetch_page(std::ptr::null(), 4, &mut out) }, -1);
        assert_eq!(unsafe { olw_wordpress_fetch_page(b"{}".as_ptr(), 2, std::ptr::null_mut()) }, -1);
    }

    #[test]
    fn cancel_ticket_before_fetch_is_honoured_and_cleaned_up() {
        let ticket = 0x5157_0001;
        assert_eq!(call(olw_wordpress_cancel, json!({"ticket": ticket}).to_string().as_bytes()).0, 0);
        let input = json!({"root": "https://example.invalid/wp-json/", "username": "u", "password": "p", "page": 1, "ticket": ticket});
        assert_eq!(call(olw_wordpress_fetch_page, input.to_string().as_bytes()).0, Error::Cancelled.code());
        assert_eq!(call(olw_wordpress_cancel, b"{\"ticket\":\"x\"}").0, Error::Request.code());
        for t in 0..(2 * 256u64) {
            cancel_ticket(0x7000_0000 + t);
        }
        assert!(crate::ffi::parked_tickets() <= 257, "parked cancels are bounded");
    }
}
