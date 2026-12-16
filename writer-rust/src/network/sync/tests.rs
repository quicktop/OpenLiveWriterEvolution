//! Local mock-server tests for `network::sync` (no real sites, no credentials).
use super::*;
use crate::network::image;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::thread::{self, JoinHandle};
use std::time::Duration;

const ACCOUNT: &str = "6f1c2a3b-4d5e-4f60-8a7b-9c0d1e2f3a4b";
const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";

/// One scripted reply: required request-line prefix, status, total pages, body.
type Reply = (&'static str, u16, Option<u32>, Value);

fn read_request(s: &mut TcpStream) -> String {
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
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
    first
}

/// Serves exactly `script.len()` requests, asserting every one is a `GET`
/// with the scripted prefix; returns the request lines seen.
fn serve(srv: TcpListener, script: Vec<Reply>) -> JoinHandle<Vec<String>> {
    thread::spawn(move || {
        let mut seen = Vec::new();
        for (prefix, status, pages, body) in script {
            let (mut s, _) = srv.accept().unwrap();
            let line = read_request(&mut s);
            assert!(line.starts_with("GET "), "only GET allowed: {line}");
            assert!(line.starts_with(prefix), "expected {prefix}, got {line}");
            let text = body.to_string();
            let extra = pages.map_or(String::new(), |p| format!("X-WP-TotalPages: {p}\r\n"));
            write!(
                s,
                "HTTP/1.1 {status} X\r\nConnection: close\r\nContent-Type: application/json\r\n{extra}Content-Length: {}\r\n\r\n{text}",
                text.len()
            )
            .unwrap();
            seen.push(line);
        }
        seen
    })
}

fn settings(srv: &TcpListener) -> Settings {
    serde_json::from_value(json!({
        "site": format!("http://{}/", srv.local_addr().unwrap()),
        "user": "writer",
        "password": "test",
        "route": "wp",
        "host": "127.0.0.1",
        "port": 21,
        "login": "local",
        "folder": "images",
        "public": "https://cdn.example/images/"
    }))
    .unwrap()
}

fn item(id: u64, modified: &str) -> Value {
    json!({
        "id": id,
        "status": if id % 2 == 0 { "publish" } else { "draft" },
        "modified_gmt": modified,
        "title": {"raw": format!("標題 {id}"), "rendered": "x"},
        "content": {"raw": format!("<!-- wp:paragraph --><p>{id}</p>"), "rendered": "x"},
        "categories": [7],
        "tags": [9, 10]
    })
}

fn listener() -> TcpListener {
    TcpListener::bind("127.0.0.1:0").unwrap()
}

#[test]
fn full_sync_pages_and_names_terms_then_incremental_stops_early() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = listener();
    let c = settings(&srv);
    // Page 1 holds 100 posts (ids 200..=101), page 2 one older post.
    let page1: Vec<Value> = (101..=200)
        .rev()
        .map(|i| {
            item(
                i,
                &format!("2026-01-01T00:{:02}:{:02}", (i - 100) / 60, (i - 100) % 60),
            )
        })
        .collect();
    let page2 = vec![item(5, "2025-12-31T23:59:59")];
    let t = serve(
        srv.try_clone().unwrap(),
        vec![
            ("GET /wp-json/wp/v2/posts?context=edit&status=any&orderby=modified&order=desc&per_page=100&page=1 ", 200, Some(2), json!(page1)),
            ("GET /wp-json/wp/v2/posts?context=edit&status=any&orderby=modified&order=desc&per_page=100&page=2 ", 200, Some(2), json!(page2)),
            ("GET /wp-json/wp/v2/categories?include=7&", 200, None, json!([{"id":7,"name":"新聞 &amp; 評論"}])),
            ("GET /wp-json/wp/v2/tags?include=9,10&", 200, None, json!([{"id":9,"name":"rust"},{"id":10,"name":"&lt;html&gt;"}])),
        ],
    );
    let posts = sync_with(root, ACCOUNT, &c, false).unwrap();
    t.join().unwrap();
    assert_eq!(posts.len(), 101);
    assert_eq!(posts[0].id, 200);
    assert_eq!(posts[0].updated, "2026-01-01T00:01:40Z");
    assert_eq!(posts[0].categories, vec!["新聞 & 評論"]);
    assert_eq!(posts[0].tags, vec!["rust", "<html>"]);
    assert_eq!(posts[100].id, 5);
    assert_eq!(posts[0].html, "<!-- wp:paragraph --><p>200</p>");
    assert!(root.join("sync").join(format!("{ACCOUNT}.json")).is_file());

    // Incremental: one edited post, then an unchanged older one ends paging.
    let mut edited = item(150, "2026-02-01T00:00:00");
    edited["title"]["raw"] = json!("改過");
    let t = serve(
        srv.try_clone().unwrap(),
        vec![(
            "GET /wp-json/wp/v2/posts?context=edit&status=any&orderby=modified&order=desc&per_page=100&page=1 ",
            200,
            Some(2),
            json!([edited, item(200, "2026-01-01T00:01:40"), item(199, "2026-01-01T00:01:39")]),
        )],
    );
    let posts = sync_with(root, ACCOUNT, &c, false).unwrap();
    assert_eq!(t.join().unwrap().len(), 1);
    assert_eq!(posts.len(), 101);
    assert_eq!(posts[0].id, 150);
    assert_eq!(posts[0].title, "改過");
    assert_eq!(posts.iter().filter(|p| p.id == 150).count(), 1);
}

#[test]
fn full_sync_drops_deleted_posts_and_site_change_resets_cache() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = listener();
    let c = settings(&srv);
    let first = vec![
        item(1, "2026-01-02T00:00:00"),
        item(2, "2026-01-01T00:00:00"),
    ];
    let t = serve(
        srv.try_clone().unwrap(),
        vec![
            ("GET /wp-json/wp/v2/posts?", 200, Some(1), json!(first)),
            (
                "GET /wp-json/wp/v2/categories?",
                200,
                None,
                json!([{"id":7,"name":"c"}]),
            ),
            (
                "GET /wp-json/wp/v2/tags?",
                200,
                None,
                json!([{"id":9,"name":"a"},{"id":10,"name":"b"}]),
            ),
        ],
    );
    assert_eq!(sync_with(root, ACCOUNT, &c, false).unwrap().len(), 2);
    t.join().unwrap();
    // Post 2 was deleted on the server: only a full sync can notice.
    let t = serve(
        srv.try_clone().unwrap(),
        vec![
            (
                "GET /wp-json/wp/v2/posts?",
                200,
                Some(1),
                json!([item(1, "2026-01-02T00:00:00")]),
            ),
            // A full sync also refreshes renamed terms.
            (
                "GET /wp-json/wp/v2/categories?include=7&",
                200,
                None,
                json!([{"id":7,"name":"renamed"}]),
            ),
            (
                "GET /wp-json/wp/v2/tags?include=9,10&",
                200,
                None,
                json!([{"id":9,"name":"a"}]),
            ),
        ],
    );
    let posts = sync_with(root, ACCOUNT, &c, true).unwrap();
    assert_eq!(posts[0].categories, vec!["renamed"]);
    assert_eq!(posts[0].tags, vec!["a"], "unknown term ids are skipped");
    t.join().unwrap();
    assert_eq!(posts.iter().map(|p| p.id).collect::<Vec<_>>(), vec![1]);

    // Same account id now points at another site: the old cache is ignored.
    let other = listener();
    let c2 = settings(&other);
    let t = serve(
        other.try_clone().unwrap(),
        vec![("GET /wp-json/wp/v2/posts?", 200, Some(1), json!([]))],
    );
    assert!(sync_with(root, ACCOUNT, &c2, false).unwrap().is_empty());
    t.join().unwrap();
}

#[test]
fn failures_keep_the_cache_and_reject_bad_input() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = listener();
    let c = settings(&srv);
    let t = serve(
        srv.try_clone().unwrap(),
        vec![("GET /wp-json/wp/v2/posts?", 401, None, json!({"code":"x"}))],
    );
    assert_eq!(sync_with(root, ACCOUNT, &c, false).unwrap_err(), "auth");
    t.join().unwrap();
    assert!(!root.join("sync").join(format!("{ACCOUNT}.json")).exists());
    // A post without raw (edit-context) fields is refused, not half cached.
    let t = serve(
        srv.try_clone().unwrap(),
        vec![(
            "GET /wp-json/wp/v2/posts?",
            200,
            Some(1),
            json!([{"id":1,"title":{"rendered":"x"}}]),
        )],
    );
    assert_eq!(sync_with(root, ACCOUNT, &c, false).unwrap_err(), "response");
    t.join().unwrap();
    assert_eq!(sync_with(root, "../x", &c, false).unwrap_err(), "account");
    assert_eq!(connect(root, "nope").err(), Some("account"));
    assert_eq!(import_with(root, &c, 0).unwrap_err(), "post");
}

#[test]
fn import_always_creates_a_new_linked_draft_and_keeps_existing_ones() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = listener();
    let c = settings(&srv);
    let mine = store::save(
        root,
        store::Draft {
            id: String::new(),
            title: "本機".into(),
            html: "<p>local</p>".into(),
            revision: 0,
            updated: 0,
        },
    )
    .unwrap();
    let remote = item(42, "2026-03-01T00:00:00");
    let t = serve(
        srv.try_clone().unwrap(),
        vec![
            (
                "GET /wp-json/wp/v2/posts/42?context=edit ",
                200,
                None,
                remote.clone(),
            ),
            (
                "GET /wp-json/wp/v2/posts/42?context=edit ",
                200,
                None,
                remote.clone(),
            ),
        ],
    );
    let a = import_with(root, &c, 42).unwrap();
    let b = import_with(root, &c, 42).unwrap();
    t.join().unwrap();
    assert_ne!(a.id, b.id);
    assert_ne!(a.id, mine.id);
    assert_eq!(a.revision, 1);
    assert_eq!(a.title, "標題 42");
    assert_eq!(a.html, "<!-- wp:paragraph --><p>42</p>");
    let s = state(root, &a.id).unwrap();
    assert_eq!((s.post, s.pending), (42, false));
    assert_eq!(s.version, version(&remote).unwrap());
    assert_eq!(s.site, c.site);
    let again = store::read(&root.join(format!("{}.json", mine.id))).unwrap();
    assert_eq!((again.title.as_str(), again.revision), ("本機", 1));
    assert_eq!(store::list(root).unwrap().drafts.len(), 3);
    // Wrong id in the answer is rejected and nothing is created.
    let t = serve(
        srv.try_clone().unwrap(),
        vec![("GET /wp-json/wp/v2/posts/43?", 200, None, item(44, "x"))],
    );
    assert_eq!(import_with(root, &c, 43).unwrap_err(), "response");
    t.join().unwrap();
    assert_eq!(store::list(root).unwrap().drafts.len(), 3);
}

fn pending_draft(root: &Path, c: &Settings, html: &str) -> (store::Draft, State) {
    let d = store::save(
        root,
        store::Draft {
            id: String::new(),
            title: "待確認".into(),
            html: html.into(),
            revision: 0,
            updated: 0,
        },
    )
    .unwrap();
    let site = validate(c).unwrap();
    let bytes = image(PNG).unwrap().2;
    let mut s = State {
        site: site.to_string(),
        pending: true,
        ..State::default()
    };
    s.images.insert(
        image_key(&site, c, &bytes),
        "https://cdn.example/a.png?x=1&y='2'".into(),
    );
    write_state(&root.join(format!("{}.remote", d.id)), &s).unwrap();
    (d, s)
}

fn remote_post(id: u64, title: &str, html: &str) -> Value {
    json!({"id":id,"status":"draft","modified_gmt":"2026-04-01T00:00:00","title":{"raw":title},"content":{"raw":html}})
}

#[test]
fn reconcile_links_a_pending_draft_only_on_an_exact_match() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = listener();
    let c = settings(&srv);
    let html = format!("<p>a</p><img src=\"{PNG}\"><code>data:image/png;base64,</code>");
    let (d, _) = pending_draft(root, &c, &html);
    let sent = "<p>a</p><img src=\"https://cdn.example/a.png?x=1&amp;y=&#39;2&#39;\"><code>data:image/png;base64,</code>";
    let link = root.join(format!("{}.remote", d.id));
    let before = fs::read(&link).unwrap();
    let t = serve(
        srv.try_clone().unwrap(),
        vec![
            (
                "GET /wp-json/wp/v2/posts/7?context=edit ",
                200,
                None,
                remote_post(7, "待確認", &format!("{sent} ")),
            ),
            (
                "GET /wp-json/wp/v2/posts/7?context=edit ",
                200,
                None,
                remote_post(7, "別的", sent),
            ),
            (
                "GET /wp-json/wp/v2/posts/7?context=edit ",
                200,
                None,
                remote_post(7, "待確認", sent),
            ),
        ],
    );
    let r = reconcile_with(root, &c, 7, &d.id).unwrap();
    assert_eq!(r, json!({"linked":false,"post":7,"reason":"mismatch"}));
    assert_eq!(reconcile_with(root, &c, 7, &d.id).unwrap()["linked"], false);
    assert_eq!(fs::read(&link).unwrap(), before, "mismatch must not write");
    let r = reconcile_with(root, &c, 7, &d.id).unwrap();
    t.join().unwrap();
    assert_eq!(r, json!({"linked":true,"post":7,"status":"draft"}));
    let s = state(root, &d.id).unwrap();
    assert_eq!((s.post, s.pending), (7, false));
    assert_eq!(s.version, version(&remote_post(7, "待確認", sent)).unwrap());
    assert_eq!(s.images.len(), 1, "uploaded image map is kept");
    // Already linked: idempotent for the same post, refused for another.
    assert_eq!(reconcile_with(root, &c, 7, &d.id).unwrap()["already"], true);
    assert_eq!(reconcile_with(root, &c, 8, &d.id).unwrap_err(), "linked");
    // The draft itself was never changed.
    assert_eq!(
        store::read(&root.join(format!("{}.json", d.id)))
            .unwrap()
            .revision,
        1
    );
}

#[test]
fn reconcile_refuses_other_posts_sites_and_bad_ids() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = listener();
    let c = settings(&srv);
    let (d, mut s) = pending_draft(root, &c, "<p>x</p>");
    s.post = 5;
    write_state(&root.join(format!("{}.remote", d.id)), &s).unwrap();
    assert_eq!(reconcile_with(root, &c, 6, &d.id).unwrap_err(), "conflict");
    s.site = "https://elsewhere.example/".into();
    write_state(&root.join(format!("{}.remote", d.id)), &s).unwrap();
    assert_eq!(reconcile_with(root, &c, 5, &d.id).unwrap_err(), "site");
    assert_eq!(reconcile_with(root, &c, 5, "../x").unwrap_err(), "disk");
    assert_eq!(reconcile_with(root, &c, 0, &d.id).unwrap_err(), "post");
    // An unlinked draft with no `.remote` file can be linked on exact match.
    let plain = store::save(
        root,
        store::Draft {
            id: String::new(),
            title: "t".into(),
            html: "<p>same</p>".into(),
            revision: 0,
            updated: 0,
        },
    )
    .unwrap();
    let t = serve(
        srv.try_clone().unwrap(),
        vec![(
            "GET /wp-json/wp/v2/posts/9?",
            200,
            None,
            remote_post(9, "t", "<p>same</p>"),
        )],
    );
    assert_eq!(
        reconcile_with(root, &c, 9, &plain.id).unwrap()["linked"],
        true
    );
    t.join().unwrap();
    assert_eq!(state(root, &plain.id).unwrap().post, 9);
}

#[test]
fn expected_html_only_replaces_known_uploads() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = listener();
    let c = settings(&srv);
    let site = validate(&c).unwrap();
    let s = State::default();
    let html = format!(
        "<img src=\"{PNG}\">DATA:IMAGE/PNG;BASE64,!! data:image/svg;base64,AA attachments/xyz.png"
    );
    assert_eq!(expected_html(root, &site, &c, &s, &html), html);
    let upper = PNG.replacen("data:image/png;base64", "DATA:IMAGE/PNG;BASE64", 1);
    let mut known = State::default();
    known.images.insert(
        image_key(&site, &c, &image(PNG).unwrap().2),
        "https://u/1.png".into(),
    );
    assert_eq!(
        expected_html(root, &site, &c, &known, &format!("<img src='{upper}'>")),
        "<img src='https://u/1.png'>"
    );
    // A local attachment of the same bytes maps to the same upload; a missing
    // attachment file stays verbatim.
    let local = crate::attachments::write(root, PNG).unwrap();
    let missing = format!("attachments/{}.png", "0".repeat(64));
    assert_eq!(
        expected_html(
            root,
            &site,
            &c,
            &known,
            &format!("<img src=\"{local}\"><img src=\"{missing}\">")
        ),
        format!("<img src=\"https://u/1.png\"><img src=\"{missing}\">")
    );
    assert_eq!(unescape("a &amp;lt; b &#039;"), "a &lt; b '");
}

#[test]
fn opening_reuses_link_and_requires_current_choices() {
    let dir=tempfile::tempdir().unwrap();
    let root=dir.path();
    let srv=listener();let c=settings(&srv);
    let p=item(42,"2026-03-01T00:00:00");
    let t=serve(srv,vec![("GET /wp-json/wp/v2/posts/42?",200,None,p.clone());5]);
    let open=|reload| opening::open_with(root,&c,42,None,reload);
    let first=open(None).unwrap();
    assert_eq!(first,open(None).unwrap());
    let id=first["draft"]["id"].as_str().unwrap();
    let mut d=store::load(root,id).unwrap();
    d.html="my edit".into();store::save(root,d).unwrap();
    let result=open(None).unwrap();assert_eq!(result["choice"],true);
    let reload=|rev| Some(serde_json::from_value(json!({"id":id,"revision":rev,"expect":result["expect"],"base":result["base"]})).unwrap());
    assert_eq!(open(reload(1)).unwrap_err(),"conflict");
    assert_eq!(store::load(root,id).unwrap().html,"my edit");
    assert_eq!(open(reload(2)).unwrap()["draft"]["html"],p["content"]["raw"]);
    assert_eq!(store::list(root).unwrap().drafts.len(),1);
    assert_eq!(store::history(root,id).unwrap()[1].html,"my edit");
    t.join().unwrap();
}

#[test]
fn recent_window_caps_network_pages_without_losing_older_posts_or_skipping_changes() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = listener();
    let c = settings(&srv);
    let row = |id, time| {
        let mut p = item(id, time);
        p["categories"] = json!([]);
        p["tags"] = json!([]);
        p
    };
    let old = "2026-01-01T00:00:00";
    let new = "2026-02-01T00:00:00";
    let first: Vec<_> = (2..=21).map(|id| row(id, new)).collect();
    let all = "GET /wp-json/wp/v2/posts?context=edit&status=any&orderby=modified&order=desc&per_page=100&page=1 ";
    let recent = "GET /wp-json/wp/v2/posts?context=edit&status=any&orderby=modified&order=desc&per_page=20&page=1 ";
    let t = serve(srv,vec![
        (all,200,Some(1),json!([row(1,old)])),
        (recent,200,Some(500),json!(first)),
        (all,200,Some(1),json!([row(22,"2026-01-15T00:00:00")])),
    ]);
    assert_eq!(sync_with(root,ACCOUNT,&c,false).unwrap().len(),1);
    assert_eq!(fetch_posts(root,ACCOUNT,&c,false,Some(20)).unwrap().len(),20);
    let cache=load(&cache_path(root,ACCOUNT));
    assert_eq!(cache.posts.len(),21);
    assert_eq!(cache.watermark,old);
    assert_eq!(sync_with(root,ACCOUNT,&c,false).unwrap().len(),22);
    assert_eq!(t.join().unwrap().len(),3);
}

#[test]
fn partial_first_sync_does_not_claim_a_complete_cache() {
    let dir=tempfile::tempdir().unwrap();
    let root=dir.path();
    let srv=listener();
    let c=settings(&srv);
    for (full,n) in [(true,20),(false,0),(false,99999)] {
        assert_eq!(fetch_posts(root,ACCOUNT,&c,full,Some(n)).unwrap_err(),"options");
    }
    let mut script=Vec::new();
    for page in 0..5 {
        let rows:Vec<_>=(1..=100).map(|i|{
            let mut p=item(page*100+i,"2026-01-01T00:00:00");
            p["categories"]=json!([]);p["tags"]=json!([]);p
        }).collect();
        script.push(("GET /wp-json/wp/v2/posts?",200,Some(80),json!(rows)));
    }
    let t=serve(srv,script);
    assert_eq!(fetch_posts(root,ACCOUNT,&c,false,Some(500)).unwrap().len(),500);
    assert!(load(&cache_path(root,ACCOUNT)).watermark.is_empty());
    assert_eq!(t.join().unwrap().len(),5);
}

#[test]
fn optional_lookups_do_not_hide_posts() {
    let dir=tempfile::tempdir().unwrap();
    let srv=listener();
    let c=settings(&srv);
    let mut post=item(71,"2026-01-01T00:00:00");
    post["featured_media"]=json!(42);
    let t=serve(srv,vec![
        ("GET /wp-json/wp/v2/posts?",200,Some(1),json!([post])),
        ("GET /wp-json/wp/v2/categories?",404,None,json!({})),
        ("GET /wp-json/wp/v2/tags?",403,None,json!({})),
        ("GET /wp-json/wp/v2/media?",500,None,json!({})),
    ]);
    let mut info=SyncInfo::default();
    let posts=sync_report(dir.path(),ACCOUNT,&c,false,Some(20),&mut info).unwrap();
    assert_eq!(posts[0].id,71);
    assert_eq!(info.warnings,vec![("categories",404),("tags",403),("media",500)]);
    assert_eq!(load(&cache_path(dir.path(),ACCOUNT)).posts.len(),1);
    t.join().unwrap();
}

#[test]
fn status_compatibility_only_for_invalid_status() {
    let dir=tempfile::tempdir().unwrap();
    let srv=listener();
    let c=settings(&srv);
    let t=serve(srv,vec![
        ("GET /wp-json/wp/v2/posts?context=edit&status=any&",400,None,json!({"code":"rest_invalid_param","data":{"params":{"status":"not allowed"}}})),
        ("GET /wp-json/wp/v2/posts?context=edit&status=publish,draft,pending,private,future&orderby=modified&order=desc&per_page=20&page=1 ",200,Some(1),json!([])),
    ]);
    let mut info=SyncInfo::default();
    sync_report(dir.path(),ACCOUNT,&c,false,Some(20),&mut info).unwrap();
    assert_eq!(info.warnings,vec![("statuses",0)]);
    t.join().unwrap();
}

#[test]
fn failed_posts_show_page_and_status_and_preserve_cache() {
    let dir=tempfile::tempdir().unwrap();
    let srv=listener();
    let c=settings(&srv);
    let t=serve(srv,vec![
        ("GET /wp-json/wp/v2/posts?",200,Some(1),json!([])),
        ("GET /wp-json/wp/v2/posts?",200,Some(2),json!([item(1,"2026-01-01T00:00:00")])),
        ("GET /wp-json/wp/v2/posts?",429,None,json!({"message":"private"})),
    ]);
    sync_with(dir.path(),ACCOUNT,&c,false).unwrap();
    let path=cache_path(dir.path(),ACCOUNT);
    let before=fs::read(&path).unwrap();
    let mut info=SyncInfo::default();
    let err=sync_report(dir.path(),ACCOUNT,&c,true,None,&mut info).unwrap_err();
    assert_eq!(sync_error(&info,err),"posts:2:429");
    assert_eq!(fs::read(path).unwrap(),before);
    t.join().unwrap();
}
