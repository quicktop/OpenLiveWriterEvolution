//! What a lost WordPress response may legitimately look like.
//!
//! The submitted payload is kept only as digests. Next to them this record holds
//! the few values WordPress is known to normalise (slug, status, date), so a
//! read-only check can tell its own rewriting from somebody else's edit:
//!
//! * categories and tags are sets; order carries no meaning;
//! * a slug is sanitised, percent-encoded and made unique with `-2`, `-3`, ...;
//! * a cleared date becomes the moment of the write;
//! * a schedule that has passed is published with the same date;
//! * `meta` also lists registered keys that were never sent.
//!
//! Title, content, excerpt, password, author, media and privacy stay exact.
//! Anything that cannot be decided is a mismatch, which keeps the send pending.
//!
//! 發布回應遺失時的唯讀核對：只接受 WordPress 已知的正規化結果，其餘一律維持待確認。
use super::{advanced, digest};
use reqwest::blocking::Response;
use serde::{Deserialize, Serialize};
use serde_json::{json, Map, Value};
use std::collections::BTreeSet;

/// Clock difference tolerated between the site and this computer or a proxy.
const SKEW: i64 = 300;
/// WordPress publishes a schedule less than a minute away at once.
const EARLY: i64 = 60;
/// `post_date` and `post_modified` are read separately during one write.
const SAME_WRITE: i64 = 10;
/// Highest `-N` accepted as a uniqueness suffix; `-2024` is somebody's choice.
const MAX_SUFFIX: u32 = 99;

#[derive(Default, Serialize, Deserialize)]
#[serde(default)]
pub(crate) struct Proof {
    /// Digest of every submitted field that must come back unchanged.
    exact: String,
    fields: Vec<String>,
    meta: Vec<String>,
    status: String,
    slug: Option<String>,
    /// A submitted `date_gmt`: `Some("")` cleared it.
    date: Option<String>,
    /// Date the article is due at, submitted or already on the site.
    due: Option<String>,
    before_date: Option<String>,
    update: bool,
    before_modified: Option<String>,
    /// The article already looked like this result before the write.
    before_same: bool,
    /// Site clock (HTTP `Date`) before a new article was sent.
    after: Option<i64>,
}

impl Proof {
    /// `before` is the checked remote item of an update.
    pub(crate) fn new(body: &Value, before: Option<&Value>, after: Option<i64>) -> Option<Self> {
        let sent = body.as_object()?;
        let text = |v: &Value| v.as_str().map(str::to_owned);
        let date = sent.get("date_gmt").map(|v| text(v).unwrap_or_default());
        let before_date = before.and_then(|b| text(&b["date_gmt"]));
        let mut proof = Proof {
            fields: sent.keys().filter(|k| !matches!(k.as_str(), "status" | "slug" | "date_gmt")).cloned().collect(),
            meta: sent.get("meta").and_then(Value::as_object).into_iter().flat_map(|m| m.keys().cloned()).collect(),
            status: text(&body["status"])?,
            slug: sent.get("slug").and_then(text),
            due: date.clone().or_else(|| before_date.clone()),
            date,
            before_date,
            update: before.is_some(),
            after: after.filter(|_| before.is_none()),
            ..Default::default()
        };
        proof.exact = proof.project(body, |v| Some(v))?;
        proof.before_same = before.is_some_and(|b| proof.matches(b));
        proof.before_modified = before.and_then(|b| text(&b["modified_gmt"]));
        Some(proof)
    }

    /// Digest of the exact fields; `raw` unwraps `{raw, rendered}` text.
    fn project(&self, item: &Value, raw: fn(&Value) -> Option<&Value>) -> Option<String> {
        let mut out = Map::new();
        for key in &self.fields {
            let value = item.get(key)?;
            let value = match key.as_str() {
                "title" | "content" | "excerpt" => raw(value)?.clone(),
                "categories" | "tags" => {
                    let set: Option<BTreeSet<u64>> = value.as_array()?.iter().map(Value::as_u64).collect();
                    json!(set?)
                }
                "meta" => {
                    let picked: Option<Map<String, Value>> =
                        self.meta.iter().map(|k| Some((k.clone(), value.get(k)?.clone()))).collect();
                    Value::Object(picked?)
                }
                _ => value.clone(),
            };
            out.insert(key.clone(), value);
        }
        Some(digest(Value::Object(out).to_string().as_bytes()))
    }

    pub(crate) fn matches(&self, item: &Value) -> bool {
        self.project(item, |v| v.get("raw")).as_deref() == Some(self.exact.as_str())
            && self.status_matches(item)
            && self.date_matches(item)
            && self.slug_matches(item)
            && self.recent(item)
    }

    fn status_matches(&self, item: &Value) -> bool {
        let Some(status) = item["status"].as_str() else { return false };
        if status == self.status {
            return true;
        }
        // Publishing on time changes no modification date, so an unchanged one
        // means the schedule passed without our update.
        self.status == "future"
            && status == "publish"
            && self.due.is_some()
            && item["date_gmt"].as_str() == self.due.as_deref()
            && self.due.as_deref().and_then(seconds)
                .zip(seconds(&advanced::now_gmt()))
                .is_some_and(|(due, now)| due <= now + EARLY)
            && (self.before_modified.is_none() || item["modified_gmt"].as_str() != self.before_modified.as_deref())
    }

    fn date_matches(&self, item: &Value) -> bool {
        let Some(sent) = self.date.as_deref() else { return true };
        let remote = item["date_gmt"].as_str();
        if !sent.is_empty() {
            return remote == Some(sent);
        }
        remote != self.before_date.as_deref()
            && remote.and_then(seconds)
                .zip(item["modified_gmt"].as_str().and_then(seconds))
                .is_some_and(|(date, modified)| (date - modified).abs() <= SAME_WRITE)
    }

    fn slug_matches(&self, item: &Value) -> bool {
        let Some(sent) = self.slug.as_deref() else { return true };
        let Some(remote) = item["slug"].as_str() else { return false };
        if remote == sent {
            return true;
        }
        if self.before_same || remote.is_empty() {
            return false;
        }
        let public = item["status"] != "draft";
        // Without a slug, publishing derives one from the (already equal) title.
        let source = if sent.is_empty() && public { item["title"]["raw"].as_str().unwrap_or("") } else { sent };
        // Only normalise the requested slug. Rewriting the returned slug can
        // turn a different permalink into an apparent match.
        let wanted = sanitize(source);
        let remote = remote.to_ascii_lowercase();
        // An automatically numbered copy needs a known post identity or a
        // site clock against which recent() can check this new post.
        let numbered = self.update
            || (self.after.is_some() && self.date.as_deref().unwrap_or("").is_empty());
        !wanted.is_empty()
            && (remote == wanted
                || public && numbered && remote.strip_prefix(&wanted).and_then(|v| v.strip_prefix('-')).is_some_and(|n| {
                    !n.starts_with('0')
                        && n.bytes().all(|c| c.is_ascii_digit())
                        && n.parse().is_ok_and(|n: u32| (2..=MAX_SUFFIX).contains(&n))
                }))
    }

    /// An article last changed before the send began cannot be the new one.
    /// With a chosen date WordPress reports that date instead, which says nothing.
    fn recent(&self, item: &Value) -> bool {
        let Some(after) = self.after.filter(|_| self.date.as_deref().unwrap_or("").is_empty()) else { return true };
        item["modified_gmt"].as_str().and_then(seconds).is_some_and(|m| m + SKEW >= after)
    }
}

/// Site clock from the HTTP `Date` header (`Sun, 06 Nov 1994 08:49:37 GMT`).
pub(crate) fn clock(r: &Response) -> Option<i64> {
    http_date(r.headers().get("date")?.to_str().ok()?)
}
fn http_date(text: &str) -> Option<i64> {
    let p: Vec<_> = text.split_ascii_whitespace().collect();
    let [_, day, month, year, time, "GMT"] = p[..] else { return None };
    let month = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        .iter().position(|m| *m == month)? + 1;
    seconds(&format!("{year}-{month:02}-{day}T{time}"))
}

/// Unix seconds of a UTC `YYYY-MM-DDTHH:MM:SS`.
fn seconds(date: &str) -> Option<i64> {
    if !advanced::valid_date(date) {
        return None;
    }
    let n = |r: std::ops::Range<usize>| date[r].parse::<i64>().ok();
    let (y, m, d) = (n(0..4)?, n(5..7)?, n(8..10)?);
    // Howard Hinnant's days_from_civil, for years after 1970.
    let y = if m <= 2 { y - 1 } else { y };
    let (era, yoe) = (y / 400, y % 400);
    let doy = (153 * ((m + 9) % 12) + 2) / 5 + d - 1;
    let days = era * 146_097 + yoe * 365 + yoe / 4 - yoe / 100 + doy - 719_468;
    Some(days * 86_400 + n(11..13)? * 3600 + n(14..16)? * 60 + n(17..19)?)
}

/// The locale-independent part of WordPress `sanitize_title`. Markup, entities
/// and accent or script transliteration are not reproduced: such slugs simply
/// do not match.
fn sanitize(text: &str) -> String {
    let mut encoded = String::new();
    for c in unescape(text).to_lowercase().chars() {
        let mut part = String::new();
        if c.is_ascii() {
            part.push(c);
        } else {
            for b in c.encode_utf8(&mut [0; 4]).bytes() {
                part.push_str(&format!("%{b:02x}"));
            }
        }
        // `post_name` holds 200 bytes; WordPress cuts between characters.
        if encoded.len() + part.len() > 200 {
            break;
        }
        encoded.push_str(&part);
    }
    let mut out = String::new();
    for c in encoded.chars() {
        match c {
            'a'..='z' | '0'..='9' | '_' | '%' => out.push(c),
            '-' | '.' | '/' | ' ' | '\t' | '\r' | '\n' if !out.ends_with('-') => out.push('-'),
            _ => {}
        }
    }
    out.trim_matches('-').to_owned()
}

/// Decode `%xx`; text that is not valid UTF-8 afterwards is left alone.
/// A bare `%` is dropped, as WordPress does.
fn unescape(text: &str) -> String {
    let (b, mut out, mut i) = (text.as_bytes(), vec![], 0);
    while i < b.len() {
        if b[i] != b'%' {
            out.push(b[i]);
            i += 1;
            continue;
        }
        let hex = |at: usize| b.get(at).and_then(|c| (*c as char).to_digit(16));
        if let (Some(high), Some(low)) = (hex(i + 1), hex(i + 2)) {
            out.push((high * 16 + low) as u8);
            i += 3;
        } else {
            i += 1;
        }
    }
    String::from_utf8(out).unwrap_or_else(|_| text.replace('%', ""))
}

#[test]
fn schedule_already_elapsed_when_reconciling() {
    let sent = json!({"status":"future","date_gmt":"2020-01-01T00:00:00"});
    let proof = Proof::new(&sent, None, None).unwrap();
    let mut posted = sent;
    posted["status"] = json!("publish");
    assert!(proof.matches(&posted));
    posted["date_gmt"] = json!("2020-01-01T00:00:01");
    assert!(!proof.matches(&posted));
}

#[test]
fn slugs_follow_wordpress() {
    for (from, to) in [
        ("My First Post", "my-first-post"),
        ("  A.b/c -- D_e!  ", "a-b-c-d_e"),
        ("100% sure", "100-sure"),
        ("測試", "%e6%b8%ac%e8%a9%a6"),
        ("%E6%B8%AC%e8%a9%a6", "%e6%b8%ac%e8%a9%a6"),
        ("!?", ""),
    ] {
        assert_eq!(sanitize(from), to, "{from}");
        assert_eq!(sanitize(to), to);
    }
    let long = sanitize(&"測".repeat(40));
    assert_eq!(long.len(), 198);
    assert_eq!(sanitize(&long), long);
}
#[test]
fn times_are_read_strictly() {
    for t in [0, 951_782_400, 1_709_164_799, 1_709_251_200, 4_102_444_800] {
        assert_eq!(seconds(&advanced::gmt(t as u64)), Some(t));
    }
    assert_eq!(http_date("Sun, 06 Nov 1994 08:49:37 GMT"), Some(784_111_777));
    for bad in ["", "now", "Sun, 06 Nov 1994 08:49:37 CET", "Sun, 6 Foo 1994 08:49:37 GMT"] {
        assert_eq!(http_date(bad), None);
    }
}
