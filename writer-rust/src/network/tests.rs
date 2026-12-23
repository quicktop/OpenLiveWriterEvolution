use super::*;
use std::io::{BufRead, BufReader, Write};
use std::net::TcpListener;
use std::thread;
pub(super) fn request(server: &TcpListener) -> (TcpStream, String, Vec<u8>) {
    let (mut s, _) = server.accept().unwrap();
    s.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    let mut r = BufReader::new(&mut s);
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
            length = v.trim().parse().unwrap()
        }
    }
    let mut body = vec![0; length];
    r.read_exact(&mut body).unwrap();
    (s, first, body)
}
pub(super) fn respond(mut s: TcpStream, value: Value) {
    let text = value.to_string();
    write!(s,"HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Type: application/json\r\nContent-Length: {}\r\n\r\n{}",text.len(),text).unwrap()
}
pub(super) fn job(root: &Path, server: &TcpListener) -> Job {
    let data="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let parts = vec![
        "<!--more-->\r\n<img src=\"".to_owned(),
        data.into(),
        "\"><img src=\"".into(),
        data.into(),
        "\">".into(),
    ];
    let draft = store::save(
        root,
        store::Draft {
            id: String::new(),
            title: "測試".into(),
            html: parts.concat(),
            revision: 0,
            updated: 0,
        },
    )
    .unwrap();
    Job {
        id: draft.id,
        revision: 1,
        live: true,
        preserve_date: false,
        expected_status: None,
        kind: None,
        featured_image: None,
        featured_source: None,
        parts,
        account_id: None,
        settings: settings(server),
        options: None,
        seo: Value::Null,
    }
}
pub(super) fn settings(server: &TcpListener) -> Value {
    json!({
        "site": format!("http://{}/", server.local_addr().unwrap()),
        "user": "writer",
        "password": "test",
        "route": "wp",
        "host": "127.0.0.1",
        "port": 21,
        "login": "local",
        "secret": "test",
        "folder": "images",
        "public": "https://cdn.example/images/"
    })
}
pub(super) fn post() -> Value {
    json!({"id":42,"status":"publish","modified_gmt":"2026-01-01T00:00:00","title":{"raw":"測試"},"content":{"raw":"content"}})
}
#[test]
fn preserve_publication_date_uses_checked_remote_time() {
    for (status, date, expected) in [
        ("publish", "2020-01-01T16:15:23", "publish"),
        ("draft", "2020-01-01T16:15:23", "publish"),
        ("future", "2999-01-01T16:15:23", "future"),
        ("publish", "2999-01-01T16:15:23", "downgrade"),
        ("draft", "", ""),
    ] {
        let dir = tempfile::tempdir().unwrap();
        let root = dir.path();
        let srv = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut j = job(root, &srv);
        j.parts = vec![j.parts.concat()];
        j.preserve_date = true;
        j.options = Some(serde_json::from_value(json!({"date":"2099-05-01T00:00:00"})).unwrap());
        let mut remote = post();
        remote["status"] = json!(status);
        if !date.is_empty() { remote["date_gmt"] = json!(date); }
        let state = State { post:42, version:version(&remote).unwrap(), ..Default::default() };
        write_state(&root.join(format!("{}.remote", j.id)), &state).unwrap();
        let t = thread::spawn(move || {
            let (s, _, _) = request(&srv);
            respond(s, remote.clone());
            if date.is_empty() || expected == "downgrade" { return; }
            let (s, route, bytes) = request(&srv);
            assert!(route.starts_with("POST /wp-json/wp/v2/posts/42 "));
            let body: Value = serde_json::from_slice(&bytes).unwrap();
            assert_eq!(body["date_gmt"], date);
            assert_eq!(body["status"], expected);
            remote["status"] = json!(expected);
            respond(s, remote);
        });
        let result = publish(root, j);
        t.join().unwrap();
        if date.is_empty() { assert_eq!(result.unwrap_err(), "preserve_date"); }
        else if expected == "downgrade" { assert_eq!(result.unwrap_err(), expected); }
        else { assert_eq!(result.unwrap()["requestedDate"], date); }
    }
}

/// (remote status, remote date, options, keep date, resulting status)
fn linked_cases() -> Vec<(&'static str, &'static str, Value, bool, &'static str)> {
    const FUTURE: &str = "2999-01-01T16:15:23";
    const PAST: &str = "2020-01-01T16:15:23";
    vec![
        ("future", FUTURE, Value::Null, true, "future"),
        ("future", FUTURE, Value::Null, false, "future"),
        ("draft", FUTURE, Value::Null, false, "future"),
        ("draft", PAST, Value::Null, false, "publish"),
        ("future", FUTURE, json!({"date":""}), false, "publish"),
        ("future", FUTURE, json!({"date":PAST}), false, "publish"),
        ("private", PAST, Value::Null, false, "private"),
        ("private", PAST, Value::Null, true, "private"),
        ("private", PAST, json!({"visibility":"public"}), false, "publish"),
        ("publish", PAST, Value::Null, false, "publish"),
    ]
}
pub(super) fn linked_job(root: &Path, srv: &TcpListener, status: &str, date: &str) -> (Job, Value) {
    let mut j = job(root, srv);
    j.parts = vec![j.parts.concat()];
    let mut remote = post();
    remote["status"] = json!(status);
    remote["date_gmt"] = json!(date);
    let state = State { post:42, version:version(&remote).unwrap(), ..Default::default() };
    write_state(&root.join(format!("{}.remote", j.id)), &state).unwrap();
    (j, remote)
}
#[test]
fn review_and_write_agree_and_keep_untouched_schedule_and_privacy() {
    for (status, date, options, keep, expected) in linked_cases() {
        let dir = tempfile::tempdir().unwrap();
        let srv = TcpListener::bind("127.0.0.1:0").unwrap();
        let (mut j, mut remote) = linked_job(dir.path(), &srv, status, date);
        j.preserve_date = keep;
        j.options = serde_json::from_value(options.clone()).unwrap();
        j.expected_status = Some(expected.into());
        let mut review = job(dir.path(), &srv);
        review.id = j.id.clone();
        review.parts = j.parts.clone();
        review.preserve_date = keep;
        review.options = serde_json::from_value(options.clone()).unwrap();
        let t = thread::spawn(move || {
            for _ in 0..2 {
                let (s, r, _) = request(&srv);
                assert!(r.starts_with("GET /wp-json/wp/v2/posts/42?context=edit "));
                respond(s, remote.clone());
            }
            let (s, _, bytes) = request(&srv);
            let body: Value = serde_json::from_slice(&bytes).unwrap();
            remote["status"] = body["status"].clone();
            respond(s, remote);
            body
        });
        let record = dir.path().join(format!("{}.remote", j.id));
        let before = std::fs::read(&record).unwrap();
        assert_eq!(estimate::estimate(dir.path(), review).unwrap()["status"], expected, "{status} {date} {options} {keep}");
        assert_eq!(std::fs::read(&record).unwrap(), before);
        publish(dir.path(), j).unwrap();
        let body = t.join().unwrap();
        assert_eq!(body["status"], expected, "{status} {date} {options} {keep}");
        // An untouched date is judged but never written back.
        assert_eq!(body.get("date_gmt").is_some(), keep || options.get("date").is_some());
    }
}

#[test]
fn a_status_other_than_the_confirmed_one_stops_before_any_write() {
    let dir = tempfile::tempdir().unwrap();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    // Confirmed as scheduled, but the kept date is already in the past.
    let (mut j, remote) = linked_job(dir.path(), &srv, "future", "2020-01-01T16:15:23");
    let id = j.id.clone();
    j.preserve_date = true;
    j.expected_status = Some("future".into());
    j.options = Some(serde_json::from_value(json!({"tags":["never created"]})).unwrap());
    let t = thread::spawn(move || {
        let (s, _, _) = request(&srv);
        respond(s, remote);
        srv
    });
    assert_eq!(publish(dir.path(), j).unwrap_err(), "status_changed");
    let srv = t.join().unwrap();
    srv.set_nonblocking(true).unwrap();
    assert_eq!(srv.accept().unwrap_err().kind(), io::ErrorKind::WouldBlock);
    assert_eq!(status(dir.path(), &id).unwrap()["pending"], false);
}
#[test]
fn review_reports_remote_changes_and_lost_schedule_response_can_be_matched() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let (j, remote) = linked_job(root, &srv, "future", "2999-01-01T16:15:23");
    let id = j.id.clone();
    let c = resolve(root, None, j.settings.clone()).unwrap();
    let again = || {
        let mut next = job(root, &srv);
        next.id = id.clone();
        next.parts = j.parts.clone();
        next
    };
    let (review, retry, late_review) = (again(), again(), again());
    let t = thread::spawn(move || {
        let mut changed = remote.clone();
        changed["title"]["raw"] = json!("changed on the site");
        let (s, _, _) = request(&srv);
        respond(s, changed);
        let (s, _, _) = request(&srv);
        respond(s, remote.clone());
        // WordPress stores the update, but the response is lost.
        let (s, r, b) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/posts/42 "));
        drop(s);
        let sent: Value = serde_json::from_slice(&b).unwrap();
        let mut stored = remote;
        stored["title"]["raw"] = sent["title"].clone();
        stored["content"]["raw"] = sent["content"].clone();
        stored["modified_gmt"] = json!("2026-01-02T00:00:00");
        // No second POST: the next request is the read-only match.
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/posts/42?"), "{r}");
        respond(s, stored);
    });
    assert_eq!(estimate::estimate(root, review).unwrap_err(), "conflict");
    assert_eq!(publish(root, j).unwrap_err(), "pending");
    assert_eq!(publish(root, retry).unwrap_err(), "pending");
    assert_eq!(estimate::estimate(root, late_review).unwrap_err(), "pending");
    let matched = sync::reconcile_pending_with(root, &c, 42, &id).unwrap();
    assert_eq!((&matched["linked"], &matched["status"]), (&json!(true), &json!("future")));
    t.join().unwrap();
}

#[test]
fn uploads_once_preserves_markup_and_checks_remote_changes() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let j = job(root, &srv);
    let mut next = job(root, &srv);
    next.id = j.id.clone();
    let t = thread::spawn(move || {
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/users/me"));
        respond(s, json!({"id":1}));
        let (s, r, b) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/media "));
        assert!(b.starts_with(b"\x89PNG"));
        respond(s, json!({"source_url":"https://cdn.example/one.png"}));
        let (s, r, b) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/posts "));
        let body: Value = serde_json::from_slice(&b).unwrap();
        assert_eq!(body["content"],"<!--more-->\r\n<img src=\"https://cdn.example/one.png\"><img src=\"https://cdn.example/one.png\">");
        assert_eq!(body["status"], "publish");
        respond(s, post());
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/posts/42?"));
        let mut changed = post();
        changed["title"]["raw"] = json!("changed");
        respond(s, changed);
    });
    assert_eq!(publish(root, j).unwrap()["post"], 42);
    assert_eq!(publish(root, next).unwrap_err(), "conflict");
    t.join().unwrap();
}
/// Minimal FTP server for `transfer::upload`: accepts any folder, has no files,
/// records every command and the stored bytes. Unknown commands get `502`.
pub(super) fn lenient_ftp(ftp: TcpListener) -> (Vec<String>, Vec<(String, Vec<u8>)>) {
    let (mut ctrl, _) = ftp.accept().unwrap();
    ctrl.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
    write!(ctrl, "220 ready\r\n").unwrap();
    let (mut log, mut stored, mut data) = (vec![], vec![], None::<TcpListener>);
    for line in BufReader::new(ctrl.try_clone().unwrap()).lines() {
        let Ok(l) = line else { break };
        let (cmd, arg) = l.split_once(' ').unwrap_or((l.as_str(), ""));
        let cmd = cmd.to_ascii_uppercase();
        log.push(if cmd == "PASS" { "PASS".to_owned() } else { l.clone() });
        let reply = match cmd.as_str() {
            "USER" => "331 password".to_owned(),
            "PASS" => "230 OK".into(),
            "CWD" => "250 OK".into(),
            "TYPE" => "200 binary".into(),
            "MKD" => format!("257 \"{arg}\""),
            "SIZE" => stored.iter().find(|(name, _)| name == arg).map(|(_, bytes): &(String, Vec<u8>)| format!("213 {}",bytes.len())).unwrap_or_else(||"550 missing".into()),
            "PASV" => {
                let l = TcpListener::bind("127.0.0.1:0").unwrap();
                let p = l.local_addr().unwrap().port();
                data = Some(l);
                format!("227 Passive (127,0,0,1,{},{})", p / 256, p % 256)
            }
            "NLST" | "LIST" => {
                write!(ctrl, "150 list\r\n").unwrap();
                drop(data.take().unwrap().accept().unwrap());
                "226 done".into()
            }
            "STOR" => {
                write!(ctrl, "150 send\r\n").unwrap();
                let mut bytes = vec![];
                let (mut d, _) = data.take().unwrap().accept().unwrap();
                d.read_to_end(&mut bytes).unwrap();
                stored.push((arg.to_owned(), bytes));
                "226 OK".into()
            }
            "QUIT" => {
                write!(ctrl, "221 bye\r\n").unwrap();
                break;
            }
            _ => "502 not implemented".into(),
        };
        write!(ctrl, "{reply}\r\n").unwrap();
    }
    (log, stored)
}
#[test]
fn ftp_bytes_and_lost_response_block_retries() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let ftp = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut j = job(root, &srv);
    j.settings["route"] = json!("ftp");
    j.settings["port"] = json!(ftp.local_addr().unwrap().port());
    j.live = false;
    let mut retry = job(root, &srv);
    retry.id = j.id.clone();
    let expected = image(&j.parts[1]).unwrap().2;
    let t = thread::spawn(move || {
        let (s, _, _) = request(&srv);
        respond(s, json!({"id":1}));
        let (log, stored) = lenient_ftp(ftp);
        assert_eq!(stored.len(), 1, "{log:?}");
        assert_eq!(stored[0].1, expected);
        let name = stored[0].0.rsplit('/').next().unwrap().to_owned();
        assert!(name.starts_with("writer-") && name.ends_with("-01.png"), "{name}");
        let (_s, r, b) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/posts "));
        let body: Value = serde_json::from_slice(&b).unwrap();
        assert_eq!(body["status"], "draft");
        assert!(body["content"]
            .as_str()
            .unwrap()
            .contains(&format!("https://cdn.example/images/{name}")));
        // Original contract: no advanced fields unless the job asked for them.
        assert_eq!(body.as_object().unwrap().len(), 3);
    });
    assert_eq!(publish(root, j).unwrap_err(), "pending");
    t.join().unwrap();
    assert_eq!(publish(root, retry).unwrap_err(), "pending");
    assert!(store::list(root).unwrap().drafts[0]
        .html
        .contains("data:image/png"));
}
#[test]
fn rejects_unsafe_urls_and_formats() {
    for s in [
        "http://example.org",
        "https://u:p@example.org",
        "file:///x",
        "https://example.org/?token=x",
    ] {
        assert!(endpoint(s).is_err())
    }
    assert!(image("data:image/svg+xml;base64,AA==").is_err());
    assert!(image("data:image/png;base64,AA==").is_err());
    // AVIF: accepted only with an ISO-BMFF `ftyp` box naming avif/avis.
    let avif = b"\0\0\0\x1cftypavif\0\0\0\0avifmif1miaf\0\0\0\0";
    let (ext, mime, _) = image(&format!("data:image/avif;base64,{}", STANDARD.encode(avif))).unwrap();
    assert_eq!((ext, mime), ("avif", "image/avif"));
    let compat = b"\0\0\0\x18ftypmif1\0\0\0\0mif1avis";
    assert!(image(&format!("data:image/avif;base64,{}", STANDARD.encode(compat))).is_ok());
    let heic = b"\0\0\0\x18ftypheic\0\0\0\0mif1heic";
    assert!(image(&format!("data:image/avif;base64,{}", STANDARD.encode(heic))).is_err());
    assert!(image(&format!("data:image/png;base64,{}", STANDARD.encode(avif))).is_err());
}
#[test]
fn upload_names_use_slug_date_and_index() {
    assert_eq!(file_name("My First Post!", "20261215", 3, "png"), "my-first-post-20261215-03.png");
    assert_eq!(file_name("測試", "20261215", 1, "avif"), "writer-20261215-01.avif");
    assert_eq!(file_name("--Ünïcode / slug--", "20261215", 12, "jpg"), "n-code-slug-20261215-12.jpg");
    let long = "a".repeat(300);
    assert!(file_name(&long, "20261215", 1, "gif").len() <= 60 + 16);
}

#[test]
fn updating_remote_draft_uses_same_id_and_cached_media() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut first = job(root, &srv);
    first.live = false;
    let mut next = job(root, &srv);
    next.id = first.id.clone();
    let thread = thread::spawn(move || {
        let (s, _, _) = request(&srv);
        respond(s, json!({"id":1}));
        let (s, _, _) = request(&srv);
        respond(s, json!({"source_url":"https://cdn.example/image.png"}));
        let mut draft = post();
        draft["status"] = json!("draft");
        let (s, _, _) = request(&srv);
        respond(s, draft.clone());
        for _ in 0..2 {
            let (s, r, _) = request(&srv);
            assert!(r.starts_with("GET /wp-json/wp/v2/posts/42?"));
            respond(s, draft.clone());
        }
        let (s, r, b) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/posts/42 "));
        let body: Value = serde_json::from_slice(&b).unwrap();
        assert_eq!(body["status"], "publish");
        respond(s, post());
    });
    assert_eq!(publish(root, first).unwrap()["status"], "draft");
    assert_eq!(publish(root, next).unwrap()["status"], "publish");
    thread.join().unwrap();
}

/// Accept one FTP control connection and answer only read-only commands.
/// Any write command (STOR, MKD, DELE, ...) or data transfer fails the test.
fn read_only_ftp(ftp: TcpListener) -> Vec<String> {
    let (mut ctrl, _) = ftp.accept().unwrap();
    ctrl.set_read_timeout(Some(Duration::from_secs(5))).unwrap();
    write!(ctrl, "220 ready\r\n").unwrap();
    let mut seen = vec![];
    for line in BufReader::new(ctrl.try_clone().unwrap()).lines() {
        let l = line.unwrap();
        let cmd = l.split_whitespace().next().unwrap().to_owned();
        seen.push(cmd.clone());
        match cmd.as_str() {
            "USER" => write!(ctrl, "331 password\r\n").unwrap(),
            "PASS" => write!(ctrl, "230 OK\r\n").unwrap(),
            "CWD" => write!(ctrl, "250 OK\r\n").unwrap(),
            "PWD" => write!(ctrl, "257 \"/images\"\r\n").unwrap(),
            "QUIT" => {
                write!(ctrl, "221 bye\r\n").unwrap();
                break;
            }
            other => panic!("connection test sent {other}"),
        }
    }
    seen
}
pub(super) fn me() -> Value {
    json!({"id":1,"name":"Writer","capabilities":{"edit_posts":true,"upload_files":true}})
}
#[test]
fn connection_test_is_read_only_for_wordpress() {
    let dir = tempfile::tempdir().unwrap();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let raw = settings(&srv);
    let t = thread::spawn(move || {
        let (s, r, b) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/users/me?context=edit "));
        assert!(b.is_empty());
        respond(s, me());
    });
    let ok = probe(dir.path(), None, raw).unwrap();
    t.join().unwrap();
    assert_eq!(ok["user"], "Writer");
    assert_eq!(ok["ftp"], false);
    assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0);
}
#[test]
fn connection_test_logs_into_ftp_without_writing() {
    let dir = tempfile::tempdir().unwrap();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let ftp = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut raw = settings(&srv);
    raw["route"] = json!("ftp");
    raw["port"] = json!(ftp.local_addr().unwrap().port());
    let t = thread::spawn(move || {
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/users/me?context=edit "));
        respond(s, me());
        read_only_ftp(ftp)
    });
    assert_eq!(probe(dir.path(), None, raw).unwrap()["ftp"], true);
    assert_eq!(t.join().unwrap(), ["USER", "PASS", "CWD", "PWD", "QUIT"]);
}
#[test]
fn connection_test_reports_auth_and_settings_errors() {
    let dir = tempfile::tempdir().unwrap();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut raw = settings(&srv);
    raw["password"] = json!("");
    assert_eq!(
        probe(dir.path(), None, raw.clone()).unwrap_err(),
        "settings"
    );
    raw["password"] = json!("test");
    raw["route"] = json!("ftps");
    raw["public"] = json!("http://cdn.example/");
    assert_eq!(probe(dir.path(), None, raw.clone()).unwrap_err(), "url");
    raw["route"] = json!("wp");
    let t = thread::spawn(move || {
        let (mut s, _, _) = request(&srv);
        write!(
            s,
            "HTTP/1.1 401 Unauthorized\r\nConnection: close\r\nContent-Length: 0\r\n\r\n"
        )
        .unwrap();
        let (s, _, _) = request(&srv);
        respond(s, json!({"id":1,"capabilities":{"edit_posts":false}}));
    });
    assert_eq!(probe(dir.path(), None, raw.clone()).unwrap_err(), "auth");
    assert_eq!(probe(dir.path(), None, raw).unwrap_err(), "auth");
    t.join().unwrap();
}
#[test]
fn unknown_account_fails_before_any_network_request() {
    let dir = tempfile::tempdir().unwrap();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    srv.set_nonblocking(true).unwrap();
    let mut raw = settings(&srv);
    raw["password"] = json!("");
    let id = uuid::Uuid::new_v4().to_string();
    assert!(probe(dir.path(), Some(&id), raw.clone()).is_err());
    let mut j = job(dir.path(), &srv);
    j.settings = raw;
    j.account_id = Some(id);
    assert!(publish(dir.path(), j).is_err());
    assert_eq!(srv.accept().unwrap_err().kind(), io::ErrorKind::WouldBlock);
}
#[test]
fn connection_test_keeps_pending_publish_blocked() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let draft = store::save(
        root,
        store::Draft {
            id: String::new(),
            title: "測試".into(),
            html: "<p>x</p>".into(),
            revision: 0,
            updated: 0,
        },
    )
    .unwrap();
    let mut j = job(root, &srv);
    j.id = draft.id.clone();
    j.revision = draft.revision;
    j.parts = vec![draft.html.clone()];
    let mut retry = job(root, &srv);
    retry.id = draft.id.clone();
    retry.revision = draft.revision;
    retry.parts = j.parts.clone();
    let raw = j.settings.clone();
    let t = thread::spawn(move || {
        let (s, _, _) = request(&srv);
        respond(s, json!({"id":1}));
        // Drop the post response: outcome unknown.
        let (_s, r, _) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/posts "));
        drop(_s);
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/users/me"));
        respond(s, me());
    });
    assert_eq!(publish(root, j).unwrap_err(), "pending");
    let before = std::fs::read(root.join(format!("{}.remote", draft.id))).unwrap();
    assert!(probe(root, None, raw).is_ok());
    t.join().unwrap();
    assert_eq!(
        std::fs::read(root.join(format!("{}.remote", draft.id))).unwrap(),
        before
    );
    assert_eq!(status(root, &draft.id).unwrap()["pending"], true);
    assert_eq!(publish(root, retry).unwrap_err(), "pending");
    assert_eq!(
        store::read(&root.join(format!("{}.json", draft.id)))
            .unwrap()
            .html,
        "<p>x</p>"
    );
}
#[test]
fn attachment_parts_upload_file_bytes_and_keep_the_draft_relative() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let data = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
    let rel = crate::attachments::write(root, data).unwrap();
    assert!(rel.starts_with("attachments/") && rel.ends_with(".png"));
    let parts = vec![
        "<p>a</p><img alt=\"x\" src=\"".to_owned(),
        rel.clone(),
        "\"><img src=\"".into(),
        data.into(),
        "\">".into(),
    ];
    let draft = store::save(
        root,
        store::Draft {
            id: String::new(),
            title: "Hello World".into(),
            html: parts.concat(),
            revision: 0,
            updated: 0,
        },
    )
    .unwrap();
    let html = draft.html.clone();
    let j = Job {
        id: draft.id.clone(),
        revision: draft.revision,
        live: true,
        preserve_date: false,
        expected_status: None,
        kind: None,
        featured_image: None,
        featured_source: None,
        settings: settings(&srv),
        account_id: None,
        parts,
        options: None,
        seo: json!({}),
    };
    let t = thread::spawn(move || {
        let (s, _, _) = request(&srv);
        respond(s, json!({"id":1}));
        // Same bytes as a relative attachment and as a data URL: one upload.
        let (s, r, b) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/media "));
        assert!(b.starts_with(b"\x89PNG"));
        respond(s, json!({"source_url":"https://cdn.example/hello.png"}));
        let (s, r, b) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/posts "));
        let body: Value = serde_json::from_slice(&b).unwrap();
        assert_eq!(
            body["content"],
            "<p>a</p><img alt=\"x\" src=\"https://cdn.example/hello.png\"><img src=\"https://cdn.example/hello.png\">"
        );
        respond(s, post());
    });
    let seen = std::sync::Mutex::new(vec![]);
    let out = publish_with(root, j, &|p| seen.lock().unwrap().push(p)).unwrap();
    t.join().unwrap();
    assert_eq!(out["images"], 2);
    let stages: Vec<String> = seen
        .into_inner()
        .unwrap()
        .iter()
        .map(|p| format!("{}:{}/{}", p["stage"].as_str().unwrap(), p["done"], p["total"]))
        .collect();
    assert_eq!(stages, ["check:0/2", "terms:0/2", "image:0/2", "image:1/2", "image:2/2", "post:2/2"]);
    // The local draft keeps its relative path; nothing about it changed.
    assert_eq!(store::read(&root.join(format!("{}.json", draft.id))).unwrap().html, html);
}
#[test]
fn bad_attachment_paths_stop_before_any_upload() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    for bad in ["attachments/../x.png", "attachments/C:/a.png", &format!("attachments/{}.png", "0".repeat(64))] {
        assert!(part_image(root, bad).is_err(), "{bad}");
    }
}

#[test]
fn custom_type_create_and_update_reuse_the_article_media_id() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut first = job(root, &srv);
    let mut second = job(root, &srv);
    first.kind = Some("book".into());
    first.featured_image = Some(0);
    second.id = first.id.clone();
    second.featured_image = Some(1);
    let t = thread::spawn(move || {
        let mut remote = post();
        remote["type"] = json!("book");
        remote["link"] = json!("https://example.invalid/books/example/");
        let kind = json!({"slug":"book","rest_base":"books","rest_namespace":"wp/v2"});
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/types/book?"));
        respond(s, kind.clone());
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/users/me?"));
        respond(s, json!({"id":1}));
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/media "));
        respond(s, json!({"id":77,"source_url":"https://example.invalid/media/a.png"}));
        let (s, r, b) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/books "));
        assert_eq!(serde_json::from_slice::<Value>(&b).unwrap()["featured_media"], 77);
        respond(s, remote.clone());

        let (s, r, _) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/types/book?"));
        respond(s, kind);
        for _ in 0..2 {
            let (s, r, _) = request(&srv);
            assert!(r.starts_with("GET /wp-json/wp/v2/books/42?"));
            respond(s, remote.clone());
        }
        let (s, r, b) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/books/42 "));
        assert_eq!(serde_json::from_slice::<Value>(&b).unwrap()["featured_media"], 77);
        respond(s, remote);
    });
    let id = first.id.clone();
    assert_eq!(publish(root, first).unwrap()["post"], 42);
    assert_eq!(publish(root, second).unwrap()["post"], 42);
    assert_eq!(status(root, &id).unwrap()["kind"], "book");
    assert_eq!(status(root, &id).unwrap()["link"], "https://example.invalid/books/example/");
    t.join().unwrap();
}

#[test]
fn pending_get_compares_the_submitted_payload_even_after_local_edits() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let j = job(root, &srv);
    let id = j.id.clone();
    let c = resolve(root, None, j.settings.clone()).unwrap();
    let t = thread::spawn(move || {
        let (s, _, _) = request(&srv);
        respond(s, json!({"id":1}));
        let (s, _, _) = request(&srv);
        respond(s, json!({"source_url":"https://example.invalid/media/a.png"}));
        let (s, r, b) = request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/posts "));
        drop(s);
        let sent: Value = serde_json::from_slice(&b).unwrap();
        let mut item = post();
        item["title"]["raw"] = sent["title"].clone();
        item["content"]["raw"] = sent["content"].clone();
        item["status"] = json!("draft");
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/posts/42?"));
        respond(s, item.clone());
        item["status"] = sent["status"].clone();
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/posts/42?"));
        respond(s, item);
    });
    assert_eq!(publish(root, j).unwrap_err(), "pending");
    let mut draft = store::load(root, &id).unwrap();
    draft.title = "Edited locally after the send".into();
    store::save(root, draft).unwrap();
    assert_eq!(sync::reconcile_pending_with(root, &c, 42, &id).unwrap()["linked"], false);
    assert!(state(root, &id).unwrap().pending);
    assert_eq!(sync::reconcile_pending_with(root, &c, 42, &id).unwrap()["linked"], true);
    assert!(!state(root, &id).unwrap().pending);
    assert_eq!(store::load(root, &id).unwrap().title, "Edited locally after the send");
    t.join().unwrap();
}

#[test]
fn merge_requires_the_reviewed_version_and_only_saves_locally() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let j = job(root, &srv);
    let c = resolve(root, None, j.settings).unwrap();
    let id = j.id;
    let original = State {
        site: validate(&c).unwrap().to_string(),
        post: 42,
        version: "old baseline".into(),
        ..Default::default()
    };
    write_state(&root.join(format!("{id}.remote")), &original).unwrap();
    let t = thread::spawn(move || {
        for title in ["First remote version", "Second remote version", "Second remote version", "Second remote version"] {
            let (s, r, _) = request(&srv);
            assert!(r.starts_with("GET /wp-json/wp/v2/posts/42?"));
            let mut item = post();
            item["title"]["raw"] = json!(title);
            respond(s, item);
        }
    });
    let view = merge_with(root, &c, &id, j.revision, None).unwrap();
    let edit = |view: &Value| MergeEdit {
        expect: view["expect"].as_str().unwrap().into(),
        title: "Merged title".into(),
        html: "<p>Merged content</p>".into(),
    };
    assert_eq!(merge_with(root, &c, &id, j.revision, Some(edit(&view))).unwrap_err(), "conflict");
    assert_eq!(store::load(root, &id).unwrap().revision, j.revision);
    assert_eq!(state(root, &id).unwrap().version, "old baseline");
    let view = merge_with(root, &c, &id, j.revision, None).unwrap();
    let saved = merge_with(root, &c, &id, j.revision, Some(edit(&view))).unwrap();
    assert_eq!(saved["id"], id);
    assert_eq!(saved["revision"], j.revision + 1);
    assert_eq!(store::load(root, &id).unwrap().title, "Merged title");
    assert_eq!(state(root, &id).unwrap().version, view["expect"].as_str().unwrap());
    t.join().unwrap();
}

#[test]
fn merge_refuses_a_draft_saved_after_the_dialog_opened() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let j = job(root, &srv);
    let c = resolve(root, None, j.settings).unwrap();
    let id = j.id;
    let linked = State { site: validate(&c).unwrap().to_string(), post: 42, version: "old baseline".into(), ..Default::default() };
    write_state(&root.join(format!("{id}.remote")), &linked).unwrap();
    // Exactly one request: a stale save must stop before contacting the site.
    let t = thread::spawn(move || {
        let (s, r, _) = request(&srv);
        assert!(r.starts_with("GET /wp-json/wp/v2/posts/42?"));
        respond(s, post());
    });
    let view = merge_with(root, &c, &id, j.revision, None).unwrap();
    t.join().unwrap();
    let mut newer = store::load(root, &id).unwrap();
    newer.html = "<p>Typed in another window</p>".into();
    store::save(root, newer).unwrap();
    let edit = MergeEdit { expect: view["expect"].as_str().unwrap().into(), title: "Merged".into(), html: "<p>Merged</p>".into() };
    assert_eq!(merge_with(root, &c, &id, j.revision, Some(edit)).unwrap_err(), "stale");
    assert_eq!(store::load(root, &id).unwrap().html, "<p>Typed in another window</p>");
    assert_eq!(state(root, &id).unwrap().version, "old baseline");
}

#[test]
fn merge_view_names_the_uploaded_url_of_local_pictures() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let j = job(root, &srv);
    let c = resolve(root, None, j.settings).unwrap();
    let site = validate(&c).unwrap();
    let src = crate::attachments::write(root, &j.parts[1]).unwrap();
    let missing = format!("attachments/{}.png", "0".repeat(64));
    let mut draft = store::load(root, &j.id).unwrap();
    draft.html = format!("<p>attachments/ 圖</p><img src=\"{src}\"><img src=\"{missing}\">attachments/");
    let draft = store::save(root, draft).unwrap();
    let (_, _, bytes) = part_image(root, &src).unwrap();
    let linked = State {
        site: site.to_string(), post: 42,
        images: HashMap::from([(sync::image_key(&site, &c, &bytes), "https://cdn.example/a.png".into())]),
        ..Default::default()
    };
    write_state(&root.join(format!("{}.remote", j.id)), &linked).unwrap();
    let t = thread::spawn(move || {
        let (s, _, _) = request(&srv);
        respond(s, post());
    });
    let view = merge_with(root, &c, &j.id, draft.revision, None).unwrap();
    assert_eq!(view["images"], json!({ src: "https://cdn.example/a.png" }));
    t.join().unwrap();
}

#[test]
fn featured_crop_is_not_appended_to_article() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut j = job(root,&srv);
    j.featured_source = Some(crate::attachments::write(root,&j.parts[1]).unwrap());
    let t = thread::spawn(move || {
        let (s,_,_)=request(&srv);
        respond(s,json!({"id":1}));
        let (s,r,_)=request(&srv);
        assert!(r.starts_with("POST /wp-json/wp/v2/media "));
        respond(s,json!({"id":88,"source_url":"https://example.invalid/a.png"}));
        let (s,_,b)=request(&srv);
        let payload:Value=serde_json::from_slice(&b).unwrap();
        assert_eq!(payload["featured_media"],88);
        assert_eq!(payload["content"].as_str().unwrap().matches("a.png").count(),2);
        respond(s,post());
    });
    assert_eq!(receipt::run(root,j,&|_|{}).unwrap()["post"],42);
    t.join().unwrap();
}
