//! Loopback-only tests. The FTP side runs against a scripted in-process server on
//! 127.0.0.1; no real site, account or password is used.

use super::*;
use std::{
    collections::{BTreeMap, BTreeSet},
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    sync::{Arc, Mutex},
    thread::{self, JoinHandle},
    time::Duration,
};

const PASSWORD: &str = "loopback-only-pw";

#[derive(Clone, Copy, PartialEq)]
enum Auth {
    /// AUTH TLS answered "500 unknown command".
    Refuse,
    /// "234" then garbage instead of a TLS handshake.
    Garbage,
}

#[derive(Clone, Default)]
struct Script {
    auth: Option<Auth>,
    /// SIZE answers 502 (not implemented): the client must fall back to NLST.
    no_size: bool,
    deny_size: bool,
    /// STOR receives the data, then answers "451".
    fail_stor: bool,
}

struct Mock {
    port: u16,
    log: Arc<Mutex<Vec<String>>>,
    files: Arc<Mutex<BTreeMap<String, Vec<u8>>>>,
    handle: JoinHandle<()>,
}

impl Mock {
    fn start(script: Script, files: &[(&str, &[u8])], dirs: &[&str]) -> Mock {
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let port = listener.local_addr().unwrap().port();
        let log = Arc::new(Mutex::new(Vec::new()));
        let files = Arc::new(Mutex::new(
            files.iter().map(|(k, v)| (k.to_string(), v.to_vec())).collect::<BTreeMap<_, _>>(),
        ));
        let mut dirs: BTreeSet<String> = dirs.iter().map(|d| d.to_string()).collect();
        dirs.insert("/".into());
        let (l2, f2) = (log.clone(), files.clone());
        let handle = thread::spawn(move || {
            let (ctrl, _) = listener.accept().unwrap();
            ctrl.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
            serve(ctrl, script, l2, f2, dirs);
        });
        Mock { port, log, files, handle }
    }

    fn finish(self) -> (Vec<String>, BTreeMap<String, Vec<u8>>) {
        self.handle.join().unwrap();
        let log = self.log.lock().unwrap().clone();
        let files = self.files.lock().unwrap().clone();
        (log, files)
    }
}

fn resolve(cwd: &str, arg: &str) -> String {
    let p = if arg.starts_with('/') { arg.to_owned() } else if cwd == "/" { format!("/{arg}") } else { format!("{cwd}/{arg}") };
    if p.len() > 1 { p.trim_end_matches('/').to_owned() } else { p }
}

fn serve(
    mut ctrl: TcpStream,
    script: Script,
    log: Arc<Mutex<Vec<String>>>,
    files: Arc<Mutex<BTreeMap<String, Vec<u8>>>>,
    mut dirs: BTreeSet<String>,
) {
    write!(ctrl, "220 loopback mock\r\n").unwrap();
    let mut cwd = "/".to_owned();
    let mut user_ok = false;
    let mut data: Option<TcpListener> = None;
    let reader = BufReader::new(ctrl.try_clone().unwrap());
    for line in reader.lines() {
        let Ok(line) = line else { break };
        let (cmd, arg) = line.split_once(' ').unwrap_or((line.as_str(), ""));
        let cmd = cmd.to_ascii_uppercase();
        log.lock().unwrap().push(if cmd == "PASS" { "PASS ***".into() } else { line.clone() });
        let reply = match cmd.as_str() {
            "AUTH" => match script.auth {
                Some(Auth::Refuse) | None => "500 AUTH not understood".to_owned(),
                Some(Auth::Garbage) => {
                    write!(ctrl, "234 go ahead\r\n").unwrap();
                    let _ = ctrl.write_all(b"this is not a TLS server hello\r\n");
                    break;
                }
            },
            "USER" => {
                user_ok = arg == "writer";
                "331 password please".into()
            }
            "PASS" => {
                if user_ok && arg == PASSWORD { "230 logged in".into() } else { "530 login incorrect".into() }
            }
            "TYPE" => "200 binary".into(),
            "CWD" => {
                let p = resolve(&cwd, arg);
                if dirs.contains(&p) {
                    cwd = p;
                    "250 ok".into()
                } else {
                    "550 no such folder".into()
                }
            }
            "MKD" => {
                dirs.insert(resolve(&cwd, arg));
                format!("257 \"{arg}\" created")
            }
            "SIZE" => {
                if script.deny_size {
                    "550 access denied".into()
                } else if script.no_size {
                    "502 SIZE not implemented".into()
                } else {
                    match files.lock().unwrap().get(&resolve(&cwd, arg)) {
                        Some(b) => format!("213 {}", b.len()),
                        None => "550 no such file".into(),
                    }
                }
            }
            "PASV" => {
                let l = TcpListener::bind("127.0.0.1:0").unwrap();
                let p = l.local_addr().unwrap().port();
                data = Some(l);
                format!("227 Entering Passive Mode (127,0,0,1,{},{})", p / 256, p % 256)
            }
            "NLST" => {
                let l = data.take().expect("PASV before NLST");
                write!(ctrl, "150 listing\r\n").unwrap();
                let (mut d, _) = l.accept().unwrap();
                let prefix = if cwd == "/" { "/".to_owned() } else { format!("{cwd}/") };
                for k in files.lock().unwrap().keys() {
                    if let Some(n) = k.strip_prefix(&prefix) {
                        if !n.contains('/') {
                            write!(d, "{n}\r\n").unwrap();
                        }
                    }
                }
                drop(d);
                "226 done".into()
            }
            "STOR" => {
                let l = data.take().expect("PASV before STOR");
                write!(ctrl, "150 send it\r\n").unwrap();
                let (mut d, _) = l.accept().unwrap();
                d.set_read_timeout(Some(Duration::from_secs(20))).unwrap();
                let mut bytes = Vec::new();
                d.read_to_end(&mut bytes).unwrap();
                files.lock().unwrap().insert(resolve(&cwd, arg), bytes);
                if script.fail_stor { "451 local error in processing".into() } else { "226 stored".into() }
            }
            "DELE" => {
                files.lock().unwrap().remove(&resolve(&cwd, arg));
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

fn picture(dir: &tempfile::TempDir, bytes: &[u8]) -> String {
    let p = dir.path().join("photo.jpg");
    std::fs::write(&p, bytes).unwrap();
    p.to_string_lossy().into_owned()
}

fn request(protocol: Protocol, op: Op, port: u16) -> Request {
    Request {
        op,
        protocol,
        host: "127.0.0.1".into(),
        port,
        user: "writer".into(),
        password: Secret::new(PASSWORD.into()),
        root: "/www".into(),
        path: String::new(),
        file: String::new(),
        replace_size: None,
        host_key: String::new(),
        timeout_secs: 10,
    }
}

fn stors(log: &[String]) -> usize {
    log.iter().filter(|l| l.starts_with("STOR")).count()
}

#[test]
fn put_creates_folders_and_never_overwrites_another_file() {
    let dir = tempfile::tempdir().unwrap();
    let body = b"\xff\xd8\xff new picture bytes";
    let mock = Mock::start(Script::default(), &[("/www/post/photo.jpg", b"someone else")], &["/www", "/www/post"]);
    let mut req = request(Protocol::Ftp, Op::Put, mock.port);
    req.path = "post/2026/photo.jpg".into();
    req.file = picture(&dir, body);
    // Same name taken by a different file in another folder level: must not matter.
    let r = execute(&req);
    let (log, files) = mock.finish();
    assert!(r.ok, "{r:?}");
    assert_eq!(r.path, "post/2026/photo.jpg");
    assert!(!r.replaced && r.written && !r.encrypted);
    assert_eq!(files["/www/post/2026/photo.jpg"], body);
    assert_eq!(files["/www/post/photo.jpg"], b"someone else");
    assert!(log.iter().any(|l| l == "MKD 2026"));
    assert_eq!(stors(&log), 1);
}

#[test]
fn size_denied_does_not_overwrite_a_listed_file() {
    let dir = tempfile::tempdir().unwrap();
    let mock = Mock::start(
        Script { deny_size: true, ..Script::default() },
        &[("/www/photo.jpg", b"theirs")],
        &["/www"],
    );
    let mut req = request(Protocol::Ftp, Op::Put, mock.port);
    req.path = "photo.jpg".into();
    req.file = picture(&dir, b"mine");
    let r = execute(&req);
    let (log, files) = mock.finish();
    assert!(r.ok, "{r:?}");
    assert_eq!(r.path, "photo_1.jpg");
    assert_eq!(files["/www/photo.jpg"], b"theirs");
    assert_eq!(stors(&log), 1);
}

#[test]
fn taken_name_gets_a_suffix() {
    let dir = tempfile::tempdir().unwrap();
    let mock = Mock::start(
        Script::default(),
        &[("/www/photo.jpg", b"a"), ("/www/photo_1.jpg", b"b")],
        &["/www"],
    );
    let mut req = request(Protocol::Ftp, Op::Put, mock.port);
    req.path = "photo.jpg".into();
    req.file = picture(&dir, b"mine");
    let r = execute(&req);
    let (_, files) = mock.finish();
    assert!(r.ok, "{r:?}");
    assert_eq!(r.path, "photo_2.jpg");
    assert_eq!(files["/www/photo.jpg"], b"a");
    assert_eq!(files["/www/photo_1.jpg"], b"b");
    assert_eq!(files["/www/photo_2.jpg"], b"mine");
}

#[test]
fn replaces_only_when_the_remote_size_is_the_one_last_uploaded() {
    let dir = tempfile::tempdir().unwrap();
    // Size matches what this attachment uploaded before: replace in place.
    let mock = Mock::start(Script::default(), &[("/www/photo.jpg", b"old!")], &["/www"]);
    let mut req = request(Protocol::Ftp, Op::Put, mock.port);
    req.path = "photo.jpg".into();
    req.file = picture(&dir, b"edited picture");
    req.replace_size = Some(4);
    let r = execute(&req);
    let (_, files) = mock.finish();
    assert!(r.ok && r.replaced, "{r:?}");
    assert_eq!(r.path, "photo.jpg");
    assert_eq!(files["/www/photo.jpg"], b"edited picture");

    // Someone else put a different file there since: keep it, use a new name.
    let mock = Mock::start(Script::default(), &[("/www/photo.jpg", b"not ours anymore")], &["/www"]);
    let mut req = request(Protocol::Ftp, Op::Put, mock.port);
    req.path = "photo.jpg".into();
    req.file = picture(&dir, b"edited picture");
    req.replace_size = Some(4);
    let r = execute(&req);
    let (_, files) = mock.finish();
    assert!(r.ok && !r.replaced, "{r:?}");
    assert_eq!(r.path, "photo_1.jpg");
    assert_eq!(files["/www/photo.jpg"], b"not ours anymore");
}

#[test]
fn without_size_support_the_listing_protects_existing_files() {
    let dir = tempfile::tempdir().unwrap();
    let script = Script { no_size: true, ..Script::default() };
    let mock = Mock::start(script, &[("/www/photo.jpg", b"keep")], &["/www"]);
    let mut req = request(Protocol::Ftp, Op::Put, mock.port);
    req.path = "photo.jpg".into();
    req.file = picture(&dir, b"mine");
    req.replace_size = Some(4); // size unknown => never replace
    let r = execute(&req);
    let (log, files) = mock.finish();
    assert!(r.ok, "{r:?}");
    assert_eq!(r.path, "photo_1.jpg");
    assert_eq!(files["/www/photo.jpg"], b"keep");
    assert!(log.iter().any(|l| l.starts_with("NLST")));
}

#[test]
fn failed_write_is_reported_once_and_the_partial_file_removed() {
    let dir = tempfile::tempdir().unwrap();
    let script = Script { fail_stor: true, ..Script::default() };
    let mock = Mock::start(script, &[], &["/www"]);
    let mut req = request(Protocol::Ftp, Op::Put, mock.port);
    req.path = "photo.jpg".into();
    req.file = picture(&dir, b"bytes");
    let r = execute(&req);
    let (log, files) = mock.finish();
    assert_eq!(r.error, Some(Failure::Write));
    assert!(!r.ok && r.written && r.cleaned);
    assert_eq!(stors(&log), 1, "a failed write must not be re-sent: {log:?}");
    assert!(log.iter().any(|l| l == "DELE photo.jpg"));
    assert!(files.is_empty());
}

#[test]
fn wrong_password_is_auth_and_nothing_is_written() {
    let dir = tempfile::tempdir().unwrap();
    let mock = Mock::start(Script::default(), &[], &["/www"]);
    let mut req = request(Protocol::Ftp, Op::Put, mock.port);
    req.password = Secret::new("wrong".into());
    req.path = "photo.jpg".into();
    req.file = picture(&dir, b"bytes");
    let r = execute(&req);
    let (log, _) = mock.finish();
    assert_eq!(r.error, Some(Failure::Auth));
    assert!(!r.written);
    assert_eq!(stors(&log), 0);
}

#[test]
fn ftps_never_falls_back_to_plain_text() {
    for auth in [Auth::Refuse, Auth::Garbage] {
        let mock = Mock::start(Script { auth: Some(auth), ..Script::default() }, &[], &["/www"]);
        let r = execute(&request(Protocol::Ftps, Op::Probe, mock.port));
        let (log, _) = mock.finish();
        assert_eq!(r.error, Some(Failure::Tls));
        assert!(r.encrypted && !r.written);
        assert!(
            !log.iter().any(|l| l.starts_with("USER") || l.starts_with("PASS")),
            "credentials sent without TLS: {log:?}"
        );
    }
}

#[test]
fn probe_logs_in_checks_the_folder_and_writes_nothing() {
    let mock = Mock::start(Script::default(), &[], &["/www"]);
    let r = execute(&request(Protocol::Ftp, Op::Probe, mock.port));
    let (log, files) = mock.finish();
    assert!(r.ok, "{r:?}");
    assert!(files.is_empty() && stors(&log) == 0);

    let mock = Mock::start(Script::default(), &[], &[]);
    let r = execute(&request(Protocol::Ftp, Op::Probe, mock.port));
    mock.finish();
    assert_eq!(r.error, Some(Failure::Path));
}

#[test]
fn sftp_checks_the_server_before_any_credential() {
    // A loopback "server" that is not SSH: the handshake fails, nothing else happens.
    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    let port = listener.local_addr().unwrap().port();
    let t = thread::spawn(move || {
        let (mut s, _) = listener.accept().unwrap();
        s.set_read_timeout(Some(Duration::from_secs(10))).unwrap();
        let _ = s.write_all(b"220 not ssh\r\n");
        let _ = s.shutdown(std::net::Shutdown::Write);
        let mut buf = [0u8; 4096];
        let mut seen = Vec::new();
        while let Ok(n) = s.read(&mut buf) {
            if n == 0 {
                break;
            }
            seen.extend_from_slice(&buf[..n]);
        }
        seen
    });
    let mut req = request(Protocol::Sftp, Op::Probe, port);
    req.host_key = "SHA256:AAAA".into();
    req.timeout_secs = 5;
    let r = execute(&req);
    let seen = t.join().unwrap();
    assert!(!r.ok && r.error != Some(Failure::Auth), "{r:?}");
    assert!(!String::from_utf8_lossy(&seen).contains(PASSWORD));
}

#[test]
fn closed_port_is_a_connect_failure() {
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    for p in [Protocol::Ftp, Protocol::Ftps, Protocol::Sftp] {
        assert_eq!(execute(&request(p, Op::Probe, port)).error, Some(Failure::Connect));
    }
}

#[test]
fn host_key_pinning() {
    let fp = fingerprint(&[7u8; 32]);
    assert!(fp.starts_with("SHA256:") && !fp.ends_with('='));
    assert_eq!(check_host_key("", &fp), Err(Failure::HostKeyUnknown));
    assert_eq!(check_host_key(&fp, &fp), Ok(()));
    assert_eq!(check_host_key(&format!(" sha256:{}= ", &fp[7..]), &fp), Ok(()));
    assert_eq!(check_host_key(&fingerprint(&[8u8; 32]), &fp), Err(Failure::HostKeyMismatch));
    assert_eq!(check_host_key("SHA256:", "SHA256:"), Err(Failure::HostKeyMismatch));
}

#[test]
fn unsafe_requests_are_refused_before_connecting() {
    let dir = tempfile::tempdir().unwrap();
    let file = picture(&dir, b"x");
    let bad_paths = ["", "/abs.jpg", "../up.jpg", "a/../b.jpg", "a//b.jpg", "a\\b.jpg", "c:x.jpg", "a/./b.jpg", "a/b\r\nDELE x.jpg"];
    for p in bad_paths {
        let mut req = request(Protocol::Ftp, Op::Put, 1);
        req.path = p.into();
        req.file = file.clone();
        assert_eq!(execute(&req).error, Some(Failure::Invalid), "{p:?}");
    }
    let mut req = request(Protocol::Ftp, Op::Probe, 1);
    req.password = Secret::new("pw\r\nDELE x".into());
    assert_eq!(execute(&req).error, Some(Failure::Invalid));
    let mut req = request(Protocol::Ftp, Op::Probe, 1);
    req.user = "a\nb".into();
    assert_eq!(execute(&req).error, Some(Failure::Invalid));
    for host in ["", "a b", "evil/x", "u@h"] {
        let mut req = request(Protocol::Ftp, Op::Probe, 1);
        req.host = host.into();
        assert_eq!(execute(&req).error, Some(Failure::Invalid), "{host:?}");
    }
    let mut req = request(Protocol::Ftp, Op::Put, 1);
    req.path = "a.jpg".into();
    req.file = "relative.jpg".into();
    assert_eq!(execute(&req).error, Some(Failure::Invalid));
    req.file = dir.path().join("missing.jpg").to_string_lossy().into_owned();
    assert_eq!(execute(&req).error, Some(Failure::Local));
}

#[test]
fn candidate_names_keep_the_extension() {
    let v: Vec<String> = candidate_names("a.b.jpg").take(3).collect();
    assert_eq!(v, ["a.b.jpg", "a.b_1.jpg", "a.b_2.jpg"]);
    assert_eq!(candidate_names(".htaccess").nth(1).unwrap(), ".htaccess_1");
    assert_eq!(candidate_names("x").count(), 1000);
}

#[test]
fn password_never_appears_in_output_or_debug() {
    let mut req = request(Protocol::Ftp, Op::Probe, 1);
    req.host = "bad host".into();
    let json = serde_json::to_string(&execute(&req)).unwrap();
    assert!(!json.contains(PASSWORD));
    assert!(!format!("{req:?}").contains(PASSWORD));
    assert!(format!("{:?}", req.password).contains("***"));
}

#[test]
fn c_abi_round_trip() {
    let port = TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port();
    let input = format!(
        r#"{{"op":"probe","protocol":"ftp","host":"127.0.0.1","port":{port},"user":"writer","password":"{PASSWORD}","timeout_secs":5}}"#
    );
    let mut out = olw_bridge::Buffer { data: std::ptr::null_mut(), len: 0 };
    unsafe {
        assert_eq!(olw_upload_invoke(input.as_ptr(), input.len(), &mut out), 0);
        let text = std::str::from_utf8(std::slice::from_raw_parts(out.data, out.len)).unwrap().to_owned();
        olw_upload_release(&mut out);
        assert!(out.data.is_null());
        let v: serde_json::Value = serde_json::from_str(&text).unwrap();
        assert_eq!(v["ok"], false);
        assert_eq!(v["error"], "connect");
        assert!(!text.contains(PASSWORD));

        let junk = br#"{"op":"put","protocol":"gopher"}"#;
        assert_eq!(olw_upload_invoke(junk.as_ptr(), junk.len(), &mut out), 1);
        assert!(out.data.is_null());
        let extra = br#"{"op":"probe","protocol":"ftp","host":"h","user":"u","insecure":true}"#;
        assert_eq!(olw_upload_invoke(extra.as_ptr(), extra.len(), &mut out), 1);
    }
}
