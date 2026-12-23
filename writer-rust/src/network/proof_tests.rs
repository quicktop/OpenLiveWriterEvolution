//! Lost WordPress responses, replayed against a loopback mock only.
use std::io::Write;
use super::tests::{job, linked_job, post, request, respond};
use super::*;
use std::net::TcpListener;
use std::sync::{Arc, Mutex};
use std::thread;

struct Lost {
    /// Remote item before the write; `None` publishes a new article.
    before: Option<Value>,
    options: Value,
    seo: Value,
    title: &'static str,
    live: bool,
    /// Keep the image and hold its upload this long.
    upload: Option<Duration>,
    /// HTTP `Date` of the preflight answer.
    clock: Option<&'static str>,
}
impl Default for Lost {
    fn default() -> Self {
        Lost { before: None, options: json!({}), seo: Value::Null, title: "Hello World", live: true, upload: None, clock: None }
    }
}
fn respond_at(mut s: TcpStream, value: Value, clock: Option<&str>) {
    let Some(clock) = clock else { return respond(s, value) };
    let text = value.to_string();
    write!(s, "HTTP/1.1 200 OK\r\nConnection: close\r\nDate: {clock}\r\nContent-Length: {}\r\n\r\n{text}", text.len()).unwrap();
}
fn existing(status: &str, date: &str) -> Value {
    let mut v = post();
    v["status"] = json!(status);
    v["date_gmt"] = json!(date);
    v["slug"] = json!("old");
    v
}
/// Publish, lose the response, then verify each candidate item in turn.
/// Every mismatch must leave the record pending; nothing is ever sent twice.
fn lost(case: Lost, stored: &[&dyn Fn(&mut Value)]) -> Vec<bool> {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let address = srv.local_addr().unwrap();
    let mut j = if let Some(before) = &case.before {
        let (j, _) = linked_job(root, &srv, "draft", "2020-01-01T00:00:00");
        let s = State { post: 42, version: version(before).unwrap(), ..Default::default() };
        write_state(&root.join(format!("{}.remote", j.id)), &s).unwrap();
        j
    } else {
        job(root, &srv)
    };
    let id = j.id.clone();
    if case.upload.is_none() {
        j.parts = vec!["<p>body</p>".into()];
    }
    let mut draft = store::load(root, &id).unwrap();
    draft.title = case.title.into();
    draft.html = j.parts.concat();
    j.revision = store::save(root, draft).unwrap().revision;
    j.live = case.live;
    j.options = serde_json::from_value(case.options.clone()).unwrap();
    j.seo = case.seo.clone();
    let c = resolve(root, None, j.settings.clone()).unwrap();
    let item = Arc::new(Mutex::new(case.before.clone().unwrap_or(Value::Null)));
    let sent = Arc::new(Mutex::new(vec![]));
    let (shared, posts) = (item.clone(), sent.clone());
    let server = thread::spawn(move || loop {
        let (s, line, body) = request(&srv);
        if line.starts_with("STOP ") {
            break;
        } else if line.starts_with("GET /wp-json/wp/v2/users/me") {
            respond_at(s, json!({"id":1}), case.clock);
        } else if line.starts_with("POST /wp-json/wp/v2/media ") {
            thread::sleep(case.upload.unwrap());
            respond(s, json!({"id":9,"source_url":"https://example.invalid/a.png"}));
        } else if line.starts_with("OPTIONS ") {
            let text = json!({"type":"string"});
            respond(s, json!({"schema":{"properties":{"meta":{"properties":{
                "_yoast_wpseo_title":text,"_yoast_wpseo_metadesc":text}}}}}));
        } else if line.starts_with("GET /wp-json/wp/v2/posts/42?") {
            respond(s, shared.lock().unwrap().clone());
        } else {
            assert!(line.starts_with("POST /wp-json/wp/v2/posts"), "{line}");
            posts.lock().unwrap().push(serde_json::from_slice::<Value>(&body).unwrap());
            drop(s); // Stored or not, the client never hears back.
        }
    });
    assert_eq!(publish(root, j).unwrap_err(), "pending");
    let body = sent.lock().unwrap()[0].clone();
    let path = root.join(format!("{id}.remote"));
    let pending = std::fs::read(&path).unwrap();
    let mut results = vec![];
    for change in stored {
        std::fs::write(&path, &pending).unwrap();
        let mut v = case.before.clone().unwrap_or_else(post);
        for (key, value) in body.as_object().unwrap() {
            if matches!(key.as_str(), "title" | "content" | "excerpt") {
                v[key] = json!({"raw": value});
            } else {
                v[key] = value.clone();
            }
        }
        v["modified_gmt"] = json!("2026-02-01T00:00:00");
        change(&mut v);
        *item.lock().unwrap() = v;
        let linked = sync::reconcile_pending_with(root, &c, 42, &id).unwrap()["linked"] == true;
        if !linked {
            assert_eq!(std::fs::read(&path).unwrap(), pending, "a mismatch must not touch the record");
        }
        assert_eq!(state(root, &id).unwrap().pending, !linked);
        assert!(!String::from_utf8_lossy(&pending).contains("open sesame"), "no plain password on disk");
        assert_eq!(std::fs::read_to_string(&path).unwrap().contains("\"proof\""), !linked);
        results.push(linked);
    }
    write!(TcpStream::connect(address).unwrap(), "STOP / HTTP/1.1\r\n\r\n").unwrap();
    server.join().unwrap();
    assert_eq!(sent.lock().unwrap().len(), 1, "never resent");
    results
}

#[test]
fn term_order_is_ignored_but_membership_is_not() {
    let case = Lost { options: json!({"categories":[7,3],"tags":[9,2,5]}), ..Default::default() };
    assert_eq!(lost(case, &[
        &|v| { v["categories"] = json!([3,7]); v["tags"] = json!([2,5,9]); },
        &|v| v["tags"] = json!([2,5]),
        &|v| v["tags"] = json!([2,5,9,11]),
        &|v| v["categories"] = json!([3,8]),
        &|v| { v["categories"] = json!([2,5,9]); v["tags"] = json!([3,7]); },
        &|v| v["tags"] = json!(["2",5,9]),
        &|v| { v.as_object_mut().unwrap().remove("tags"); },
    ]), [true, false, false, false, false, false, false]);
}

#[test]
fn reordered_terms_never_relax_other_fields() {
    let case = Lost { options: json!({"tags":[9,2],"visibility":"password","password":"open sesame","author":4,"featured":6}), ..Default::default() };
    let reorder = |v: &mut Value| v["tags"] = json!([2,9]);
    assert_eq!(lost(case, &[
        &reorder,
        &|v| { reorder(v); v["password"] = json!(""); },
        &|v| { reorder(v); v["status"] = json!("private"); },
        &|v| { reorder(v); v["status"] = json!("draft"); },
        &|v| { reorder(v); v["title"]["raw"] = json!("Hello world"); },
        &|v| { reorder(v); v["content"]["raw"] = json!("<p>body</p> "); },
        &|v| { reorder(v); v["author"] = json!(5); },
        &|v| { reorder(v); v["featured_media"] = json!(0); },
    ]), [true, false, false, false, false, false, false, false]);
    // A private article found public is never a success.
    let case = Lost { options: json!({"tags":[9,2],"visibility":"private"}), ..Default::default() };
    assert_eq!(lost(case, &[&reorder, &|v| { reorder(v); v["status"] = json!("publish"); }]), [true, false]);
}

#[test]
fn slug_changes_made_by_wordpress_are_recognised() {
    let clock = Some("Sun, 01 Feb 2026 00:00:00 GMT");
    let case = Lost { clock, options: json!({"slug":"My First Post"}), ..Default::default() };
    assert_eq!(lost(case, &[
        &|v| v["slug"] = json!("my-first-post"),
        &|v| v["slug"] = json!("my-first-post-2"),
        &|v| v["slug"] = json!("my-first-post-1"),
        &|v| v["slug"] = json!("my-first-post-2024"),
        &|v| v["slug"] = json!("my-first-post-02"),
        &|v| v["slug"] = json!("my-first"),
        &|v| v["slug"] = json!("another"),
        &|v| v["slug"] = json!(""),
        &|v| v["slug"] = Value::Null,
        &|v| { v["slug"] = json!("my-first-post-2"); v["content"]["raw"] = json!("other"); },
    ]), [true, true, false, false, false, false, false, false, false, false]);
    // WordPress stores and returns non-Latin slugs percent-encoded.
    let case = Lost { clock, options: json!({"slug":"測試 文章"}), ..Default::default() };
    assert_eq!(lost(case, &[
        &|v| v["slug"] = json!("%e6%b8%ac%e8%a9%a6-%e6%96%87%e7%ab%a0"),
        &|v| v["slug"] = json!("%e6%b8%ac%e8%a9%a6-%e6%96%87%e7%ab%a0-3"),
        &|v| v["slug"] = json!("%e6%b8%ac%e8%a9%a6"),
    ]), [true, true, false]);
    // A cleared slug is generated from the title once the article is public.
    let case = Lost { clock, options: json!({"slug":""}), ..Default::default() };
    assert_eq!(lost(case, &[
        &|v| v["slug"] = json!("hello-world"),
        &|v| v["slug"] = json!("hello-world-2"),
        &|v| v["slug"] = json!("custom"),
    ]), [true, true, false]);
    // Drafts are not made unique, so a suffix there is someone else's.
    let case = Lost { options: json!({"slug":"My Post"}), live: false, ..Default::default() };
    assert_eq!(lost(case, &[
        &|v| v["slug"] = json!("my-post"),
        &|v| v["slug"] = json!("my-post-2"),
    ]), [true, false]);
}

#[test]
fn ambiguous_numbered_or_rewritten_permalink_stays_pending() {
    let case = Lost { options: json!({"slug":"My Post"}), ..Default::default() };
    assert_eq!(lost(case, &[
        &|v| v["slug"] = json!("my-post-2"),
        &|v| v["slug"] = json!("my--post"),
        &|v| v["slug"] = json!("my-post"),
    ]), [false, false, true]);
}

#[test]
fn a_slug_that_already_differed_proves_nothing() {
    let mut before = existing("publish", "2025-01-01T00:00:00");
    before["title"]["raw"] = json!("Hello World");
    before["content"]["raw"] = json!("<p>body</p>");
    before["slug"] = json!("hello-2");
    let case = Lost { before: Some(before.clone()), options: json!({"slug":"hello"}), ..Default::default() };
    // Same article, touched by someone else: our slug change may never have arrived.
    assert_eq!(lost(case, &[&|v| v["slug"] = json!("hello-2"), &|_| {}]), [false, true]);
    // New content did arrive, so WordPress is known to have kept its suffix.
    before["content"]["raw"] = json!("older");
    let case = Lost { before: Some(before), options: json!({"slug":"hello"}), ..Default::default() };
    assert_eq!(lost(case, &[&|v| v["slug"] = json!("hello-2")]), [true]);
}

#[test]
fn a_cleared_date_matches_only_the_moment_of_the_write() {
    let case = Lost { before: Some(existing("future", "2999-01-01T00:00:00")), options: json!({"date":""}), ..Default::default() };
    assert_eq!(lost(case, &[
        &|v| v["date_gmt"] = json!("2026-02-01T00:00:00"),
        &|v| v["date_gmt"] = json!("2026-01-31T23:59:59"),
        &|v| v["date_gmt"] = json!("2026-01-31T12:00:00"),
        &|v| v["date_gmt"] = json!("2999-01-01T00:00:00"),
        &|v| { v["status"] = json!("future"); v["date_gmt"] = json!("2999-01-01T00:00:00"); },
        &|v| { v.as_object_mut().unwrap().remove("date_gmt"); },
    ]), [true, true, false, false, false, false]);
    // The old date is still there: the reset did not happen.
    let case = Lost { before: Some(existing("draft", "2026-01-31T23:59:58")), options: json!({"date":""}), live: false, ..Default::default() };
    assert_eq!(lost(case, &[
        &|v| v["date_gmt"] = json!("2026-01-31T23:59:58"),
        &|v| v["date_gmt"] = json!("2026-02-01T00:00:00"),
    ]), [false, true]);
}

#[test]
fn a_schedule_published_within_the_wordpress_window_is_recognised() {
    let secs = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs();
    // WordPress can publish in the final minute. Do not race a three-second
    // deadline while the temporary library is being created.
    let due = advanced::gmt(secs + 30);
    let case = Lost { options: json!({"date":due}), upload: Some(Duration::ZERO), ..Default::default() };
    assert_eq!(lost(case, &[
        &|v| { assert_eq!(v["status"], "future"); v["status"] = json!("publish"); },
        &|_| {},
        &|v| { v["status"] = json!("publish"); v["date_gmt"] = json!("2026-02-01T00:00:00"); },
        &|v| v["status"] = json!("private"),
        &|v| v["status"] = json!("draft"),
    ]), [true, true, false, false, false]);
    // Public long before its time is not what was confirmed.
    let case = Lost { options: json!({"date":"2999-01-01T00:00:00"}), ..Default::default() };
    assert_eq!(lost(case, &[&|v| v["status"] = json!("publish"), &|_| {}]), [false, true]);
    // The untouched schedule of an existing article (no date is sent) passes too.
    let due = advanced::gmt(std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_secs() + 30);
    let case = Lost { before: Some(existing("future", &due)), ..Default::default() };
    assert_eq!(lost(case, &[
        &|v| v["status"] = json!("publish"),
        // WordPress published on time, but nobody edited: our write is unproven.
        &|v| { v["status"] = json!("publish"); v["modified_gmt"] = json!("2026-01-01T00:00:00"); },
        &|v| { v["status"] = json!("publish"); v["date_gmt"] = json!("2026-02-01T00:00:00"); },
    ]), [true, false, false]);
}

#[test]
fn other_registered_meta_does_not_hide_a_match() {
    let case = Lost { seo: json!({"plugin":"yoast","title":"SEO"}), ..Default::default() };
    assert_eq!(lost(case, &[
        &|v| v["meta"] = json!({"_yoast_wpseo_title":"SEO","_yoast_wpseo_metadesc":"","footnotes":""}),
        &|v| v["meta"] = json!({"_yoast_wpseo_title":"other","footnotes":""}),
        &|v| v["meta"] = json!({"footnotes":""}),
        &|v| v["meta"] = json!([]),
    ]), [true, false, false, false]);
}

#[test]
fn an_older_identical_article_is_not_the_lost_one() {
    let clock = Some("Sun, 01 Feb 2026 00:00:30 GMT");
    let case = Lost { clock, ..Default::default() };
    assert_eq!(lost(case, &[
        &|v| v["modified_gmt"] = json!("2026-01-31T20:00:00"),
        &|v| v["modified_gmt"] = json!("2026-02-01T00:00:31"),
        &|_| {},
    ]), [false, true, true]);
    // A new article with a chosen date reports that date as its modification time.
    let case = Lost { clock, options: json!({"date":"2020-05-05T00:00:00"}), ..Default::default() };
    assert_eq!(lost(case, &[&|v| v["modified_gmt"] = json!("2020-05-05T00:00:00")]), [true]);
}
