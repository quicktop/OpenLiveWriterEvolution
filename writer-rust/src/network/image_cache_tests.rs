// α37 #3: isolated tests of the article image disk cache. No network: downloads are closures.
use super::*;
use std::cell::Cell;

const URL: &str = "https://img.example/blog/a.png";
const OTHER: &str = "https://cdn.example/b.webp";

fn png(n: usize) -> String {
    let mut bytes = vec![0x89, b'P', b'N', b'G'];
    bytes.resize(4 + n, 7);
    advanced::image_uri(&bytes).unwrap()
}
fn web<'a>(account: Option<&'a str>, url: &'a str) -> Key<'a> {
    Key { account, source: Source::Web, url }
}
fn never(_: Url) -> Result<String> {
    panic!("no network expected")
}

#[test]
fn offline_and_missing_consent_never_download() {
    let dir = tempfile::tempdir().unwrap();
    let key = web(Some("acct"), URL);
    assert_eq!(fetch(dir.path(), &key, Mode::Offline, true, DEFAULT_AGE, DEFAULT_LIMIT, 100, never), Err("miss"));
    assert_eq!(fetch(dir.path(), &key, Mode::Prefer, false, DEFAULT_AGE, DEFAULT_LIMIT, 100, never), Err("consent"));
    assert_eq!(fetch(dir.path(), &key, Mode::Refresh, false, DEFAULT_AGE, DEFAULT_LIMIT, 100, never), Err("consent"));
}

#[test]
fn consented_download_is_reused_offline_and_while_fresh() {
    let dir = tempfile::tempdir().unwrap();
    let key = web(Some("acct"), URL);
    let calls = Cell::new(0);
    let got = fetch(dir.path(), &key, Mode::Prefer, true, 3600, DEFAULT_LIMIT, 1000, |u| {
        assert_eq!(u.as_str(), URL);
        calls.set(calls.get() + 1);
        Ok(png(10))
    })
    .unwrap();
    assert_eq!(got["cached"], false);
    assert_eq!(got["stored"], true);
    assert_eq!(calls.get(), 1);
    for mode in [Mode::Offline, Mode::Prefer] {
        let hit = fetch(dir.path(), &key, mode, true, 3600, DEFAULT_LIMIT, 2000, never).unwrap();
        assert_eq!(hit["src"], png(10));
        assert_eq!(hit["cached"], true);
        assert_eq!(hit["stale"], false);
    }
}

#[test]
fn stale_entries_refresh_with_consent_and_fall_back_offline() {
    let dir = tempfile::tempdir().unwrap();
    let key = web(None, URL);
    put(dir.path(), &key, &png(4), 1000, DEFAULT_LIMIT).unwrap();
    let now = 1000 + 3601;
    // Without consent a stale entry is still reused, without contacting the host.
    let hit = fetch(dir.path(), &key, Mode::Prefer, false, 3600, DEFAULT_LIMIT, now, never).unwrap();
    assert_eq!((hit["stale"].as_bool(), hit["cached"].as_bool()), (Some(true), Some(true)));
    // A failed refresh keeps the old picture and reports the error.
    let hit = fetch(dir.path(), &key, Mode::Prefer, true, 3600, DEFAULT_LIMIT, now, |_| Err("network")).unwrap();
    assert_eq!(hit["error"], "network");
    assert_eq!(hit["src"], png(4));
    // A successful refresh replaces it.
    let new = fetch(dir.path(), &key, Mode::Refresh, true, 3600, DEFAULT_LIMIT, now, |_| Ok(png(6))).unwrap();
    assert_eq!(new["cached"], false);
    let hit = get(dir.path(), &key, 3600, now).unwrap().unwrap();
    assert_eq!((hit.uri, hit.stale), (png(6), false));
    // Entries "from the future" are treated as stale.
    assert!(get(dir.path(), &key, 3600, 10).unwrap().unwrap().stale);
}

#[test]
fn scopes_and_sources_are_isolated() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), &web(Some("a"), URL), &png(3), 10, DEFAULT_LIMIT).unwrap();
    assert!(get(dir.path(), &web(Some("b"), URL), DEFAULT_AGE, 10).unwrap().is_none());
    assert!(get(dir.path(), &web(None, URL), DEFAULT_AGE, 10).unwrap().is_none());
    let original = Key { account: Some("a"), source: Source::Original, url: URL };
    assert!(get(dir.path(), &original, DEFAULT_AGE, 10).unwrap().is_none());
    // Originals are never fetched over the web, even with consent.
    assert_eq!(fetch(dir.path(), &original, Mode::Refresh, true, DEFAULT_AGE, DEFAULT_LIMIT, 10, never), Err("source"));
    put(dir.path(), &original, &png(5), 10, DEFAULT_LIMIT).unwrap();
    let hit = fetch(dir.path(), &original, Mode::Refresh, true, DEFAULT_AGE, DEFAULT_LIMIT, 10, never).unwrap();
    assert_eq!(hit["src"], png(5));
    assert_eq!(stats(dir.path(), &Scope::Account("a")).unwrap().0, 2);
    assert_eq!(stats(dir.path(), &Scope::Account("b")).unwrap().0, 0);
    assert_eq!(clear(dir.path(), &Scope::Account("a")).unwrap(), 2);
    assert_eq!(stats(dir.path(), &Scope::All).unwrap(), (0, 0));
}

#[test]
fn refuses_unsafe_urls_scopes_and_non_pictures() {
    let dir = tempfile::tempdir().unwrap();
    for bad in ["http://img.example/a.png", "https://u:p@img.example/a.png", "file:///c:/a.png", "https://img.example/\n"] {
        assert_eq!(put(dir.path(), &web(None, bad), &png(1), 1, DEFAULT_LIMIT), Err("url"), "{bad}");
    }
    assert_eq!(put(dir.path(), &web(Some(""), URL), &png(1), 1, DEFAULT_LIMIT), Err("account"));
    assert_eq!(put(dir.path(), &web(None, URL), "data:image/png;base64,bm90IGEgcGljdHVyZQ==", 1, DEFAULT_LIMIT), Err("media"));
    assert_eq!(put(dir.path(), &web(None, URL), "data:text/html;base64,AAAA", 1, DEFAULT_LIMIT), Err("media"));
    let huge = format!("data:image/png;base64,{}", "A".repeat((ENTRY_MAX as usize + 2) / 3 * 4 + 8));
    assert_eq!(put(dir.path(), &web(None, URL), &huge, 1, DEFAULT_LIMIT), Err("size"));
    // Non-pictures from the network are not stored either.
    assert!(fetch(dir.path(), &web(None, OTHER), Mode::Prefer, true, 1, DEFAULT_LIMIT, 1, |_| Ok("data:image/png;base64,AAAA".into()))
        .unwrap()["stored"]
        == false);
    assert_eq!(stats(dir.path(), &Scope::All).unwrap().0, 0);
}

#[test]
fn tampered_entries_are_ignored() {
    let dir = tempfile::tempdir().unwrap();
    let key = web(None, URL);
    put(dir.path(), &key, &png(8), 1, DEFAULT_LIMIT).unwrap();
    let (img, meta) = paths(dir.path(), &key).unwrap();
    fs::write(&meta, br#"{"url":"https://evil.example/a.png","fetched":1,"bytes":12}"#).unwrap();
    assert!(get(dir.path(), &key, DEFAULT_AGE, 1).unwrap().is_none());
    put(dir.path(), &key, &png(8), 1, DEFAULT_LIMIT).unwrap();
    fs::write(&img, b"<html>").unwrap();
    assert!(get(dir.path(), &key, DEFAULT_AGE, 1).unwrap().is_none());
}

#[test]
fn least_recently_used_entries_are_evicted_within_bounds() {
    let dir = tempfile::tempdir().unwrap();
    let urls: Vec<String> = (0..4).map(|i| format!("https://img.example/{i}.png")).collect();
    for (i, url) in urls.iter().enumerate() {
        put(dir.path(), &web(None, url), &png(1000), 1, DEFAULT_LIMIT).unwrap();
        let (img, _) = paths(dir.path(), &web(None, url)).unwrap();
        let f = fs::OpenOptions::new().write(true).open(img).unwrap();
        f.set_modified(UNIX_EPOCH + Duration::from_secs(1_000_000 + i as u64 * 10)).unwrap();
    }
    // Reading the oldest entry makes it the most recently used.
    assert!(get(dir.path(), &web(None, &urls[0]), DEFAULT_AGE, 1).unwrap().is_some());
    let (_, total) = stats(dir.path(), &Scope::All).unwrap();
    assert_eq!(prune(dir.path(), total / 2 + 1), 2);
    let alive: Vec<bool> = urls
        .iter()
        .map(|u| get(dir.path(), &web(None, u), DEFAULT_AGE, 1).unwrap().is_some())
        .collect();
    assert_eq!(alive, [true, false, false, true]);
    // A new entry is kept even when it alone reaches the bound.
    put(dir.path(), &web(None, OTHER), &png(2000), 1, 1).unwrap();
    assert_eq!(stats(dir.path(), &Scope::All).unwrap().0, 1);
    assert!(get(dir.path(), &web(None, OTHER), DEFAULT_AGE, 1).unwrap().is_some());
}

#[test]
fn preferences_are_clamped() {
    assert_eq!(limit(Some(1)), 16 * 1024 * 1024);
    assert_eq!(limit(Some(u64::MAX)), 4 * 1024 * 1024 * 1024);
    assert_eq!(limit(None), DEFAULT_LIMIT);
    assert_eq!(age(Some(0)), 0);
    assert_eq!(age(Some(u64::MAX)), 365 * 24 * 3600);
    assert_eq!(age(None), DEFAULT_AGE);
}

// ---- α41 #3: metadata, browsing and individual removal ----------------------------------

fn header_png(w: u32, h: u32) -> String {
    let mut b = vec![0x89, b'P', b'N', b'G', 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13];
    b.extend_from_slice(b"IHDR");
    b.extend_from_slice(&w.to_be_bytes());
    b.extend_from_slice(&h.to_be_bytes());
    b.resize(64, 0);
    advanced::image_uri(&b).unwrap()
}

#[test]
fn headers_give_format_and_dimensions() {
    let mut gif = b"GIF89a".to_vec();
    gif.extend_from_slice(&[5, 0, 7, 0, 0, 0]);
    assert_eq!(probe(&gif).map(|i| (i.format, i.width, i.height)), Some(("gif".into(), 5, 7)));
    let mut jpeg = vec![0xff, 0xd8, 0xff, 0xe0, 0, 4, 0, 0, 0xff, 0xc0, 0, 11, 8, 0, 9, 0, 12, 3];
    jpeg.resize(40, 0);
    assert_eq!(probe(&jpeg).map(|i| (i.width, i.height)), Some((12, 9)));
    let mut vp8x = b"RIFF\0\0\0\0WEBPVP8X\x0a\0\0\0\0\0\0\0".to_vec();
    vp8x.extend_from_slice(&[99, 0, 0, 49, 0, 0]);
    assert_eq!(probe(&vp8x).map(|i| (i.format, i.width, i.height)), Some(("webp".into(), 100, 50)));
    let mut avif = b"\0\0\0\x18ftypavif".to_vec();
    avif.extend_from_slice(b"\0\0\0\x14ispe\0\0\0\0\0\0\x01\0\0\0\0\x80");
    assert_eq!(probe(&avif).map(|i| (i.width, i.height)), Some((256, 128)));
    // Truncated headers keep the format but no size; non-pictures give nothing.
    assert_eq!(probe(&[0xff, 0xd8, 0xff]).map(|i| (i.format, i.width)), Some(("jpeg".into(), 0)));
    assert_eq!(probe(b"<svg/>"), None);
}

#[test]
fn entries_are_listed_read_and_removed_one_by_one() {
    let dir = tempfile::tempdir().unwrap();
    put(dir.path(), &web(Some("acct"), URL), &header_png(30, 20), 50, DEFAULT_LIMIT).unwrap();
    let original = Key { account: Some("acct"), source: Source::Original, url: URL };
    put(dir.path(), &original, &header_png(3000, 2000), 50, DEFAULT_LIMIT).unwrap();
    put(dir.path(), &web(None, OTHER), &png(9), 50, DEFAULT_LIMIT).unwrap();

    let all = list(dir.path(), &Query::default(), 60).unwrap();
    assert_eq!(all["total"], 3);
    assert!(all["items"].as_array().unwrap().iter().all(|i| i.get("src").is_none()), "no picture data in lists");
    let mine = list(dir.path(), &Query { account_id: Some("acct".into()), source: Some(Source::Original), ..Default::default() }, 60).unwrap();
    let item = &mine["items"][0];
    assert_eq!(mine["total"], 1);
    assert_eq!((item["source"].as_str(), item["scope"].as_str(), item["account"].as_str()), (Some("original"), Some("account"), Some("acct")));
    assert_eq!((item["format"].as_str(), item["width"].as_u64(), item["height"].as_u64()), (Some("png"), Some(3000), Some(2000)));
    let page = list(dir.path(), &Query { offset: 2, limit: Some(5), ..Default::default() }, 60).unwrap();
    assert_eq!(page["items"].as_array().unwrap().len(), 1);

    let id = item["id"].as_str().unwrap().to_owned();
    let entry = read_entry(dir.path(), &id).unwrap();
    assert_eq!(entry["src"], header_png(3000, 2000));
    let extra = format!("{id}/x");
    for bad in ["../x", "web/web/../../a", "web/other/00", extra.as_str(), "WEB/web/0"] {
        assert_eq!(read_entry(dir.path(), bad).unwrap_err(), "id", "{bad}");
        assert_eq!(remove_ids(dir.path(), &[bad.to_string()]), Err("id"));
    }
    assert_eq!(remove_ids(dir.path(), &[id.clone()]).unwrap(), 1);
    assert_eq!(remove_ids(dir.path(), &[id.clone()]).unwrap(), 0);
    assert_eq!(read_entry(dir.path(), &id).unwrap_err(), "miss");
    assert!(get(dir.path(), &web(Some("acct"), URL), DEFAULT_AGE, 60).unwrap().is_some(), "other entries stay");
    assert_eq!(stats(dir.path(), &Scope::All).unwrap().0, 2);
}

#[test]
fn old_metadata_without_new_fields_still_reads() {
    let dir = tempfile::tempdir().unwrap();
    let key = web(None, URL);
    put(dir.path(), &key, &png(8), 1, DEFAULT_LIMIT).unwrap();
    let (_, meta) = paths(dir.path(), &key).unwrap();
    fs::write(&meta, format!(r#"{{"url":"{URL}","fetched":1,"bytes":12}}"#)).unwrap();
    let hit = get(dir.path(), &key, DEFAULT_AGE, 1).unwrap().unwrap();
    assert_eq!(hit.info.format, "png");
    assert_eq!(list(dir.path(), &Query::default(), 1).unwrap()["items"][0]["format"], "");
}
