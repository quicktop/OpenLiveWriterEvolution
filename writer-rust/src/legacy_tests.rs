use super::*;
use std::io::Write;

/// Written by Windows OLE32 through the classic Storage wrapper, see
/// tests/fixtures/legacy/make-wpost.ps1. Synthetic content only.
const SAMPLE: &[u8] = include_bytes!("../tests/fixtures/legacy/sample.wpost");
const INLINE: &str = "3ef3aa3f-5560-4750-9c97-171b37d7f45a";
const LINKED: &str = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const MISSING: &str = "11111111-2222-4333-8444-555555555555";

fn utf16_bom(s: &str) -> Vec<u8> {
    let mut out = vec![0xFF, 0xFE];
    out.extend(s.encode_utf16().flat_map(u16::to_le_bytes));
    out
}

/// A minimal compound file built in memory with the cfb crate.
fn build(clsid: Uuid, streams: &[(&str, Vec<u8>)], files: &[(&str, &str, &[u8])]) -> Vec<u8> {
    let mut cf = cfb::CompoundFile::create(Cursor::new(Vec::new())).unwrap();
    cf.set_storage_clsid("/", clsid).unwrap();
    for (name, bytes) in streams {
        cf.create_stream(format!("/{name}"))
            .unwrap()
            .write_all(bytes)
            .unwrap();
    }
    if !files.is_empty() {
        cf.create_storage("/SupportingFiles").unwrap();
    }
    for (guid, name, bytes) in files {
        let base = format!(
            "/SupportingFiles/{}",
            storage_name(&Uuid::parse_str(guid).unwrap())
        );
        cf.create_storage(&base).unwrap();
        cf.create_stream(format!("{base}/SupportingFileName"))
            .unwrap()
            .write_all(&utf16_bom(name))
            .unwrap();
        cf.create_stream(format!("{base}/SupportingFileContents"))
            .unwrap()
            .write_all(bytes)
            .unwrap();
    }
    cf.flush().unwrap();
    cf.into_inner().into_inner()
}

fn recorder() -> impl FnMut(&str) -> Result<String> {
    let mut n = 0;
    move |src: &str| {
        assert!(src.starts_with("data:"), "write receives a data URL");
        n += 1;
        Ok(format!("attachments/{n}.bin"))
    }
}

#[test]
fn storage_name_matches_csharp_name_from_guid() {
    let guid = Uuid::parse_str("00010203-0405-0607-0809-0a0b0c0d0e0f").unwrap();
    // Guid.ToByteArray(): 03 02 01 00 05 04 07 06 08 09 0a .. 0f, each + 0x5D.
    let expected: String = [3u32, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15]
        .iter()
        .map(|b| char::from_u32(b + 0x5D).unwrap())
        .collect();
    assert_eq!(storage_name(&guid), expected);
    let high = Uuid::parse_str("ffffffff-ffff-ffff-ffff-ffffffffffff").unwrap();
    assert!(storage_name(&high).chars().all(|c| c == '\u{15C}'));
}

#[test]
fn reads_windows_written_sample() {
    let post = parse(SAMPLE).unwrap();
    assert_eq!(post.meta.format, 2);
    assert_eq!(post.meta.title, "舊版文章 Legacy & <post>");
    assert_eq!(post.meta.post_id, "123");
    assert!(!post.meta.is_page);
    assert_eq!(post.meta.categories, ["新聞", "R&D", "Fresh"]);
    assert_eq!(post.meta.tags, ["rust", "olw"]);
    assert_eq!(post.meta.excerpt, "Synthetic excerpt");
    assert_eq!(post.meta.slug, "legacy-post");
    assert_eq!(post.meta.author, "Fixture Author");
    assert_eq!(
        post.meta.published,
        Some((638_400_000_000_000_000 - UNIX_TICKS) / 10_000)
    );
    assert!(post.html.starts_with("<p>Hello 世界</p>"));
    assert_eq!(post.files.len(), 2);
    let inline = &post.files[INLINE];
    assert_eq!(
        (inline.name.as_str(), inline.mime),
        ("image.png", "image/png")
    );
    assert!(inline.bytes.starts_with(b"\x89PNG"));
    let linked = &post.files[LINKED];
    assert_eq!(
        (linked.name.as_str(), linked.mime),
        ("photo large.jpg", "image/jpeg")
    );
    assert_eq!(post.missing, [MISSING]);
    assert!(post.warnings.is_empty());
}

#[test]
fn converts_references_to_stored_paths_once_per_file() {
    let post = parse(SAMPLE).unwrap();
    let mut seen = Vec::new();
    let out = post.convert(&mut |src| {
        assert!(src.starts_with("data:image/"));
        seen.push(src.to_owned());
        Ok(format!("attachments/{}.img", seen.len()))
    });
    assert_eq!(out.stored, 2);
    assert!(out.failed.is_empty());
    assert_eq!(
        seen.len(),
        2,
        "the inline image is used twice but stored once"
    );
    assert_eq!(
        out.html,
        format!(
            "<p>Hello 世界</p><p><a href=\"attachments/1.img\"><img src=\"attachments/2.img\" alt=\"x\"></a></p>\
             <p style=\"background:url(attachments/2.img)\">again</p>\
             <img src=\"SupportingFileReference://{MISSING}\">"
        )
    );
    assert!(!out.html.contains("base64"));
}

#[test]
fn failed_writes_keep_reference_and_never_inline_base64() {
    let post = parse(SAMPLE).unwrap();
    let out = post.convert(&mut |src| {
        if src.starts_with("data:image/png") {
            Err("disk")
        } else {
            Ok("a & b (1).jpg".into())
        }
    });
    assert_eq!(out.stored, 1);
    assert_eq!(out.failed, [INLINE]);
    assert!(out.html.contains("href=\"a%20&amp;%20b%20%281%29.jpg\""));
    assert!(out
        .html
        .contains(&format!("src=\"SupportingFileReference://{INLINE}\"")));
    assert!(!out.html.contains("base64"));
}

#[test]
fn import_creates_fresh_independent_drafts() {
    let original = SAMPLE.to_vec();
    let mut saved = Vec::new();
    let mut write = recorder();
    let mut save = |d: store::Draft| {
        assert_eq!((d.revision, d.updated), (0, 0));
        saved.push(d.clone());
        Ok(store::Draft { revision: 1, ..d })
    };
    let first = import_with("x.wpost", SAMPLE, &mut write, &mut save).unwrap();
    let second = import_with("x.wpost", SAMPLE, &mut write, &mut save).unwrap();
    assert_eq!(SAMPLE, original.as_slice(), "source bytes are untouched");
    assert_eq!(saved.len(), 2);
    assert_ne!(saved[0].id, saved[1].id);
    assert!(Uuid::parse_str(&saved[0].id).is_ok());
    assert_eq!(first["draft"]["revision"], 1);
    assert_eq!(first["stored"], 2);
    assert_eq!(first["missing"], 1);
    assert_eq!(first["meta"]["categories"][1], "R&D");
    assert_eq!(second["draft"]["title"], "舊版文章 Legacy & <post>");
    assert!(saved[0].html.contains("attachments/1.bin"));
    assert!(saved[1].html.contains("attachments/3.bin"));
}

#[test]
fn save_failure_is_reported() {
    let mut write = recorder();
    let err = import_with("x.wpost", SAMPLE, &mut write, &mut |_| Err("disk")).unwrap_err();
    assert_eq!(err, "disk");
}

#[test]
fn version1_and_untitled_posts() {
    let bytes = build(
        VERSION1,
        &[
            ("Contents", b"\xEF\xBB\xBF<p>old</p>".to_vec()),
            ("Title", utf16_bom("  ")),
            ("IsPage", utf16_bom("1")),
            ("DatePublished", 0i64.to_le_bytes().to_vec()),
        ],
        &[],
    );
    let post = parse(&bytes).unwrap();
    assert_eq!(post.meta.format, 1);
    assert!(post.meta.is_page);
    assert_eq!(post.meta.published, None);
    assert_eq!(post.html, "<p>old</p>");
    let mut write = recorder();
    let out = import_with(
        "C:\\posts\\My old post.wpost",
        &bytes,
        &mut write,
        &mut |d| Ok(d),
    )
    .unwrap();
    assert_eq!(out["draft"]["title"], "My old post");
}

#[test]
fn lowercase_prefix_braced_guid_and_trailing_slash() {
    let guid = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";
    let html = format!(
        "<img src=\"supportingfilereference://{{{}}}/\"><a href='SupportingFileReference://{}'>",
        guid.to_uppercase(),
        guid
    );
    let bytes = build(
        Uuid::nil(),
        &[("Contents", html.into_bytes())],
        &[(guid, "pic.gif", b"GIF89a....")],
    );
    let post = parse(&bytes).unwrap();
    assert_eq!(post.warnings, ["format-unknown"]);
    assert_eq!(post.files[guid].mime, "image/gif");
    let out = post.convert(&mut |_| Ok("p.gif".into()));
    assert_eq!(out.html, "<img src=\"p.gif\"><a href='p.gif'>");
}

#[test]
fn non_image_and_svg_files_stay_opaque() {
    assert_eq!(
        sniff(b"<svg onload=alert(1)>", "x.svg"),
        "application/octet-stream"
    );
    assert_eq!(sniff(b"RIFF\0\0\0\0WEBPVP8 ", "x"), "image/webp");
    assert_eq!(sniff(b"\0\0\0\x1cftypavif", "x"), "image/avif");
    assert_eq!(sniff(b"%PDF", "doc.PDF"), "application/pdf");
}

#[test]
fn rejects_garbage_truncation_and_missing_contents() {
    assert_eq!(parse(b"").unwrap_err(), "format");
    assert_eq!(parse(b"not a compound file at all").unwrap_err(), "format");
    assert_eq!(parse(&SAMPLE[..SAMPLE.len() / 2]).unwrap_err(), "format");
    let mut flipped = SAMPLE.to_vec();
    for b in flipped.iter_mut().skip(512).step_by(97) {
        *b ^= 0x5A;
    }
    let _ = parse(&flipped); // must not panic
    let no_contents = build(VERSION2, &[("Title", utf16_bom("x"))], &[]);
    assert_eq!(parse(&no_contents).unwrap_err(), "format");
}

#[test]
fn decode_accepts_plain_and_data_url_base64() {
    assert_eq!(decode("aGk=").unwrap(), b"hi");
    assert_eq!(
        decode("data:application/octet-stream;base64,aGk=").unwrap(),
        b"hi"
    );
    assert_eq!(decode("***").unwrap_err(), "format");
}

#[test]
fn summary_is_read_only_preview() {
    let s = parse(SAMPLE).unwrap().summary();
    assert_eq!(s["files"], 2);
    assert_eq!(s["missing"], 1);
    assert_eq!(s["meta"]["title"], "舊版文章 Legacy & <post>");
    assert_eq!(s["meta"]["isPage"], false);
}
