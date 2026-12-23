use super::*;
use std::cell::Cell;

const PNG: &str = "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=";
const FILE: &str = "https://example.invalid/media/a.png";

fn fixture(root: &Path) -> ImageJob {
    let draft = crate::store::save(
        root,
        crate::store::Draft {
            id: uuid::Uuid::new_v4().to_string(),
            revision: 0,
            title: "Test".into(),
            html: format!("<img src=\"{PNG}\">"),
            updated: 0,
        },
    )
    .unwrap();
    ImageJob {
        id: draft.id,
        revision: draft.revision,
        account_id: String::new(),
        password: String::new(),
        secret: String::new(),
        passphrase: String::new(),
        source: PNG.into(),
        index: 1,
        verify: false,
        recovery_url: None,
    }
}

fn settings() -> Result<Settings> {
    Ok(Settings {
        site: "https://example.invalid/".into(),
        route: "wp".into(),
        user: "fixture".into(),
        password: "fixture".into(),
        port: 21,
        ..Default::default()
    })
}

#[test]
fn publishing_persists_the_candidate_and_never_resends_an_ambiguous_write() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let job = fixture(root);
    assert_eq!(
        publish_upload(root, &job.id, "candidate", b"image", false, || Ok(FILE.into())),
        Ok(FILE.into()),
    );
    assert_eq!(
        fs::read_to_string(marker_path(root, &job.id, "candidate")).unwrap(),
        FILE,
    );
    finish_upload(root, &job.id, "candidate").unwrap();
    assert_eq!(check_upload(root, &job.id, "candidate"), Ok(()));
    assert_eq!(
        publish_upload(root, &job.id, "unknown", b"image", false, || Err("upload")),
        Err("uncertain"),
    );
    assert_eq!(
        publish_upload(root, &job.id, "unknown", b"image", false, || panic!("resent image")),
        Err("uncertain"),
    );
}

#[test]
fn caches_image_key_without_mutating_post_fields_and_verifies_without_resending() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut job = fixture(root);
    let id = job.id.clone();
    let revision = job.revision;
    let path = root.join(format!("{id}.remote"));
    write_state(
        &path,
        &super::super::State {
            site: "https://example.invalid/".into(),
            post: 41,
            version: "original".into(),
            ..Default::default()
        },
    )
    .unwrap();
    job.verify = true;
    let result = stage(
        root,
        job,
        settings,
        |_, _, name, mime, _| {
            assert!(name.starts_with("test-") && name.ends_with("-01.png"));
            assert_eq!(mime, "image/png");
            Ok((FILE.into(), Some(72)))
        },
        |_, _| Err("verify"),
        |_, _, _| panic!("no lookup"),
    )
    .unwrap();
    assert_eq!(result.status, "verification_pending");
    let remote = state(root, &id).unwrap();
    let c = settings().unwrap();
    let (_, _, bytes) = part_image(root, PNG).unwrap();
    let key = sync::image_key(&validate(&c).unwrap(), &c, &bytes);
    assert!(!remote.images.contains_key(&key));
    assert_eq!(remote.media_ids.get(&key), Some(&72));
    assert_eq!(check_upload(root, &id, &key), Err("uncertain"));
    assert_eq!(remote.site, "https://example.invalid/");
    assert_eq!(remote.post, 41);
    assert_eq!(remote.version, "original");
    assert!(!remote.pending);
    let next = ImageJob {
        id: id.clone(),
        revision,
        account_id: String::new(),
        password: String::new(),
        secret: String::new(),
        passphrase: String::new(),
        source: PNG.into(),
        index: 2,
        verify: true,
        recovery_url: None,
    };
    assert_eq!(
        stage(
            root,
            next,
            settings,
            |_, _, _, _, _| panic!(),
            |url, data| {
                assert_eq!(url.as_str(), FILE);
                assert_eq!(data, bytes.as_slice());
                Ok(())
            },
            |_, _, _| panic!("no lookup")
        )
        .unwrap()
        .status,
        "verified"
    );
    assert_eq!(state(root, &id).unwrap().images[&key], FILE);
    assert_eq!(check_upload(root, &id, &key), Ok(()));
}

#[test]
fn ambiguous_upload_requires_byte_verified_recovery_and_never_resends() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let job = fixture(root);
    let retried = || ImageJob {
        id: job.id.clone(),
        revision: job.revision,
        account_id: String::new(),
        password: String::new(),
        secret: String::new(),
        passphrase: String::new(),
        source: PNG.into(),
        index: 1,
        verify: false,
        recovery_url: None,
    };
    assert_eq!(
        stage(
            root,
            retried(),
            settings,
            |_, _, _, _, _| Err("media"),
            |_, _| panic!(),
            |_, _, _| panic!("no lookup")
        ),
        Err("uncertain")
    );
    let sends = Cell::new(0);
    let send = |_: &Settings, _: &Url, _: &str, _: &str, _: &[u8]| {
        sends.set(sends.get() + 1);
        Ok((FILE.into(), None))
    };
    assert_eq!(
        stage(root, retried(), settings, send, |_, _| panic!(), |_, _, _| panic!("no lookup")),
        Err("uncertain")
    );
    assert_eq!(
        stage(
            root,
            ImageJob {
                recovery_url: Some(FILE.into()),
                ..retried()
            },
            settings,
            send,
            |_, _| Err("verify"),
            |_, _, _| panic!("no lookup")
        ),
        Err("verify")
    );
    assert_eq!(
        stage(
            root,
            ImageJob {
                recovery_url: Some(FILE.into()),
                ..retried()
            },
            settings,
            send,
            |_, _| Ok(()),
            |_, _, url| {
                assert_eq!(url.as_str(), FILE);
                Ok(Some(72))
            }
        )
        .unwrap()
        .status,
        "recovered"
    );
    assert_eq!(
        stage(root, retried(), settings, send, |_, _| panic!(), |_, _, _| panic!("no lookup"))
            .unwrap()
            .status,
        "cached"
    );
    assert_eq!(sends.get(), 0);
    let remote = state(root, &job.id).unwrap();
    assert!(!remote.media_ids.is_empty() && remote.media_ids.values().all(|id| *id == 72), "usable as featured image");
}

#[test]
fn validates_saved_revision_and_respects_the_publishing_lock() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let mut job = fixture(root);
    let lock = fs::File::create(root.join(format!("{}.lock", job.id))).unwrap();
    lock.try_lock().unwrap();
    let duplicate = ImageJob {
        id: job.id.clone(),
        source: job.source.clone(),
        account_id: String::new(),
        password: String::new(),
        secret: String::new(),
        recovery_url:job.recovery_url.clone(),
        passphrase:String::new(),
        ..job
    };
    let refused = || panic!("must stop before resolving settings");
    assert_eq!(
        stage(
            root,
            duplicate,
            refused,
            |_, _, _, _, _| panic!(),
            |_, _| panic!(),
            |_, _, _| panic!("no lookup")
        ),
        Err("busy")
    );
    drop(lock);
    job.revision += 1;
    assert_eq!(
        stage(
            root,
            job,
            refused,
            |_, _, _, _, _| panic!(),
            |_, _| panic!(),
            |_, _, _| panic!("no lookup")
        ),
        Err("stale")
    );
}

#[test]
fn an_upload_lost_while_publishing_is_recovered_here_and_then_reused() {
    use super::super::{tests as wp, *};
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let srv = std::net::TcpListener::bind("127.0.0.1:0").unwrap();
    let first = wp::job(root, &srv);
    let (id, raw) = (first.id.clone(), first.settings.clone());
    let mut retry = wp::job(root, &srv);
    retry.id = id.clone();
    let server = std::thread::spawn(move || {
        let (s, _, _) = wp::request(&srv);
        wp::respond(s, json!({"id":1}));
        let (s, line, _) = wp::request(&srv);
        assert!(line.starts_with("POST /wp-json/wp/v2/media "));
        drop(s); // Stored, but the answer is lost.
        let (s, _, _) = wp::request(&srv);
        wp::respond(s, json!({"id":1}));
        let (s, line, body) = wp::request(&srv);
        assert!(line.starts_with("POST /wp-json/wp/v2/posts "), "{line}");
        wp::respond(s, wp::post());
        serde_json::from_slice::<Value>(&body).unwrap()
    });
    assert_eq!(publish(root, first).unwrap_err(), "uncertain");
    let image = ImageJob { id, revision: 1, recovery_url: Some(FILE.into()), ..fixture(root) };
    // A saved WordPress account usually has no file server fields.
    let account = || {
        let mut c = resolve(root, None, raw)?;
        for field in [&mut c.host, &mut c.login, &mut c.folder, &mut c.public] {
            field.clear();
        }
        Ok(c)
    };
    let report = stage(root, image, account, |_, _, _, _, _| panic!("sent again"), |_, _| Ok(()), |_, _, _| Err("network")).unwrap();
    assert_eq!(report.status, "recovered");
    assert_eq!(publish(root, retry).unwrap()["post"], 42);
    assert_eq!(server.join().unwrap()["content"].as_str().unwrap().matches(FILE).count(), 2);
}

#[test]
fn reduced_wordpress_copies_name_their_original() {
    let of = |raw: &str| original_url(&Url::parse(raw).unwrap()).map(String::from);
    assert_eq!(of("https://a.invalid/u/big-scaled.jpg?v=1").unwrap(), "https://a.invalid/u/big.jpg?v=1");
    assert_eq!(of("https://a.invalid/u/a.b-rotated.webp").unwrap(), "https://a.invalid/u/a.b.webp");
    assert_eq!(of("https://a.invalid/u/%E5%9C%96-scaled.png").unwrap(), "https://a.invalid/u/%E5%9C%96.png");
    for raw in ["https://a.invalid/u/big.jpg", "https://a.invalid/u/-scaled.jpg", "https://a.invalid/u/big-scaled", "https://a.invalid/u-scaled.d/x.jpg"] {
        assert_eq!(of(raw), None, "{raw}");
    }
}
