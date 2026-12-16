//! Theme preview: URL confinement, response limits and the per-account
//! offline cache. No network is touched.
use super::*;

const SITE: &str = "https://blog.test/path/";
const ID: &str = "0b4f1a43-9d2e-4c55-8f7e-1b2c3d4e5f60";

#[test]
fn homepage_and_same_origin_css_only() {
    assert_eq!(target(SITE, None).unwrap().as_str(), SITE);
    assert_eq!(target(SITE, Some("style.css")).unwrap().as_str(), "https://blog.test/path/style.css");
    assert_eq!(
        target(SITE, Some("/wp-content/themes/x/style.css?ver=6.5#top")).unwrap().as_str(),
        "https://blog.test/wp-content/themes/x/style.css?ver=6.5"
    );
    assert_eq!(
        target(SITE, Some("https://blog.test:443/a.css")).unwrap().as_str(),
        "https://blog.test/a.css"
    );
    for href in [
        "//else.test/a.css",
        "https://else.test/a.css",
        "https://blog.test:81/a.css",
        "http://blog.test/a.css",
        "https://x@blog.test/a.css",
        "https://x:y@blog.test/a.css",
        "data:text/css,p{}",
        "javascript:alert(1)",
        "file:///c:/a.css",
        "",
        "   ",
        "a\nb.css",
    ] {
        assert!(target(SITE, Some(href)).is_err(), "{href:?}");
    }
    let long = "a".repeat(2049);
    assert!(target(SITE, Some(&long)).is_err());
    for site in ["http://blog.test/", "https://u:p@blog.test/", "not a url", ""] {
        assert!(target(site, None).is_err(), "{site:?}");
    }
}

#[test]
fn mime_must_match_the_request() {
    assert!(accepted("text/css", true));
    assert!(accepted("Text/CSS; charset=utf-8", true));
    assert!(!accepted("text/html", true));
    assert!(!accepted("", true));
    assert!(accepted("text/html; charset=UTF-8", false));
    assert!(accepted("application/xhtml+xml", false));
    assert!(!accepted("text/css", false));
    assert!(!accepted("application/json", false));
}

#[test]
fn reads_are_bounded_not_truncated() {
    assert_eq!(bounded(&b"p{color:red}"[..], 12).unwrap(), "p{color:red}");
    assert_eq!(bounded(&b"p{color:red}"[..], 11), Err("size"));
    assert_eq!(bounded(&b"caf\xe9"[..], 10).unwrap(), "caf\u{fffd}");
    let big = vec![b'a'; RESOURCE_LIMIT + 1];
    assert_eq!(bounded(&big[..], RESOURCE_LIMIT), Err("size"));
}

#[test]
fn cache_round_trip_per_account_and_site() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    assert_eq!(cache_read(root, ID, SITE).unwrap(), None);
    let saved = cache_write(root, ID, SITE, "body{color:#123}".into(), 3, 42).unwrap();
    assert_eq!(saved, json!({"css": "body{color:#123}", "saved": 42, "sheets": 3}));
    assert_eq!(cache_read(root, ID, SITE).unwrap(), Some(saved));
    // Overwrite replaces the previous entry.
    cache_write(root, ID, SITE, "p{}".into(), 1, 50).unwrap();
    assert_eq!(cache_read(root, ID, SITE).unwrap().unwrap()["css"], "p{}");
    // Another account sees nothing; a changed site address invalidates.
    assert_eq!(cache_read(root, "11111111-2222-4333-8444-555555555555", SITE).unwrap(), None);
    assert_eq!(cache_read(root, ID, "https://other.test/").unwrap(), None);
    cache_clear(root, ID).unwrap();
    assert_eq!(cache_read(root, ID, SITE).unwrap(), None);
    cache_clear(root, ID).unwrap();
}

#[test]
fn cache_rejects_bad_ids_oversize_and_corruption() {
    let dir = tempfile::tempdir().unwrap();
    let root = dir.path();
    let long = "a".repeat(65);
    for id in ["", "../x", "a/b", "a\\b", "x.json", long.as_str()] {
        assert_eq!(cache_read(root, id, SITE), Err("account"), "{id:?}");
        assert_eq!(cache_write(root, id, SITE, String::new(), 0, 0), Err("account"));
        assert_eq!(cache_clear(root, id), Err("account"));
    }
    assert_eq!(cache_write(root, ID, SITE, "a".repeat(CACHE_LIMIT + 1), 1, 0), Err("size"));
    assert_eq!(cache_read(root, ID, SITE).unwrap(), None);
    std::fs::create_dir_all(root.join(CACHE_DIR)).unwrap();
    std::fs::write(cache_file(root, ID).unwrap(), "{not json").unwrap();
    assert_eq!(cache_read(root, ID, SITE).unwrap(), None);
}
