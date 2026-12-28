//! Loopback-only tests for the file routes. A scripted FTP server and a tiny HTTP server run
//! on 127.0.0.1; no real host, account or password is used.
use super::*;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{BufRead, BufReader},
    net::{TcpListener, TcpStream},
    sync::{Arc, Mutex},
    thread::{self, JoinHandle},
    time::Duration,
};

const PW: &str = "loopback-transfer-pw";
const PNG: &[u8] = b"\x89PNG\r\n\x1a\n transfer test bytes";

#[derive(Clone, Copy, Default)]
struct Script {
    refuse_tls: bool,
    fail_stor: bool,
    reject_stor: bool,
}

type Files = Arc<Mutex<BTreeMap<String, Vec<u8>>>>;
struct Ftp {
    port: u16,
    log: Arc<Mutex<Vec<String>>>,
    files: Files,
    handle: JoinHandle<()>,
}

impl Ftp {
    fn start(script: Script, files: &[(&str, &[u8])], dirs: &[&str]) -> Ftp {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let log = Arc::new(Mutex::new(Vec::new()));
        let files: Files = Arc::new(Mutex::new(
            files.iter().map(|(k, v)| (k.to_string(), v.to_vec())).collect(),
        ));
        let mut dirs: BTreeSet<String> = dirs.iter().map(|d| d.to_string()).collect();
        dirs.insert("/".into());
        let (l, f) = (log.clone(), files.clone());
        let handle = thread::spawn(move || {
            let (ctrl, _) = listener.accept().unwrap();
            ctrl.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
            serve(ctrl, script, l, f, dirs);
        });
        Ftp { port, log, files, handle }
    }
    fn finish(self) -> (Vec<String>, BTreeMap<String, Vec<u8>>) {
        self.handle.join().unwrap();
        let log = self.log.lock().unwrap().clone();
        let files = self.files.lock().unwrap().clone();
        (log, files)
    }
}

fn join(cwd: &str, arg: &str) -> String {
    let p = if arg.starts_with('/') {
        arg.to_owned()
    } else if cwd == "/" {
        format!("/{arg}")
    } else {
        format!("{cwd}/{arg}")
    };
    if p.len() > 1 { p.trim_end_matches('/').to_owned() } else { p }
}

fn serve(
    mut ctrl: TcpStream,
    script: Script,
    log: Arc<Mutex<Vec<String>>>,
    files: Files,
    mut dirs: BTreeSet<String>,
) {
    write!(ctrl, "220 loopback\r\n").unwrap();
    let (mut cwd, mut user, mut data) = ("/".to_owned(), false, None::<TcpListener>);
    let reader = BufReader::new(ctrl.try_clone().unwrap());
    for line in reader.lines() {
        let Ok(line) = line else { break };
        let (cmd, arg) = line.split_once(' ').unwrap_or((line.as_str(), ""));
        let cmd = cmd.to_ascii_uppercase();
        log.lock().unwrap().push(if cmd == "PASS" { format!("PASS {}", arg.len()) } else { line.clone() });
        let reply = match cmd.as_str() {
            "AUTH" if script.refuse_tls => "500 no TLS here".to_owned(),
            "USER" => {
                user = arg == "writer";
                "331 password".into()
            }
            "PASS" if user && arg == PW => "230 ok".into(),
            "PASS" => "530 denied".into(),
            "TYPE" => "200 binary".into(),
            "CWD" => {
                let p = join(&cwd, arg);
                if dirs.contains(&p) {
                    cwd = p;
                    "250 ok".into()
                } else {
                    "550 missing".into()
                }
            }
            "MKD" => {
                dirs.insert(join(&cwd, arg));
                format!("257 \"{arg}\"")
            }
            "SIZE" => match files.lock().unwrap().get(&join(&cwd, arg)) {
                Some(b) => format!("213 {}", b.len()),
                None => "550 no such file".into(),
            },
            "PASV" => {
                let l = TcpListener::bind("127.0.0.1:0").unwrap();
                let p = l.local_addr().unwrap().port();
                data = Some(l);
                format!("227 Passive (127,0,0,1,{},{})", p / 256, p % 256)
            }
            "NLST" => {
                let l = data.take().unwrap();
                write!(ctrl, "150 list\r\n").unwrap();
                let (mut d, _) = l.accept().unwrap();
                let prefix = if cwd == "/" { "/".to_owned() } else { format!("{cwd}/") };
                for k in files.lock().unwrap().keys() {
                    if let Some(n) = k.strip_prefix(&prefix).filter(|n| !n.contains('/')) {
                        write!(d, "{n}\r\n").unwrap();
                    }
                }
                drop(d);
                "226 done".into()
            }
            "PWD" => format!("257 \"{cwd}\""),
            "RETR" => {
                let l = data.take().unwrap();
                write!(ctrl, "150 read\r\n").unwrap();
                let (mut d, _) = l.accept().unwrap();
                d.write_all(&files.lock().unwrap()[&join(&cwd,arg)]).unwrap();
                drop(d);
                "226 done".into()
            }
            "STOR" if script.reject_stor => "550 refused".into(),
            "STOR" => {
                let l = data.take().unwrap();
                write!(ctrl, "150 send\r\n").unwrap();
                let (mut d, _) = l.accept().unwrap();
                let mut bytes = Vec::new();
                d.read_to_end(&mut bytes).unwrap();
                files.lock().unwrap().insert(join(&cwd, arg), bytes);
                if script.fail_stor { "451 failed".into() } else { "226 stored".into() }
            }
            "DELE" => {
                files.lock().unwrap().remove(&join(&cwd, arg));
                "250 deleted".into()
            }
            "QUIT" => {
                write!(ctrl, "221 bye\r\n").unwrap();
                break;
            }
            _ => "502 not implemented".into(),
        };
        write!(ctrl, "{reply}\r\n").unwrap();
    }
}

/// Serves one HTTP response, returns the request line.
fn http(status: &'static str, body: Vec<u8>) -> (String, JoinHandle<String>) {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let base = format!("http://127.0.0.1:{}/img/", l.local_addr().unwrap().port());
    let h = thread::spawn(move || {
        let (mut s, _) = l.accept().unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let mut r = BufReader::new(s.try_clone().unwrap());
        let mut first = String::new();
        r.read_line(&mut first).unwrap();
        let mut head = first.clone();
        loop {
            let mut line = String::new();
            if r.read_line(&mut line).unwrap() == 0 || line == "\r\n" {
                break;
            }
            head.push_str(&line);
        }
        write!(
            s,
            "HTTP/1.1 {status}\r\nConnection: close\r\nLocation: https://elsewhere.example/\r\nContent-Length: {}\r\n\r\n",
            body.len()
        )
        .unwrap();
        s.write_all(&body).unwrap();
        head
    });
    (base, h)
}

fn ftp(route: &str, port: u16) -> Settings {
    Settings {
        route: route.into(),
        host: "127.0.0.1".into(),
        port,
        login: "writer".into(),
        secret: PW.into(),
        folder: "/www".into(),
        public: "https://cdn.example.org/img".into(),
        ..Settings::default()
    }
}

/// A bound port nobody accepts on; `untouched` proves nothing connected.
fn silent() -> TcpListener {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    l.set_nonblocking(true).unwrap();
    l
}
fn untouched(l: &TcpListener) -> bool {
    matches!(l.accept(), Err(e) if e.kind() == std::io::ErrorKind::WouldBlock)
}

#[test]
fn pins_are_normalised_and_malformed_ones_refused() {
    let b = "A".repeat(42) + "E";
    let want = format!("SHA256:{b}");
    assert_eq!(pin(Some(&want)).as_deref(), Some(want.as_str()));
    assert_eq!(pin(Some(&format!("  sha256:{b}= "))).as_deref(), Some(want.as_str()));
    assert_eq!(pin(Some(&b)).as_deref(), Some(want.as_str()));
    for bad in ["", "  ", "SHA256:", "SHA256:AAAA", "MD5:aa:bb", "aaaaaaéabc", &format!("SHA256:{}", "-".repeat(43))] {
        assert_eq!(pin(Some(bad)), None, "{bad}");
    }
    assert_eq!(pin(None), None);
}

#[test]
fn sftp_without_a_valid_pin_never_connects() {
    let l = silent();
    let port = l.local_addr().unwrap().port();
    for fp in [None, Some(String::new()), Some("SHA256:short".to_owned())] {
        let mut c = ftp("sftp", port);
        c.fingerprint = fp;
        assert_eq!(probe(&c).unwrap_err(), "hostkey");
        assert_eq!(upload(&c, "a.png", PNG).unwrap_err(), "hostkey");
    }
    assert!(untouched(&l));
}

#[test]
fn saved_key_requires_pin_and_passphrase_before_connecting() {
    let l = silent();
    let root = tempfile::tempdir().unwrap();
    let key_file = root.path().join("fixture-key");
    std::fs::write(
        &key_file,
        "-----BEGIN ENCRYPTED PRIVATE KEY-----\nAAAA\n-----END ENCRYPTED PRIVATE KEY-----\n",
    ).unwrap();
    let id = "6f1d3c2e-0b5a-4f7e-9a51-2d3c4b5a6f70";
    key::set(root.path(), id, key_file.to_str()).unwrap();
    let mut c = ftp("sftp", l.local_addr().unwrap().port());
    assert_eq!(upload_for(root.path(), Some(id), &c, "a.png", PNG), Err("hostkey"));
    c.fingerprint = Some("A".repeat(43));
    assert_eq!(upload_for(root.path(), Some(id), &c, "a.png", PNG), Err("passphrase"));
    assert!(untouched(&l));
}

#[test]
fn unsafe_input_is_refused_before_connecting() {
    let l = silent();
    let port = l.local_addr().unwrap().port();
    assert_eq!(upload(&ftp("wp", port), "a.png", PNG).unwrap_err(), "settings");
    assert_eq!(upload(&ftp("http", port), "a.png", PNG).unwrap_err(), "settings");
    for name in ["", "/abs.png", "../up.png", "a//b.png", "a\\b.png", "c:x.png", "a\r\nDELE x"] {
        assert_eq!(upload(&ftp("ftp", port), name, PNG).unwrap_err(), "settings", "{name:?}");
    }
    for public in ["", "http://cdn.example.org/", "https://u:p@cdn.example.org/", "https://cdn.example.org/?q"] {
        let mut c = ftp("ftps", port);
        c.public = public.into();
        assert_eq!(upload(&c, "a.png", PNG).unwrap_err(), "url", "{public}");
    }
    let mut c = ftp("ftp", port);
    c.login = String::new();
    assert_eq!(probe(&c).unwrap_err(), "ftp");
    c.login = "writer\r\nPASS x".into();
    assert_eq!(probe(&c).unwrap_err(), "ftp");
    let mut c = ftp("sftp", port);
    c.host = String::new();
    assert_eq!(host_key(&c).unwrap_err(), "sftp");
    assert_eq!(host_key(&ftp("ftps", port)).unwrap_err(), "settings");
    assert!(untouched(&l));
}

#[test]
fn ftp_upload_creates_folders_keeps_other_files_and_encodes_the_url() {
    let mock = Ftp::start(Script::default(), &[("/www/2026/12/my post #1.png", b"theirs")], &["/www", "/www/2026"]);
    let url = upload(&ftp("ftp", mock.port), "2026/12/my post #1.png", PNG).unwrap();
    let (log, files) = mock.finish();
    assert_eq!(url, "https://cdn.example.org/img/2026/12/my%20post%20%231_1.png");
    assert_eq!(files["/www/2026/12/my post #1.png"], b"theirs");
    assert_eq!(files["/www/2026/12/my post #1_1.png"], PNG);
    assert!(log.iter().any(|l| l == "MKD 12"));
    assert_eq!(log.iter().filter(|l| l.starts_with("STOR")).count(), 1);
    assert!(!log.iter().any(|l| l.contains(PW)), "password logged: {log:?}");
}

#[test]
fn saved_account_maps_the_actual_destination_to_the_cdn() {
    let root = tempfile::tempdir().unwrap();
    let id = "6f1d3c2e-0b5a-4f7e-9a51-2d3c4b5a6f70";
    std::fs::write(
        root.path().join("transfer-options.json"),
        serde_json::to_vec(&serde_json::json!({
            (id): {"folders": "date_post", "cdn": "https://cdn.example.invalid/media/"}
        })).unwrap(),
    ).unwrap();
    let mock = Ftp::start(Script::default(), &[], &["/www"]);
    let c = ftp("ftp", mock.port);
    let url = upload_for(root.path(), Some(id), &c, "my-post-20261215-01.png", PNG).unwrap();
    let (_, files) = mock.finish();
    assert_eq!(url, "https://cdn.example.invalid/media/2026/12/my-post/my-post-20261215-01.png");
    assert_eq!(files["/www/2026/12/my-post/my-post-20261215-01.png"], PNG);
}

#[test]
fn failed_write_is_reported_once_and_not_retried() {
    let mock = Ftp::start(Script { fail_stor: true, ..Script::default() }, &[], &["/www"]);
    assert_eq!(upload(&ftp("ftp", mock.port), "a.png", PNG).unwrap_err(), "upload");
    let (log, files) = mock.finish();
    assert_eq!(log.iter().filter(|l| l.starts_with("STOR")).count(), 1, "{log:?}");
    assert!(files.is_empty(), "partial file left behind");
}

#[test]
fn ftps_never_downgrades_to_plain_text() {
    let mock = Ftp::start(Script { refuse_tls: true, ..Script::default() }, &[], &["/www"]);
    assert_eq!(upload(&ftp("ftps", mock.port), "a.png", PNG).unwrap_err(), "tls");
    let (log, files) = mock.finish();
    assert!(!log.iter().any(|l| l.starts_with("USER") || l.starts_with("PASS")), "{log:?}");
    assert!(files.is_empty());
}

#[test]
fn probe_writes_nothing_and_reports_folder_and_login_failures() {
    let mock = Ftp::start(Script::default(), &[], &["/www"]);
    probe(&ftp("ftp", mock.port)).unwrap();
    let (log, files) = mock.finish();
    assert!(files.is_empty() && !log.iter().any(|l| l.starts_with("STOR") || l.starts_with("MKD")));

    let mock = Ftp::start(Script::default(), &[], &[]);
    assert_eq!(probe(&ftp("ftp", mock.port)).unwrap_err(), "ftp");
    mock.finish();

    let mock = Ftp::start(Script::default(), &[], &["/www"]);
    let mut c = ftp("ftp", mock.port);
    c.secret = "wrong".into();
    assert_eq!(probe(&c).unwrap_err(), "ftp");
    mock.finish();
}

#[test]
fn verification_accepts_only_the_same_bytes_without_redirects() {
    let cases: [(&str, Vec<u8>, bool); 4] = [
        ("200 OK", PNG.to_vec(), true),
        ("200 OK", b"\x89PNG\r\n\x1a\n other bytes!!!!!!!".to_vec(), false),
        ("404 Not Found", Vec::new(), false),
        ("302 Found", Vec::new(), false),
    ];
    for (status, body, ok) in cases {
        let (base, server) = http(status, body);
        let mock = Ftp::start(Script::default(), &[], &["/www"]);
        let mut c = ftp("ftp", mock.port);
        c.public = base.clone();
        c.verify = true;
        let r = upload(&c, "a b.png", PNG);
        mock.finish();
        let head = server.join().unwrap();
        assert!(head.starts_with("GET /img/a%20b.png HTTP/1.1"), "{head}");
        assert!(!head.to_ascii_lowercase().contains("authorization"), "{head}");
        if ok {
            assert_eq!(r.unwrap(), format!("{base}a%20b.png"));
        } else {
            assert_eq!(r.unwrap_err(), "verify", "{status}");
        }
    }
}

#[test]
fn sftp_stops_at_a_non_ssh_server_before_any_credential() {
    let l = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = l.local_addr().unwrap().port();
    let server = thread::spawn(move || {
        let mut seen = Vec::new();
        for _ in 0..2 {
            let (mut s, _) = l.accept().unwrap();
            s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
            let _ = s.write_all(b"220 not ssh\r\n");
            let _ = s.shutdown(std::net::Shutdown::Write);
            let _ = s.read_to_end(&mut seen);
        }
        seen
    });
    let mut c = ftp("sftp", port);
    c.fingerprint = Some(format!("SHA256:{}", "B".repeat(43)));
    assert_eq!(probe(&c).unwrap_err(), "sftp");
    assert_eq!(host_key(&c).unwrap_err(), "sftp");
    let seen = server.join().unwrap();
    assert!(!String::from_utf8_lossy(&seen).contains(PW));
}

#[test]
fn engine_failures_map_to_stable_codes() {
    let r = |error, written| Response { error: Some(error), written, ..Response::default() };
    let cases = [
        (Failure::Invalid, false, "settings"),
        (Failure::Local, false, "image"),
        (Failure::Tls, false, "tls"),
        (Failure::HostKeyUnknown, false, "hostkey"),
        (Failure::HostKeyMismatch, false, "fingerprint"),
        (Failure::Exists, false, "upload"),
        (Failure::Write, true, "upload"),
        (Failure::Verify, true, "upload"),
        (Failure::Connect, true, "upload"),
        (Failure::Connect, false, "sftp"),
        (Failure::Auth, false, "sftp"),
        (Failure::Path, false, "sftp"),
    ];
    for (e, w, code) in cases {
        assert_eq!(outcome(Protocol::Sftp, &r(e, w)).unwrap_err(), code, "{e:?}");
    }
    assert_eq!(outcome(Protocol::Ftps, &r(Failure::Auth, false)).unwrap_err(), "ftp");
    assert_eq!(outcome(Protocol::Ftps, &r(Failure::Tls, false)), Err("tls"));
    assert_eq!(outcome(Protocol::Ftps, &r(Failure::Tls, true)), Err("upload"));
    assert!(outcome(Protocol::Ftp, &Response { ok: true, ..Response::default() }).is_ok());
}

#[test]
fn article_ftp_reads_only_the_mapped_image(){
    let f=Ftp::start(Script::default(), &[("/blog/2026/cover.png",PNG)], &["/blog","/blog/2026"]);
    let mut c=ftp("ftp",f.port);
    c.folder="/blog".into();
    let p=manager::plan(&c,None,"").unwrap();
    let result=manager::download(&p,"2026/cover.png");
    let (log,_)=f.finish();
    assert!(result.unwrap().starts_with("data:image/png;"));
    assert!(log.iter().any(|s|s=="RETR cover.png"));
    assert!(!log.iter().any(|s|s.starts_with("STOR")||s.starts_with("DELE")||s.starts_with("MKD")));
}

fn ftp_marker_before_stor(failure: &str) {
    use crate::network::staging::publish_upload;

    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let server = (failure != "connect").then(|| Ftp::start(Script::default(), &[], &[]));
    let port = server.as_ref().map(|s| s.port)
        .unwrap_or_else(|| silent().local_addr().unwrap().port());
    let mut c = ftp("ftp", port);
    if failure == "login" {
        c.secret = "wrong".into();
    }
    let result = publish_upload(root, "draft", failure, PNG, false, || {
        upload_unverified_for(root, None, &c, "a.png", PNG)
    });
    if let Some(server) = server {
        let (commands, _) = server.finish();
        assert!(!commands.iter().any(|cmd| cmd.starts_with("STOR ")));
        assert_eq!(commands.iter().any(|cmd| cmd.starts_with("CWD ")), failure == "root");
    }
    assert_eq!(result, Err("ftp"));
    let healthy = Ftp::start(Script::default(), &[], &["/www"]);
    let url = publish_upload(root, "draft", failure, PNG, false, || {
        upload_unverified_for(root, None, &ftp("ftp", healthy.port), "a.png", PNG)
    }).unwrap();
    assert_eq!(url, "https://cdn.example.org/img/a.png");
    let (commands, files) = healthy.finish();
    assert_eq!(commands.iter().filter(|cmd| cmd.starts_with("STOR ")).count(), 1);
    assert_eq!(files["/www/a.png"], PNG);
}

#[test]
fn ftp_marker_connect() {
    ftp_marker_before_stor("connect");
}

#[test]
fn ftp_marker_login() {
    ftp_marker_before_stor("login");
}

#[test]
fn ftp_marker_root() {
    ftp_marker_before_stor("root");
}

#[test]
fn ftp_marker_blocks_retry_even_if_stor_fails_before_stream_is_returned() {
    use crate::network::staging::publish_upload;

    let dir = tempfile::tempdir().unwrap();
    let server = Ftp::start(Script { reject_stor: true, ..Script::default() }, &[], &["/www"]);
    let root = dir.path();
    let result = publish_upload(root, "draft", "image", PNG, false, || {
        upload_unverified_for(root, None, &ftp("ftp", server.port), "a.png", PNG)
    });
    let (commands, _) = server.finish();
    assert_eq!(commands.iter().filter(|cmd| cmd.starts_with("STOR ")).count(), 1);
    assert_eq!(result, Err("uncertain"));
    assert_eq!(publish_upload(root, "draft", "image", PNG, false, || panic!("resent")),
        Err("uncertain"));
}

#[test]
fn sftp_marker_releases_after_failed_handshake_only() {
    use crate::network::staging::publish_upload;
    let dir = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut c = ftp("sftp", listener.local_addr().unwrap().port());
    c.fingerprint = Some("A".repeat(43));
    let server = thread::spawn(move || drop(listener.accept().unwrap()));
    let result = publish_upload(dir.path(), "draft", "handshake", PNG, false, || {
        upload_unverified_for(dir.path(), None, &c, "a.png", PNG)
    });
    server.join().unwrap();
    assert_eq!(result, Err("sftp"));
    assert!(!dir.path().join("draft.handshake.staging").exists());
    for code in ["sftp", "path", "upload"] {
        assert_eq!(publish_upload(dir.path(), "draft", code, PNG, false, || Err(code)), Err("uncertain"));
        assert_eq!(publish_upload(dir.path(), "draft", code, PNG, false, || panic!("resent")), Err("uncertain"));
    }
}

#[test]
fn equivalent_file_routes_share_marker_and_cache_identity() {
    use crate::network::sync::{image_key_of, image_keys};
    let site = Url::parse("https://example.org/").unwrap();
    for (route, port) in [("ftp", 21), ("ftps", 21), ("sftp", 22)] {
        let mut c = ftp(route, 0);
        c.host = " Files.Example.org ".into();
        let first = image_key_of(&site, &c, "hash");
        let keys = image_keys(&site, &c, "hash");
        c.host = "files.example.org".into();
        c.port = port;
        assert_eq!(first, image_key_of(&site, &c, "hash"));
        assert_eq!(keys.last(), image_keys(&site, &c, "hash").last());
        c.port += 1;
        assert!(!image_keys(&site, &c, "hash").contains(&first));
        c.port = port;
        c.folder.push_str("/other");
        assert!(!image_keys(&site, &c, "hash").contains(&first));
        c.folder = ftp(route, port).folder;
        c.login.push('X');
        assert!(!image_keys(&site, &c, "hash").contains(&first));
    }
}

#[test]
fn legacy_file_keys_find_old_markers_and_cache_without_crossing_ports() {
    use crate::network::{digest, staging::marker_key, sync, State};
    let root = tempfile::tempdir().unwrap();
    let site = Url::parse("https://example.org/").unwrap();
    let mut c = ftp("sftp", 22);
    c.host = " Files.Example.org ".into();
    for host in [&c.host[..], "Files.Example.org", "files.example.org", "FILES.EXAMPLE.ORG"] {
        for port in [0, 22] {
            let old = digest(serde_json::json!([
                site.as_str(), c.route, host, port, c.login, c.folder, c.public, "hash"
            ]).to_string().as_bytes());
            let keys = sync::image_keys(&site, &c, "hash");
            let mut state = State::default();
            state.images.insert(old.clone(), "cached".into());
            assert_eq!(sync::uploaded(&state, &keys).map(String::as_str), Some("cached"));
            let marker = root.path().join(format!("draft.{old}.staging"));
            std::fs::write(&marker, "").unwrap();
            assert_eq!(marker_key(root.path(), "draft", &keys), Ok(old.as_str()));
            std::fs::remove_file(marker).unwrap();
            let other = Settings { host: c.host.clone(), ..ftp("sftp", 2222) };
            assert!(!sync::image_keys(&site, &other, "hash").contains(&old));
        }
    }
}

#[test]
fn saved_key_transport_handshake_releases_marker() {
    use crate::network::staging::publish_upload;
    let root = tempfile::tempdir().unwrap();
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let mut c = ftp("sftp", listener.local_addr().unwrap().port());
    c.fingerprint = Some("A".repeat(43));
    let plan = manager::plan(&c, None, "").unwrap();
    let server = thread::spawn(move || drop(listener.accept().unwrap()));
    let result = publish_upload(root.path(), "draft", "manager", PNG, false, || {
        manager::put_sftp(&plan, "a.png", PNG)
    });
    server.join().unwrap();
    assert_eq!(result, Err("sftp"));
    assert!(!root.path().join("draft.manager.staging").exists());
}

#[test]
fn unreadable_local_options_release_marker_before_connection() {
    use crate::network::staging::publish_upload;
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    std::fs::write(root.join("transfer-options.json"), "{").unwrap();
    let id = "6f1d3c2e-0b5a-4f7e-9a51-2d3c4b5a6f70";
    assert_eq!(publish_upload(root, "draft", "options", PNG, false, || {
        upload_unverified_for(root, Some(id), &ftp("sftp", 0), "a.png", PNG)
    }), Err("disk"));
    assert!(!root.join("draft.options.staging").exists());
    assert_eq!(publish_upload(root, "draft", "unknown", PNG, false, || Err("disk")), Err("uncertain"));
}

#[test]
fn sftp_marker_depends_on_open_attempt_even_for_path_errors() {
    use crate::network::staging::publish_upload;
    for error in [Failure::Path, Failure::Connect, Failure::Auth, Failure::Protocol, Failure::Exists] {
        for written in [false, true] {
            let dir = tempfile::tempdir().unwrap();
            let response = Response { error: Some(error), written, ..Response::default() };
            let result = publish_upload(dir.path(), "draft", "image", PNG, false, || {
                put_outcome(Protocol::Sftp, &response)?;
                panic!("failed PUT accepted");
            });
            assert_eq!(result, Err(if written { "uncertain" } else { "sftp" }));
            assert_eq!(dir.path().join("draft.image.staging").exists(), written);
        }
    }
}

#[test]
fn exhausted_ftp_names_are_safe_only_before_stor() {
    for protocol in [Protocol::Ftp, Protocol::Ftps] {
        let mut response = Response { error: Some(Failure::Exists), ..Response::default() };
        assert_eq!(put_outcome(protocol, &response), Err("ftp"));
        response.written = true;
        assert_eq!(put_outcome(protocol, &response), Err("upload"));
    }
}
