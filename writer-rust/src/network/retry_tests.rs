//! Interrupted publishing, replayed against loopback WordPress and FTP mocks only.
//! 發布中斷、重開草稿、切換網站與改圖後重試；只連本機模擬伺服器。
use super::tests::{post, settings};
use super::*;
use std::io::{BufRead, BufReader, Read, Write};
use std::net::{TcpListener, TcpStream};
use std::sync::{
    atomic::{AtomicBool, Ordering},
    Arc, Mutex,
};
use std::thread::{self, JoinHandle};
use std::time::Instant;

const FUTURE: &str = "2999-01-01T16:15:23";

#[derive(Clone)]
enum Reply {
    Json(Value),
    /// Status, extra header lines and body.
    Raw(u16, &'static str, &'static str),
    /// The request was read in full; the connection then breaks.
    Drop,
    /// Hold the socket until the client times out.
    Hang,
    /// Status line and a truncated body, then the connection breaks.
    Partial(&'static str),
}
struct Seen {
    line: String,
    agent: String,
    name: String,
    body: Vec<u8>,
}
impl Seen {
    fn is(&self, start: &str) -> bool {
        self.line.starts_with(start)
    }
    fn json(&self) -> Value {
        serde_json::from_slice(&self.body).unwrap()
    }
}
// Keep accept independent of client input, including completely idle sockets.
// Unpark wakes the listener even when no client ever connects.
struct Server {
    stop: Arc<AtomicBool>,
    thread: Option<JoinHandle<()>>,
}
impl Server {
    fn start(listener: TcpListener, serve: impl Fn(&TcpStream, &AtomicBool) + Send + Sync + 'static) -> Self {
        listener.set_nonblocking(true).unwrap();
        let stop = Arc::new(AtomicBool::new(false));
        let halt = stop.clone();
        let serve = Arc::new(serve);
        let thread = thread::spawn(move || {
            let mut workers = Vec::new();
            while !halt.load(Ordering::Acquire) {
                match listener.accept() {
                    Ok((s, _)) => {
                        s.set_nonblocking(false).unwrap();
                        s.set_read_timeout(Some(Duration::from_millis(100))).unwrap();
                        s.set_write_timeout(Some(Duration::from_secs(2))).unwrap();
                        let handler = serve.clone();
                        let stop = halt.clone();
                        workers.push(thread::spawn(move || handler(&s, &stop)));
                    }
                    Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::park_timeout(Duration::from_millis(5));
                    }
                    Err(e) => panic!("loopback accept: {e}"),
                }
            }
            for worker in workers {
                join_bounded(worker);
            }
        });
        Self { stop, thread: Some(thread) }
    }
}
// On Windows shutdown from another thread need not interrupt a pending recv.
// Retry short socket timeouts below BufReader so partial lines stay intact.
struct Control<'a> {
    socket: &'a TcpStream,
    stop: &'a AtomicBool,
}
impl Read for Control<'_> {
    fn read(&mut self, buf: &mut [u8]) -> std::io::Result<usize> {
        use std::io::ErrorKind::{TimedOut, WouldBlock};
        let deadline = Instant::now() + Duration::from_secs(90);
        while !self.stop.load(Ordering::Acquire) && Instant::now() < deadline {
            match self.socket.read(buf) {
                Err(e) if matches!(e.kind(), TimedOut | WouldBlock) => continue,
                result => return result,
            }
        }
        Err(TimedOut.into())
    }
}
fn join_bounded(handle: JoinHandle<()>) {
    let deadline = Instant::now() + Duration::from_secs(5);
    while !handle.is_finished() && Instant::now() < deadline {
        thread::sleep(Duration::from_millis(5));
    }
    if !thread::panicking() {
        assert!(handle.is_finished(), "loopback server did not stop within 5s");
        handle.join().unwrap();
    }
}
impl Drop for Server {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Release);
        let listener = self.thread.take().unwrap();
        listener.thread().unpark();
        join_bounded(listener);
    }
}
struct Site {
    settings: Value,
    addr: SocketAddr,
    log: Arc<Mutex<Vec<Seen>>>,
    _server: Server,
}
impl Site {
    /// `answer` gets the request and how many of the same kind (`media`, post
    /// write) came before. Connections stay open, as on a real server.
    fn start(answer: impl Fn(&Seen, usize) -> Reply + Send + Sync + 'static) -> Site {
        let srv = TcpListener::bind("127.0.0.1:0").unwrap();
        let (settings, addr) = (settings(&srv), srv.local_addr().unwrap());
        let log = Arc::new(Mutex::new(vec![]));
        let seen = log.clone();
        let server = Server::start(srv, move |s, stop| serve(s, stop, &seen, &answer));
        Site { settings, addr, log, _server: server }
    }
    fn count(&self, start: &str) -> usize {
        self.log.lock().unwrap().iter().filter(|q| q.is(start)).count()
    }
    fn uploads(&self) -> usize {
        self.count(MEDIA)
    }
    fn total(&self) -> usize {
        self.log.lock().unwrap().len()
    }
    /// JSON bodies of every article write.
    fn posts(&self) -> Vec<Value> {
        self.log.lock().unwrap().iter().filter(|q| q.is("POST /wp-json/wp/v2/posts")).map(Seen::json).collect()
    }
}
fn serve(mut s: &TcpStream, stop: &AtomicBool, log: &Mutex<Vec<Seen>>, answer: &dyn Fn(&Seen, usize) -> Reply) {
    let mut r = BufReader::new(Control { socket: s, stop });
    while let Some(req) = read(&mut r) {
        let kind = req.line.split(' ').take(2).collect::<Vec<_>>().join(" ") + " ";
        let mut seen = log.lock().unwrap();
        let nth = seen.iter().filter(|q| q.is(&kind)).count();
        let reply = answer(&req, nth);
        seen.push(req);
        drop(seen);
        let (status, extra, text) = match reply {
            Reply::Json(v) => (200, "", v.to_string()),
            Reply::Raw(status, extra, text) => (status, extra, text.to_owned()),
            Reply::Drop => {
                let _ = s.shutdown(std::net::Shutdown::Both);
                return;
            }
            Reply::Hang => {
                let _ = std::io::copy(&mut r, &mut std::io::sink());
                return;
            }
            Reply::Partial(raw) => {
                let _ = s.write_all(raw.as_bytes());
                let _ = s.shutdown(std::net::Shutdown::Both);
                return;
            }
        };
        let _ = write!(s, "HTTP/1.1 {status} X\r\n{extra}Content-Length: {}\r\n\r\n{text}", text.len());
    }
}
const MEDIA: &str = "POST /wp-json/wp/v2/media ";

fn read(r: &mut impl BufRead) -> Option<Seen> {
    let (mut line, mut agent, mut name, mut length) = (String::new(), String::new(), String::new(), 0);
    if r.read_line(&mut line).ok()? == 0 {
        return None;
    }
    loop {
        let mut h = String::new();
        if r.read_line(&mut h).ok()? == 0 {
            return None;
        }
        if h == "\r\n" {
            break;
        }
        if let Some(v) = h.to_lowercase().strip_prefix("content-length:") {
            length = v.trim().parse().unwrap();
        }
        if h.to_lowercase().starts_with("user-agent:") {
            agent = h[11..].trim().to_owned();
        }
        if let Some((_, v)) = h.split_once("filename=\"") {
            name = v.trim_end().trim_end_matches('"').to_owned();
        }
    }
    let mut body = vec![0; length];
    r.read_exact(&mut body).ok()?;
    Some(Seen { line, agent, name, body })
}
#[test]
fn truncated_http_headers_stop_at_eof() {
    // A second read after EOF is a bug. Fail immediately instead of spinning
    // forever if the parser regresses.
    struct EofOnce(bool);
    impl Read for EofOnce {
        fn read(&mut self, _: &mut [u8]) -> std::io::Result<usize> {
            assert!(!self.0, "read past EOF");
            self.0 = true;
            Ok(0)
        }
    }
    let input = b"GET / HTTP/1.1\r\nUser-Agent: incomplete\r\n";
    let bytes = input.as_slice().chain(EofOnce(false));
    assert!(read(&mut BufReader::new(bytes)).is_none());
}

#[test]
fn idle_http_client_does_not_block_requests_or_shutdown() {
    let site = Site::start(|_, _| Reply::Json(json!({})));
    let _idle = TcpStream::connect(site.addr).unwrap();
    let mut active = TcpStream::connect(site.addr).unwrap();
    active.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
    active.write_all(b"GET / HTTP/1.1\r\n\r\n").unwrap();
    let mut status = String::new();
    BufReader::new(active).read_line(&mut status).unwrap();
    assert!(status.starts_with("HTTP/1.1 200"));
    assert_eq!(site.total(), 1);
    drop(site);
}

/// Distinct synthetic picture; WordPress names and URLs never identify it.
fn png(tag: u8) -> String {
    format!("data:image/png;base64,{}", STANDARD.encode([b"\x89PNG\r\n\x1a\n".as_slice(), &[tag; 8]].concat()))
}
fn tag(q: &Seen) -> u8 {
    *q.body.last().unwrap()
}
/// A healthy upload; the URL names host and content so a mix-up is visible.
fn stored(host: &str, q: &Seen) -> Reply {
    let tag = tag(q);
    Reply::Json(json!({"id": 100 + u64::from(tag), "source_url": format!("https://{host}.invalid/{tag}/{}", q.name)}))
}
fn accepted(q: &Seen) -> Reply {
    let sent = q.json();
    let mut v = post();
    v["title"]["raw"] = sent["title"].clone();
    v["content"]["raw"] = sent["content"].clone();
    v["status"] = sent["status"].clone();
    Reply::Json(v)
}
/// Everything succeeds except what `special` answers.
fn wordpress(host: &'static str, special: impl Fn(&Seen, usize) -> Option<Reply> + Send + Sync + 'static) -> Site {
    Site::start(move |q, nth| {
        special(q, nth).unwrap_or_else(|| match () {
            _ if q.is("GET /wp-json/wp/v2/users/me") => Reply::Json(json!({"id":1})),
            _ if q.is(MEDIA) => stored(host, q),
            _ => {
                assert!(q.is("POST /wp-json/wp/v2/posts"), "{}", q.line);
                accepted(q)
            }
        })
    })
}
fn draft(root: &Path, tags: &[u8]) -> String {
    let html: String = tags.iter().map(|t| format!("<img src=\"{}\">", png(*t))).collect();
    store::save(root, store::Draft { id: String::new(), title: "Same name".into(), html, revision: 0, updated: 0 }).unwrap().id
}
/// A job as built by a newly opened dialog: nothing but the disk is kept.
fn reopened(root: &Path, id: &str, settings: &Value) -> Job {
    let d = store::load(root, id).unwrap();
    let mut parts = vec![];
    for (i, piece) in d.html.split('"').enumerate() {
        // Quotes belong to the surrounding markup: `<img src="` DATA `">`.
        if i % 2 == 0 {
            let start = if i == 0 { "" } else { "\"" };
            let end = if i + 1 == d.html.split('"').count() { "" } else { "\"" };
            parts.push(format!("{start}{piece}{end}"));
        } else {
            parts.push(piece.to_owned());
        }
    }
    serde_json::from_value(json!({"id": id, "revision": d.revision, "live": true, "settings": settings, "parts": parts})).unwrap()
}
fn content(srcs: &[&str]) -> String {
    srcs.iter().map(|s| format!("<img src=\"{s}\">")).collect()
}

#[test]
fn an_unconfirmed_upload_is_never_sent_again() {
    // The site may already hold the picture in every one of these cases.
    let cases = [
        Reply::Drop,
        Reply::Raw(500, "", "{}"),
        Reply::Raw(504, "", ""),
        Reply::Raw(408, "", ""),
        Reply::Raw(302, "Location: https://other.invalid/\r\n", ""),
        Reply::Raw(400, "X-WP-Upload-Attachment-ID: 7\r\n", "{}"),
        Reply::Raw(201, "", "<html>"),
        Reply::Raw(201, "", r#"{"id":7,"source_url":"http://plain.invalid/a.png"}"#),
    ];
    for (n, case) in cases.into_iter().enumerate() {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let site = wordpress("a", move |q, nth| (q.is(MEDIA) && nth == 1).then(|| case.clone()));
        let id = draft(root, &[1, 2]);
        let results = [(); 3].map(|_| publish(root, reopened(root, &id, &site.settings)).err());
        assert_eq!(site.uploads(), 2, "case {n}");
        assert_eq!(results, [Some("uncertain"); 3], "case {n}");
        assert!(site.posts().is_empty());
        assert_eq!(status(root, &id).unwrap()["pending"], false);
    }
}

#[test]
fn a_refused_second_image_can_be_retried_and_keeps_the_schedule() {
    let wp = r#"{"code":"rest_cannot_create"}"#;
    for (code, body, error) in [
        (400, "{}", "http"), (413, "{}", "http"), (401, "{}", "auth"), (403, wp, "auth"),
        (403, "<html>Forbidden</html>", "blocked"), (403, r#"{"code":1020}"#, "blocked"),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let site = wordpress("a", move |q, nth| (q.is(MEDIA) && nth == 1).then_some(Reply::Raw(code, "", body)));
        let id = draft(root, &[1, 2]);
        let job = || {
            let mut j = reopened(root, &id, &site.settings);
            j.options = serde_json::from_value(json!({"date": FUTURE})).unwrap();
            j.expected_status = Some("future".into());
            j
        };
        assert_eq!(publish(root, job()).unwrap_err(), error);
        assert!(site.posts().is_empty());
        assert_eq!(publish(root, job()).unwrap()["status"], "future");
        let tags: Vec<u8> = site.log.lock().unwrap().iter().filter(|q| q.is(MEDIA)).map(tag).collect();
        assert_eq!(tags, [1, 2, 2], "only the refused picture is sent again");
        let posts = site.posts();
        assert_eq!(posts.len(), 1);
        assert_eq!((&posts[0]["date_gmt"], &posts[0]["status"]), (&json!(FUTURE), &json!("future")));
        let html = posts[0]["content"].as_str().unwrap();
        assert!(html.find("invalid/1/").unwrap() < html.find("invalid/2/").unwrap());
    }
}

#[test]
fn an_upload_that_never_connected_is_not_marked_uncertain() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let id = draft(root, &[1]);
    let j = reopened(root, &id, &settings(&srv));
    let t = thread::spawn(move || {
        let s = accept_with_timeout(srv, Duration::from_secs(5)).unwrap();
        // The listener is gone before the picture is sent.
        assert!(read(&mut BufReader::new(&s)).is_some());
        super::tests::respond(s, json!({"id":1}));
    });
    assert_eq!(publish(root, j).unwrap_err(), "network");
    join_bounded(t);
    let left: Vec<_> = std::fs::read_dir(root).unwrap().map(|e| e.unwrap().file_name().into_string().unwrap())
        .filter(|n| n.ends_with(".staging")).collect();
    assert!(left.is_empty(), "{left:?}");
}

#[test]
fn an_interrupted_article_write_stays_pending_after_reopening() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let site = wordpress("a", |q, _| q.is("POST /wp-json/wp/v2/posts").then_some(Reply::Drop));
    let other = wordpress("b", |_, _| None);
    let id = draft(root, &[1, 2]);
    let mut j = reopened(root, &id, &site.settings);
    j.options = serde_json::from_value(json!({"date": FUTURE})).unwrap();
    assert_eq!(publish(root, j).unwrap_err(), "pending");
    let seen = site.total();
    assert_eq!((site.uploads(), site.posts().len()), (2, 1));
    assert_eq!(site.posts()[0]["date_gmt"], FUTURE);
    // Neither an edit, nor another site, nor a retry may send anything.
    let mut d = store::load(root, &id).unwrap();
    d.title = "Edited".into();
    store::save(root, d).unwrap();
    for settings in [&site.settings, &other.settings] {
        assert_eq!(publish(root, reopened(root, &id, settings)).unwrap_err(), "pending");
    }
    assert_eq!((site.total(), other.total()), (seen, 0));
}

#[test]
fn a_kept_date_survives_a_failed_image_on_an_update() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut remote = post();
    remote["status"] = json!("future");
    remote["date_gmt"] = json!(FUTURE);
    let item = remote.clone();
    let site = wordpress("a", move |q, nth| {
        if q.is("GET /wp-json/wp/v2/posts/42?") {
            return Some(Reply::Json(item.clone()));
        }
        (q.is(MEDIA) && nth == 1).then_some(Reply::Raw(413, "", ""))
    });
    let id = draft(root, &[1, 2]);
    let s = State { post: 42, version: version(&remote).unwrap(), ..Default::default() };
    write_state(&root.join(format!("{id}.remote")), &s).unwrap();
    let job = || {
        let mut j = reopened(root, &id, &site.settings);
        j.preserve_date = true;
        j.expected_status = Some("future".into());
        j
    };
    assert_eq!(publish(root, job()).unwrap_err(), "http");
    publish(root, job()).unwrap();
    assert_eq!(site.uploads(), 3);
    let posts = site.posts();
    assert_eq!(posts.len(), 1);
    assert_eq!((&posts[0]["date_gmt"], &posts[0]["status"]), (&json!(FUTURE), &json!("future")));
    assert_eq!(site.count("POST /wp-json/wp/v2/posts/42 "), 1);
}

#[test]
fn another_site_never_receives_the_first_sites_pictures() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    // The second picture stays unconfirmed on A; B knows nothing about it.
    let a = wordpress("a", |q, nth| (q.is(MEDIA) && nth == 1).then_some(Reply::Drop));
    let b = wordpress("b", |_, _| None);
    let id = draft(root, &[1, 2]);
    assert_eq!(publish(root, reopened(root, &id, &a.settings)).unwrap_err(), "uncertain");
    let mut j = reopened(root, &id, &b.settings);
    j.featured_image = Some(1);
    publish(root, j).unwrap();
    assert_eq!(b.uploads(), 2);
    let sent = &b.posts()[0];
    assert_eq!(sent["content"].as_str().unwrap().matches("https://b.invalid/").count(), 2);
    assert_eq!(sent["featured_media"], 102);
    // Now linked to B: going back to A stops before any request.
    let seen = a.total();
    assert_eq!(publish(root, reopened(root, &id, &a.settings)).unwrap_err(), "site");
    assert_eq!(a.total(), seen);
}

#[test]
fn article_post_connect_refused_after_preflight() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let id = draft(root, &[]);
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let raw = settings(&listener);
    let server = thread::spawn(move || {
        let mut stream = accept_with_timeout(listener, Duration::from_secs(5)).unwrap();
        // accept_with_timeout owns the listener. No socket accepts the POST.
        assert!(read(&mut BufReader::new(&stream)).unwrap().is("GET /wp-json/wp/v2/users/me"));
        write!(stream, "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 2\r\n\r\n{{}}").unwrap();
    });
    let result = publish(root, reopened(root, &id, &raw));
    server.join().unwrap();
    assert_eq!(result.unwrap_err(), "network");
    assert_eq!(serde_json::to_value(state(root, &id).unwrap()).unwrap(), json!(State::default()));
}

#[test]
fn article_post_rejected_update_restores_previous_record() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let id = draft(root, &[]);
    let site = wordpress("a", |q, _| {
        if q.is("GET /wp-json/wp/v2/posts/42?") { return Some(Reply::Json(post())); }
        q.is("POST /wp-json/wp/v2/posts/42 ").then_some(Reply::Raw(401, "", r#"{"code":"rest_cannot_edit","data":{"status":401}}"#))
    });
    let old = State {
        post: 42, version: version(&post()).unwrap(), submitted: "old".into(),
        submitted_fields: vec!["title".into()], ..Default::default()
    };
    write_state(&root.join(format!("{id}.remote")), &old).unwrap();
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "auth");
    assert_eq!(site.posts().len(), 1);
    assert_eq!(json!(state(root, &id).unwrap()), json!(old));
}

#[test]
fn article_post_rejected_schedule_can_be_reopened_and_retried() {
    for (status, body, error) in [
        (400, r#"{"code":"rest_invalid_param","data":{"status":400}}"#, "http"),
        (403, r#"{"code":"rest_cannot_create","data":{"status":403}}"#, "auth"),
        (404, r#"{"code":"rest_no_route","data":{"status":404}}"#, "http"),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let id = draft(root, &[1]);
        let site = wordpress("a", move |q, n| {
            (q.is("POST /wp-json/wp/v2/posts ") && n == 0).then_some(Reply::Raw(status, "", body))
        });
        let job = || {
            let mut j = reopened(root, &id, &site.settings);
            j.options = serde_json::from_value(json!({"date": FUTURE})).unwrap();
            j.expected_status = Some("future".into());
            j
        };
        assert_eq!(publish(root, job()).unwrap_err(), error);
        assert_eq!(site.posts().len(), 1);
        assert_eq!(publish(root, job()).unwrap()["status"], "future");
        assert_eq!(site.posts()[1]["date_gmt"], FUTURE);
        assert_eq!(site.uploads(), 1);
    }
}

#[test]
fn article_post_ambiguous_replies_block_reopened_jobs() {
    for (status, body) in [
        (401, "{}"),
        (403, "<html>Forbidden</html>"),
        (400, r#"{"code":"rest_invalid_featured_media","data":{"status":400}}"#),
        (404, r#"{"code":"unknown","data":{"status":404}}"#),
        (403, r#"{"code":"rest_cannot_create","data":{"status":401}}"#),
        (500, r#"{"code":"rest_invalid_param","data":{"status":400}}"#),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let id = draft(root, &[]);
        let site = wordpress("a", move |q, _| q.is("POST ").then_some(Reply::Raw(status, "", body)));
        assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "pending");
        let seen = site.total();
        assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "pending");
        assert_eq!(site.total(), seen);
        assert_eq!(site.posts().len(), 1);
    }
}

#[test]
fn a_refused_new_article_does_not_bind_the_draft_to_that_site() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let a = wordpress("a", |q, _| q.is("POST /wp-json/wp/v2/posts").then_some(Reply::Raw(401, "", r#"{"code":"rest_cannot_create","data":{"status":401}}"#)));
    let b = wordpress("b", |_, _| None);
    let id = draft(root, &[1]);
    assert_eq!(publish(root, reopened(root, &id, &a.settings)).unwrap_err(), "auth");
    assert_eq!(status(root, &id).unwrap()["pending"], false);
    let saved = state(root, &id).unwrap();
    assert!(saved.site.is_empty() && saved.kind.is_empty() && saved.base.is_empty());
    assert!(!saved.media_ids.is_empty());
    // Same site: the uploaded picture is reused. Other site: a fresh start.
    assert_eq!(publish(root, reopened(root, &id, &a.settings)).unwrap_err(), "auth");
    assert_eq!(a.uploads(), 1);
    assert_eq!(publish(root, reopened(root, &id, &b.settings)).unwrap()["post"], 42);
    assert_eq!(b.uploads(), 1);
}

#[test]
fn a_replaced_picture_with_the_same_name_is_not_mistaken_for_the_old_one() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let site = wordpress("a", |q, nth| (q.is("POST /wp-json/wp/v2/posts") && nth == 0).then_some(Reply::Raw(401, "", r#"{"code":"rest_cannot_create","data":{"status":401}}"#)));
    let id = draft(root, &[1, 2]);
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "auth");
    // Picture 1 is replaced and the unchanged one moves to the front.
    let mut d = store::load(root, &id).unwrap();
    d.html = content(&[&png(2), &png(3), &png(2)]);
    store::save(root, d).unwrap();
    let mut j = reopened(root, &id, &site.settings);
    j.featured_image = Some(1);
    publish(root, j).unwrap();
    let names: Vec<(u8, String)> = site.log.lock().unwrap().iter().filter(|q| q.is(MEDIA)).map(|q| (tag(q), q.name.clone())).collect();
    assert_eq!(names.len(), 3);
    assert_eq!(names[1].1, names[2].1, "same file name, different content");
    let sent = site.posts().pop().unwrap();
    let urls = [&names[1], &names[2]].map(|(tag, name)| format!("https://a.invalid/{tag}/{name}"));
    assert_eq!(sent["content"], content(&[&urls[0], &urls[1], &urls[0]]));
    assert_eq!(sent["featured_media"], 103);
}

/// WordPress uploads never use the file server fields, but the dialog keeps
/// them when the route is switched back and a saved account may hold others.
#[test]
fn unused_file_server_fields_do_not_cause_another_upload() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let site = wordpress("a", |q, nth| {
        (q.is(MEDIA) && nth == 1).then_some(Reply::Drop)
    });
    let mut changed = site.settings.clone();
    for key in ["host", "login", "folder", "public"] {
        changed[key] = json!("");
    }
    let id = draft(root, &[1, 2]);
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "uncertain");
    assert_eq!(publish(root, reopened(root, &id, &changed)).unwrap_err(), "uncertain");
    changed["folder"] = json!("elsewhere");
    assert_eq!(publish(root, reopened(root, &id, &changed)).unwrap_err(), "uncertain");
    assert_eq!(site.uploads(), 2);
    let estimate = estimate::estimate(root, reopened(root, &id, &changed)).unwrap();
    assert_eq!((&estimate["newCount"], &estimate["reusedCount"]), (&json!(1), &json!(1)));
}

/// Hosts and firewalls may refuse anonymous programs, so every request names
/// Writer, and only Writer.
#[test]
fn every_request_names_the_program_and_nothing_else() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let site = wordpress("a", |_, _| None);
    let id = draft(root, &[1]);
    probe(root, None, site.settings.clone()).unwrap();
    publish(root, reopened(root, &id, &site.settings)).unwrap();
    let log = site.log.lock().unwrap();
    assert_eq!(log.len(), 4);
    for q in log.iter() {
        assert_eq!(q.agent, format!("OpenLiveWriterEvolution-Rust/{}", env!("CARGO_PKG_VERSION")), "{}", q.line);
    }
}

#[test]
fn a_firewall_page_is_not_reported_as_a_wrong_password() {
    let dir = tempfile::tempdir().unwrap();
    for (status, body, error) in [
        (403, "<html>403 Forbidden</html>", "blocked"),
        (403, "", "blocked"),
        (403, r#"{"code":"rest_forbidden_context"}"#, "auth"),
        (401, "<html>", "auth"),
    ] {
        let site = Site::start(move |_, _| Reply::Raw(status, "", body));
        assert_eq!(probe(dir.path(), None, site.settings.clone()).unwrap_err(), error, "{status} {body}");
    }
}

/// A site that keeps `big.jpg` and lists its reduced copy.
fn library(items: Value) -> Site {
    wordpress("a", move |q, _| match () {
        _ if q.is("GET /u/big-scaled.jpg ") => Some(Reply::Raw(200, "", "reduced")),
        _ if q.is("GET /u/big.jpg ") => Some(Reply::Raw(200, "", "original")),
        _ if q.is("GET /u/lost.jpg ") => Some(Reply::Raw(200, "", "original")),
        _ if q.is("GET /u/") => Some(Reply::Raw(404, "", "")),
        _ if q.is("GET /wp-json/wp/v2/media?search=") => Some(Reply::Json(items.clone())),
        _ => None,
    })
}

#[test]
fn the_listed_address_of_a_reduced_picture_is_verified_by_its_original() {
    let site = library(json!([]));
    let check = |file: &str, bytes: &[u8]| {
        staging::verify_url(&Url::parse(&format!("http://{}/u/{file}", site.addr)).unwrap(), bytes)
    };
    assert_eq!(check("big.jpg", b"original"), Ok(()));
    assert_eq!(check("big-scaled.jpg", b"original"), Ok(()));
    assert_eq!(check("big-scaled.jpg", b"another!"), Err("verify"));
    // The listed file itself is gone: that address must not enter an article.
    assert_eq!(check("lost-scaled.jpg", b"original"), Err("verify"));
}

#[test]
fn a_recovered_picture_without_an_id_can_still_become_the_featured_image() {
    let listed = json!([
        {"id": 7, "source_url": "https://a.invalid/u/big-2.jpg", "media_details": {}},
        {"id": 8, "source_url": "https://a.invalid/u/big-scaled.jpg", "media_details": {"original_image": "big.jpg"}},
    ]);
    for (address, found) in [
        ("https://a.invalid/u/big.jpg", Some(8)),
        ("https://a.invalid/u/big-scaled.jpg", Some(8)),
        ("https://a.invalid/u/big-2.jpg", Some(7)),
        ("https://a.invalid/v/big.jpg", None),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let site = library(listed.clone());
        let id = draft(root, &[1]);
        // As left behind by an earlier version: address known, ID not.
        let c = resolve(root, None, site.settings.clone()).unwrap();
        let url = validate(&c).unwrap();
        let hash = digest(&part_image(root, &png(1)).unwrap().2);
        let mut s = State::default();
        s.images.extend(sync::image_keys(&url, &c, &hash).into_iter().map(|k| (k, address.to_owned())));
        write_state(&root.join(format!("{id}.remote")), &s).unwrap();
        let mut job = reopened(root, &id, &site.settings);
        job.featured_image = Some(0);
        let result = publish(root, job);
        assert_eq!(site.uploads(), 0);
        match found {
            Some(media) => {
                result.unwrap();
                assert_eq!(site.posts()[0]["featured_media"], media);
                assert!(state(root, &id).unwrap().media_ids.values().all(|v| *v == media));
            }
            None => {
                assert_eq!(result.unwrap_err(), "featured_media");
                assert!(site.posts().is_empty());
            }
        }
    }
}

// An attempted STOR, a transfer reaching EOF and a file surviving cleanup
// are three separate observations.
#[derive(Default)]
struct FtpLog {
    commands: Vec<String>,
    completed: Vec<(String, Vec<u8>)>,
    files: std::collections::HashMap<String, Vec<u8>>,
}
struct Ftp {
    port: u16,
    log: Arc<Mutex<FtpLog>>,
    _server: Server,
}
#[derive(Clone, Copy)]
enum FtpFault {
    DropAfterStor,
    HangAfterStor { allow_delete: bool },
}
impl Ftp {
    fn start(fault: FtpFault) -> Ftp {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let log = Arc::new(Mutex::new(FtpLog::default()));
        let seen = log.clone();
        let server = Server::start(listener, move |ctrl, stop| serve_ftp(ctrl, stop, fault, &seen));
        Ftp { port, log, _server: server }
    }
}
fn accept_with_timeout(listener: TcpListener, timeout: Duration) -> Option<TcpStream> {
    listener.set_nonblocking(true).unwrap();
    let deadline = Instant::now() + timeout;
    while Instant::now() < deadline {
        match listener.accept() {
            Ok((s, _)) => {
                s.set_nonblocking(false).unwrap();
                s.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
                return Some(s);
            }
            Err(e) if e.kind() == std::io::ErrorKind::WouldBlock => thread::sleep(Duration::from_millis(5)),
            Err(e) => panic!("loopback accept: {e}"),
        }
    }
    None
}
fn serve_ftp(mut ctrl: &TcpStream, stop: &AtomicBool, fault: FtpFault, log: &Mutex<FtpLog>) {
    let _ = write!(ctrl, "220 loopback\r\n");
    let (mut cwd, mut data) = ("/".to_owned(), None::<TcpListener>);
    let reader = BufReader::new(Control { socket: ctrl, stop });
    for line in reader.lines() {
        let Ok(line) = line else { break };
        let (cmd, arg) = line.split_once(' ').unwrap_or((line.as_str(), ""));
        let cmd = cmd.to_ascii_uppercase();
        let reply = match cmd.as_str() {
            "USER" => "331 password".to_owned(),
            "PASS" => "230 ok".into(),
            "TYPE" => "200 binary".into(),
            "PWD" => format!("257 \"{cwd}\""),
            "CWD" => {
                cwd = if arg.starts_with('/') { arg.to_owned() } else if cwd == "/" { format!("/{arg}") } else { format!("{cwd}/{arg}") };
                "250 ok".into()
            }
            "MKD" => format!("257 \"{arg}\""),
            "SIZE" => log.lock().unwrap().files.get(arg)
                .map(|bytes| format!("213 {}", bytes.len()))
                .unwrap_or_else(|| "550 missing".into()),
            "PASV" => {
                let l = TcpListener::bind("127.0.0.1:0").unwrap();
                let p = l.local_addr().unwrap().port();
                data = Some(l);
                format!("227 Passive (127,0,0,1,{},{})", p / 256, p % 256)
            }
            "NLST" | "LIST" => {
                let _ = write!(ctrl, "150 list\r\n");
                match data.take().and_then(|l| accept_with_timeout(l, Duration::from_secs(2))) {
                    Some(_) => "226 done".into(),
                    None => "425 no data connection".into(),
                }
            }
            "STOR" => {
                log.lock().unwrap().commands.push(line.clone());
                let _ = write!(ctrl, "150 send\r\n");
                let Some(mut d) = data.take().and_then(|l| accept_with_timeout(l, Duration::from_secs(2))) else {
                    let _ = write!(ctrl, "425 no data connection\r\n");
                    continue;
                };
                let mut bytes = Vec::new();
                if d.read_to_end(&mut bytes).is_err() {
                    let _ = write!(ctrl, "426 interrupted\r\n");
                    continue;
                }
                drop(d);
                {
                    let mut seen = log.lock().unwrap();
                    seen.completed.push((arg.to_owned(), bytes.clone()));
                    seen.files.insert(arg.to_owned(), bytes);
                }
                match fault {
                    FtpFault::DropAfterStor => {
                        let _ = ctrl.shutdown(std::net::Shutdown::Both);
                        return;
                    }
                    FtpFault::HangAfterStor { .. } => {
                        // Withhold only 226. Keep parsing this same buffered control
                        // stream through the client's 60s timeout and cleanup.
                        continue;
                    }
                }
            }
            "DELE" => {
                let mut seen = log.lock().unwrap();
                seen.commands.push(line.clone());
                if matches!(fault, FtpFault::HangAfterStor { allow_delete: true })
                    && seen.files.remove(arg).is_some()
                {
                    "250 deleted".into()
                } else {
                    "550 delete refused".into()
                }
            }
            "QUIT" => {
                log.lock().unwrap().commands.push(line.clone());
                let _ = write!(ctrl, "221 bye\r\n");
                break;
            }
            _ => "502 not implemented".into(),
        };
        if write!(ctrl, "{reply}\r\n").is_err() {
            break;
        }
    }
}
#[test]
fn missing_ftp_data_connection_does_not_create_a_file_or_block_quit() {
    let ftp = Ftp::start(FtpFault::DropAfterStor);
    let mut ctrl = TcpStream::connect(("127.0.0.1", ftp.port)).unwrap();
    ctrl.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    ctrl.write_all(b"PASV\r\nSTOR missing.png\r\nQUIT\r\n").unwrap();
    let mut replies = BufReader::new(ctrl).lines();
    for code in ["220", "227", "150", "425", "221"] {
        assert!(replies.next().unwrap().unwrap().starts_with(code));
    }
    let seen = ftp.log.lock().unwrap();
    assert_eq!(seen.commands, ["STOR missing.png", "QUIT"]);
    assert!(seen.completed.is_empty() && seen.files.is_empty());
}

#[test]
fn idle_ftp_control_connection_does_not_block_shutdown() {
    let ftp = Ftp::start(FtpFault::DropAfterStor);
    let ctrl = TcpStream::connect(("127.0.0.1", ftp.port)).unwrap();
    ctrl.set_read_timeout(Some(Duration::from_secs(2))).unwrap();
    let mut reader = BufReader::new(ctrl);
    let mut greeting = String::new();
    reader.read_line(&mut greeting).unwrap();
    assert!(greeting.starts_with("220"));
    drop(ftp);
}

#[test]
fn stalled_ftp_data_is_not_recorded_as_a_completed_upload() {
    let ftp = Ftp::start(FtpFault::DropAfterStor);
    let mut ctrl = TcpStream::connect(("127.0.0.1", ftp.port)).unwrap();
    ctrl.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    ctrl.write_all(b"PASV\r\n").unwrap();
    let mut replies = BufReader::new(&ctrl).lines().map(|line| line.unwrap());
    assert!(replies.next().unwrap().starts_with("220"));
    let passive = replies.next().unwrap();
    let port = passive.strip_prefix("227 Passive (127,0,0,1,").unwrap().strip_suffix(')').unwrap();
    let (hi, lo) = port.split_once(',').unwrap();
    let port = hi.parse::<u16>().unwrap() * 256 + lo.parse::<u16>().unwrap();
    let mut data = TcpStream::connect(("127.0.0.1", port)).unwrap();
    (&ctrl).write_all(b"STOR stalled.png\r\nQUIT\r\n").unwrap();
    assert!(replies.next().unwrap().starts_with("150"));
    data.write_all(b"partial").unwrap();
    // Keep the data socket open so read_to_end times out after some bytes.
    assert!(replies.next().unwrap().starts_with("426"));
    assert!(replies.next().unwrap().starts_with("221"));
    let seen = ftp.log.lock().unwrap();
    assert_eq!(seen.commands, ["STOR stalled.png", "QUIT"]);
    assert!(seen.completed.is_empty() && seen.files.is_empty());
}

fn ftp_job(root: &Path, site: &Site, ftp: &Ftp, id: Option<&str>) -> Job {
    let mut j = match id {
        Some(id) => reopened(root, id, &site.settings),
        None => {
            let id = draft(root, &[1]);
            reopened(root, &id, &site.settings)
        }
    };
    j.settings["route"] = json!("ftp");
    j.settings["port"] = json!(ftp.port);
    j.settings["host"] = json!("127.0.0.1");
    j.settings["login"] = json!("local");
    j.settings["secret"] = json!("test");
    j.settings["folder"] = json!("images");
    j.settings["public"] = json!("https://cdn.example/images/");
    j
}

#[test]
fn a_stored_upload_whose_response_vanishes_is_never_sent_again() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let kept = Arc::new(Mutex::new(0usize));
    let seen = kept.clone();
    let site = wordpress("a", move |q, _| {
        if q.is(MEDIA) {
            *seen.lock().unwrap() += 1;
            Some(Reply::Drop)
        } else {
            None
        }
    });
    let id = draft(root, &[1]);
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "uncertain");
    for _ in 0..3 {
        assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "uncertain");
    }
    assert_eq!(*kept.lock().unwrap(), 1);
    assert_eq!(site.uploads(), 1);
    assert!(site.posts().is_empty());
}

#[test]
fn a_partial_upload_response_is_never_sent_again() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let site = wordpress("a", |q, _| {
        q.is(MEDIA).then_some(Reply::Partial(
            "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: 80\r\n\r\n{\"id\":7,\"source_url\":\"https://a.invalid/",
        ))
    });
    let id = draft(root, &[1]);
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "uncertain");
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "uncertain");
    assert_eq!(site.uploads(), 1);
    assert!(site.posts().is_empty());
}

#[test]
fn a_timed_out_upload_is_never_sent_again() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let site = wordpress("a", |q, _| q.is(MEDIA).then_some(Reply::Hang));
    let id = draft(root, &[1]);
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "uncertain");
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "uncertain");
    assert_eq!(site.uploads(), 1);
    assert!(site.posts().is_empty());
    assert_eq!(status(root, &id).unwrap()["pending"], false);
}

#[test]
fn a_stored_article_whose_response_vanishes_is_not_posted_again() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let kept = Arc::new(Mutex::new(Vec::<Value>::new()));
    let seen = kept.clone();
    let site = wordpress("a", move |q, _| {
        if q.is("POST /wp-json/wp/v2/posts") {
            seen.lock().unwrap().push(q.json());
            Some(Reply::Drop)
        } else {
            None
        }
    });
    let id = draft(root, &[1]);
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "pending");
    assert_eq!(kept.lock().unwrap().len(), 1);
    for _ in 0..3 {
        assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "pending");
    }
    assert_eq!(kept.lock().unwrap().len(), 1);
    assert_eq!(site.posts().len(), 1);
    assert_eq!(site.uploads(), 1);
    assert_eq!(status(root, &id).unwrap()["pending"], true);
}

#[test]
fn a_partial_article_response_is_not_posted_again() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let site = wordpress("a", |q, _| {
        q.is("POST /wp-json/wp/v2/posts").then_some(Reply::Partial(
            "HTTP/1.1 201 Created\r\nContent-Type: application/json\r\nContent-Length: 90\r\n\r\n{\"id\":42,\"status\":\"publish\"",
        ))
    });
    let id = draft(root, &[1]);
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "pending");
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "pending");
    assert_eq!(site.posts().len(), 1);
    assert_eq!(site.uploads(), 1);
}

#[test]
fn a_timed_out_article_write_stays_pending_and_is_not_posted_again() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let site = wordpress("a", |q, _| q.is("POST /wp-json/wp/v2/posts").then_some(Reply::Hang));
    let id = draft(root, &[1]);
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "pending");
    let seen = site.total();
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "pending");
    assert_eq!(site.total(), seen);
    assert_eq!(site.posts().len(), 1);
    assert_eq!(site.uploads(), 1);
    assert_eq!(status(root, &id).unwrap()["pending"], true);
}

#[test]
fn a_timeout_before_any_write_can_be_retried_without_duplicating() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let site = wordpress("a", |q, nth| {
        (q.is("GET /wp-json/wp/v2/users/me") && nth == 0).then_some(Reply::Hang)
    });
    let id = draft(root, &[1]);
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "network");
    assert_eq!(site.uploads(), 0);
    assert!(site.posts().is_empty());
    assert_eq!(status(root, &id).unwrap()["pending"], false);
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap()["post"], 42);
    assert_eq!(site.uploads(), 1);
    assert_eq!(site.posts().len(), 1);
}

#[test]
fn an_update_whose_response_vanishes_is_not_posted_again() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let remote = post();
    let item = remote.clone();
    let kept = Arc::new(Mutex::new(0usize));
    let seen = kept.clone();
    let site = wordpress("a", move |q, _| {
        if q.is("GET /wp-json/wp/v2/posts/42?") {
            return Some(Reply::Json(item.clone()));
        }
        if q.is("POST /wp-json/wp/v2/posts/42") {
            *seen.lock().unwrap() += 1;
            return Some(Reply::Drop);
        }
        None
    });
    let id = draft(root, &[]);
    let s = State { post: 42, version: version(&remote).unwrap(), ..Default::default() };
    write_state(&root.join(format!("{id}.remote")), &s).unwrap();
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "pending");
    assert_eq!(*kept.lock().unwrap(), 1);
    assert_eq!(publish(root, reopened(root, &id, &site.settings)).unwrap_err(), "pending");
    assert_eq!(*kept.lock().unwrap(), 1);
    assert_eq!(site.count("POST /wp-json/wp/v2/posts/42 "), 1);
}

fn check_ftp_retry(fault: FtpFault) {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let site = wordpress("a", |_, _| None);
    let ftp = Ftp::start(fault);
    let j = ftp_job(root, &site, &ftp, None);
    let id = j.id.clone();
    let expected = STANDARD.decode(png(1).split_once(',').unwrap().1).unwrap();
    let check = || {
        let seen = ftp.log.lock().unwrap();
        assert_eq!(seen.completed.len(), 1);
        let (name, bytes) = &seen.completed[0];
        assert_eq!(bytes, &expected);
        let mut commands = vec![format!("STOR {name}")];
        if let FtpFault::HangAfterStor { .. } = fault {
            commands.extend([format!("DELE {name}"), "QUIT".into()]);
        }
        assert_eq!(seen.commands, commands);
        if matches!(fault, FtpFault::HangAfterStor { allow_delete: true }) {
            assert!(seen.files.is_empty());
        } else {
            assert_eq!(seen.files.len(), 1);
            assert_eq!(seen.files.get(name), Some(&expected));
        }
        assert!(site.posts().is_empty());
    };
    assert_eq!(publish(root, j).unwrap_err(), "uncertain");
    check();
    for _ in 0..3 {
        assert_eq!(publish(root, ftp_job(root, &site, &ftp, Some(&id))).unwrap_err(), "uncertain");
        check();
    }
}

#[test]
fn an_ftp_upload_stored_without_confirmation_is_never_sent_again() {
    check_ftp_retry(FtpFault::DropAfterStor);
}

#[test]
fn a_timed_out_ftp_upload_is_never_sent_again() {
    check_ftp_retry(FtpFault::HangAfterStor { allow_delete: false });
}

#[test]
fn a_timed_out_ftp_upload_is_never_sent_again_after_cleanup() {
    check_ftp_retry(FtpFault::HangAfterStor { allow_delete: true });
}
