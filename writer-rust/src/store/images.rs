//! Lossless extraction of inline `data:image/...;base64,` URLs from draft HTML.
//!
//! The stored HTML keeps everything except the data URLs themselves; each one
//! is replaced by a reference `[offset, header, sha256]` and its bytes live
//! once in the `blobs` table, so identical pictures in many drafts and in the
//! whole version history are stored a single time. Only canonical base64
//! (strict padding, no whitespace, re-encodes byte for byte) is extracted, so
//! expansion always reproduces the original HTML exactly; anything else simply
//! stays inline.
//!
//! 內嵌圖片抽出與去重：只抽出可逐位元組還原的標準 base64 data URL，
//! 其餘原樣保留，確保 HTML 無損。
use base64::{engine::general_purpose::STANDARD, Engine};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::HashMap, io, rc::Rc};

/// Shorter payloads stay inline: they are cheap and keep small icons
/// searchable as ordinary text in exported HTML.
pub(crate) const MIN_BASE64: usize = 256;

/// One extracted image: where it was cut out of the stored HTML, the exact
/// header text (`data:image/png;base64,`) and the content hash of its bytes.
#[derive(Debug, Clone, PartialEq, Eq, Serialize, Deserialize)]
pub(crate) struct Ref(pub usize, pub String, pub String);

/// HTML with images cut out, the references and the blobs to store.
pub(crate) struct Packed {
    pub html: String,
    pub refs: Vec<Ref>,
    pub blobs: Vec<(String, Vec<u8>)>,
}

impl Packed {
    /// The `images` column value: empty when nothing was extracted.
    pub fn images(&self) -> String {
        encode_refs(&self.refs)
    }
}

pub(crate) fn encode_refs(refs: &[Ref]) -> String {
    if refs.is_empty() {
        String::new()
    } else {
        serde_json::to_string(refs).unwrap_or_default()
    }
}

pub(crate) fn decode_refs(images: &str) -> io::Result<Vec<Ref>> {
    if images.is_empty() {
        return Ok(Vec::new());
    }
    serde_json::from_str(images).map_err(|_| io::ErrorKind::InvalidData.into())
}

pub(crate) fn sha(bytes: &[u8]) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

fn ci(b: &[u8], at: usize, word: &[u8]) -> bool {
    b.get(at..at + word.len())
        .is_some_and(|s| s.eq_ignore_ascii_case(word))
}

fn base64_char(c: u8) -> bool {
    c.is_ascii_alphanumeric() || c == b'+' || c == b'/'
}

/// Parses a canonical base64 image data URL at the start of `s`.
/// Returns `(total length, header length including the comma, bytes)`.
pub(crate) fn data_url(s: &str) -> Option<(usize, usize, Vec<u8>)> {
    let b = s.as_bytes();
    if !ci(b, 0, b"data:") || !ci(b, 5, b"image/") {
        return None;
    }
    let mut i = 11;
    let subtype = i;
    while i < b.len() && (b[i].is_ascii_alphanumeric() || matches!(b[i], b'.' | b'+' | b'-')) {
        i += 1;
    }
    if i == subtype || i - subtype > 64 || !ci(b, i, b";base64,") {
        return None;
    }
    i += 8;
    let head = i;
    while i < b.len() && base64_char(b[i]) {
        i += 1;
    }
    let mut pad = 0;
    while pad < 2 && i < b.len() && b[i] == b'=' {
        i += 1;
        pad += 1;
    }
    let payload = &s[head..i];
    if payload.is_empty() || payload.len() % 4 != 0 {
        return None;
    }
    let bytes = STANDARD.decode(payload).ok()?;
    (STANDARD.encode(&bytes) == payload).then_some((i, head, bytes))
}

/// Cuts every extractable image out of `html`.
pub(crate) fn pack(html: &str) -> Packed {
    let b = html.as_bytes();
    let mut out = String::with_capacity(html.len().min(1 << 16));
    let mut refs = Vec::new();
    let mut blobs: Vec<(String, Vec<u8>)> = Vec::new();
    let (mut copied, mut i) = (0, 0);
    while i + 5 <= b.len() {
        if !matches!(b[i], b'd' | b'D') || !ci(b, i, b"data:") {
            i += 1;
            continue;
        }
        match data_url(&html[i..]) {
            Some((len, head, bytes)) if len - head >= MIN_BASE64 => {
                out.push_str(&html[copied..i]);
                let hash = sha(&bytes);
                refs.push(Ref(out.len(), html[i..i + head].to_owned(), hash.clone()));
                if !blobs.iter().any(|(h, _)| *h == hash) {
                    blobs.push((hash, bytes));
                }
                i += len;
                copied = i;
            }
            _ => i += 5,
        }
    }
    out.push_str(&html[copied..]);
    Packed { html: out, refs, blobs }
}

/// Payloads at most this long are kept in the shared decode cache.
pub(crate) const CACHE_ITEM: usize = 1 << 20;
/// Most payloads kept in one cache, so a whole-library read holds at most
/// `CACHE_ITEMS * CACHE_ITEM` bytes of cached base64 besides its results.
pub(crate) const CACHE_ITEMS: usize = 64;

/// Rebuilds the original HTML; `blob` returns the bytes of a stored picture.
pub(crate) fn unpack(
    html: &str,
    refs: &[Ref],
    cache: &mut HashMap<String, Rc<String>>,
    blob: impl FnMut(&str) -> io::Result<Vec<u8>>,
) -> io::Result<String> {
    unpack_sized(html, refs, cache, blob, |_| None)
}

/// [`unpack`] that also knows each blob's byte length (`len`, `None` when
/// unknown). With every length known the result is allocated once at its
/// exact final size, so a multi-megabyte draft never doubles its buffer while
/// pictures are appended; only one decoded picture is alive at a time, and
/// the cache keeps small payloads only, so reading a large library or the
/// long history of a large draft does not pin every picture in memory.
pub(crate) fn unpack_sized(
    html: &str,
    refs: &[Ref],
    cache: &mut HashMap<String, Rc<String>>,
    mut blob: impl FnMut(&str) -> io::Result<Vec<u8>>,
    mut len: impl FnMut(&str) -> Option<usize>,
) -> io::Result<String> {
    if refs.is_empty() {
        return Ok(html.to_owned());
    }
    let mut at = 0;
    let mut total = Some(html.len());
    for Ref(offset, head, hash) in refs {
        if *offset < at || *offset > html.len() || !html.is_char_boundary(*offset) {
            return Err(io::ErrorKind::InvalidData.into());
        }
        at = *offset;
        let n = match cache.get(hash) {
            Some(p) => Some(p.len()),
            None => len(hash).map(|bytes| bytes.div_ceil(3) * 4),
        };
        total = total.zip(n).and_then(|(t, n)| t.checked_add(head.len())?.checked_add(n));
    }
    let mut out = String::with_capacity(total.unwrap_or(html.len()));
    let mut at = 0;
    for Ref(offset, head, hash) in refs {
        out.push_str(&html[at..*offset]);
        out.push_str(head);
        match cache.get(hash) {
            Some(p) => out.push_str(p),
            None => {
                let p = STANDARD.encode(blob(hash)?);
                out.push_str(&p);
                if p.len() <= CACHE_ITEM && cache.len() < CACHE_ITEMS {
                    cache.insert(hash.clone(), Rc::new(p));
                }
            }
        }
        at = *offset;
    }
    out.push_str(&html[at..]);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn picture(seed: u8, len: usize) -> (String, Vec<u8>) {
        let bytes: Vec<u8> = (0..len).map(|i| (i as u8).wrapping_mul(31) ^ seed).collect();
        (STANDARD.encode(&bytes), bytes)
    }

    fn roundtrip(html: &str) -> Packed {
        let p = pack(html);
        let store: HashMap<_, _> = p.blobs.iter().cloned().collect();
        let back = unpack(&p.html, &p.refs, &mut HashMap::new(), |h| {
            store.get(h).cloned().ok_or(io::ErrorKind::NotFound.into())
        })
        .unwrap();
        assert_eq!(back, html);
        p
    }

    #[test]
    fn extracts_and_dedups_canonical_images() {
        let (a, _) = picture(1, 600);
        let (b, _) = picture(2, 600);
        let html = format!(
            "<p>前</p><img src=\"data:image/png;base64,{a}\"><img src='DATA:Image/PNG;BASE64,{a}'>\
             <div style=\"background:url(data:image/webp;base64,{b})\">後</div>"
        );
        let p = roundtrip(&html);
        assert_eq!(p.refs.len(), 3);
        assert_eq!(p.blobs.len(), 2);
        assert!(!p.html.contains(&a) && !p.html.contains(&b));
        assert_eq!(p.refs[1].1, "DATA:Image/PNG;BASE64,");
    }

    #[test]
    fn non_canonical_or_small_payloads_stay_inline() {
        let (a, _) = picture(3, 600);
        // Cut off a 4-character boundary so neither half is a valid payload.
        let wrapped = format!("{}\n{}", &a[..401], &a[401..]);
        let unpadded = a.trim_end_matches('=').to_owned() + "A";
        let cases = [
            format!("<img src=\"data:image/png;base64,{wrapped}\">"),
            format!("<img src=\"data:image/png;base64,{unpadded}\">"),
            "<img src=\"data:image/gif;base64,R0lGODlhAQABAAAAACw=\">".to_owned(),
            format!("<img src=\"data:text/plain;base64,{a}\">"),
            format!("<img src=\"data:image/svg+xml;utf8,<svg>{a}</svg>\">"),
            "data:data:image/".to_owned(),
        ];
        for html in cases {
            assert!(roundtrip(&html).refs.is_empty(), "{html}");
        }
    }

    #[test]
    fn trailing_text_and_multibyte_neighbours_survive() {
        let (a, _) = picture(4, 900);
        let html = format!("中data:image/jpeg;base64,{a}==文data:image/jpeg;base64,{a}");
        let p = roundtrip(&html);
        assert_eq!(p.blobs.len(), 1);
        // The first URL is followed by stray `==`, so only the second is cut out.
        assert_eq!(p.refs.len(), 1);
    }

    #[test]
    fn corrupt_reference_is_rejected() {
        let refs = vec![Ref(10, "data:image/png;base64,".into(), "x".into())];
        let err = unpack("short", &refs, &mut HashMap::new(), |_| Ok(vec![1])).unwrap_err();
        assert_eq!(err.kind(), io::ErrorKind::InvalidData);
        assert!(decode_refs("{bad").is_err());
        assert!(decode_refs("").unwrap().is_empty());
    }
}
