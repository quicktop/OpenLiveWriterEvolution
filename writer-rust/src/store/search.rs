//! Plain-text extraction, query parsing and excerpts for the FTS5 index.
//!
//! The index uses the `trigram` tokenizer so Chinese, Japanese and other text
//! without spaces is searchable by substring. Terms of three or more
//! characters go through `MATCH` (ranked with bm25); shorter terms, common in
//! Chinese, fall back to `LIKE` on the same table.
//!
//! 全文檢索：trigram 分詞讓中文可依子字串搜尋；少於三字的詞改用 LIKE。
use rusqlite::types::Value;

const BLOCK: &[&str] = &[
    "address", "article", "aside", "blockquote", "br", "dd", "div", "dl", "dt", "figcaption",
    "figure", "footer", "h1", "h2", "h3", "h4", "h5", "h6", "header", "hr", "img", "li", "main",
    "nav", "ol", "p", "pre", "section", "table", "td", "th", "tr", "ul",
];

fn entity(s: &str) -> Option<(char, usize)> {
    let semi = s.as_bytes().iter().take(12).position(|&c| c == b';')?;
    let name = &s[1..semi];
    let c = match name {
        "amp" => '&',
        "lt" => '<',
        "gt" => '>',
        "quot" => '"',
        "apos" => '\'',
        "nbsp" => ' ',
        _ => {
            let n = name.strip_prefix('#')?;
            let code = match n.strip_prefix(['x', 'X']) {
                Some(hex) => u32::from_str_radix(hex, 16).ok()?,
                None => n.parse().ok()?,
            };
            char::from_u32(code)?
        }
    };
    Some((c, semi + 1))
}

/// Visible text of an HTML fragment: tags, comments, scripts and styles are
/// dropped, common entities decoded and whitespace collapsed.
pub(crate) fn text(html: &str) -> String {
    let b = html.as_bytes();
    let mut out = String::with_capacity(html.len() / 2);
    let mut i = 0;
    while i < b.len() {
        match b[i] {
            b'<' if html[i..].starts_with("<!--") => {
                i = html[i + 4..].find("-->").map_or(b.len(), |e| i + 4 + e + 3);
                out.push(' ');
            }
            b'<' if b
                .get(i + 1)
                .is_some_and(|c| c.is_ascii_alphabetic() || matches!(c, b'/' | b'!' | b'?')) =>
            {
                let (tag, end) = match html[i..].find('>') {
                    Some(e) => (&html[i + 1..i + e], i + e + 1),
                    None => (&html[i + 1..], b.len()),
                };
                let closing = tag.starts_with('/');
                let name = tag
                    .trim_start_matches('/')
                    .bytes()
                    .take_while(u8::is_ascii_alphanumeric)
                    .map(|c| c.to_ascii_lowercase() as char)
                    .collect::<String>();
                i = end;
                if !closing && (name == "script" || name == "style") {
                    let close = format!("</{name}");
                    i = html[i..]
                        .to_ascii_lowercase()
                        .find(&close)
                        .map_or(b.len(), |p| {
                            let p = i + p;
                            html[p..].find('>').map_or(b.len(), |e| p + e + 1)
                        });
                }
                if BLOCK.contains(&name.as_str()) {
                    out.push(' ');
                }
            }
            b'&' => match entity(&html[i..]) {
                Some((c, len)) => {
                    out.push(c);
                    i += len;
                }
                None => {
                    out.push('&');
                    i += 1;
                }
            },
            _ => {
                let c = html[i..].chars().next().unwrap_or(' ');
                out.push(c);
                i += c.len_utf8();
            }
        }
    }
    out.split_whitespace().collect::<Vec<_>>().join(" ")
}

/// Search terms: whitespace separated, at most 16, each at most 128 chars.
pub(crate) fn terms(query: &str) -> Vec<String> {
    query
        .split_whitespace()
        .take(16)
        .map(|t| t.chars().take(128).collect())
        .collect()
}

fn like(term: &str) -> String {
    let mut s = String::from("%");
    for c in term.chars() {
        if matches!(c, '%' | '_' | '\\') {
            s.push('\\');
        }
        s.push(c);
    }
    s.push('%');
    s
}

/// `SELECT id,rank,updated ... ORDER BY` for every match, without titles or
/// bodies: sorting must never carry article text. With no terms only the
/// covering index `drafts_by_updated` is read.
/// One pass also gives [`super::index_page`] both the total and the page.
/// 排序階段只帶 id、排名與時間，不帶內文；一次掃描即可取得總數與分頁順序。
pub(crate) fn matches(terms: &[String]) -> (String, Vec<Value>) {
    if terms.is_empty() {
        return (
            "SELECT id,0 AS rank,updated FROM drafts ORDER BY updated DESC,id".into(),
            Vec::new(),
        );
    }
    let long: Vec<String> = terms
        .iter()
        .filter(|t| t.chars().count() >= 3)
        .map(|t| format!("\"{}\"", t.replace('"', "\"\"")))
        .collect();
    let ranked = !long.is_empty();
    let mut sql = format!(
        "SELECT d.id AS id,{} AS rank,d.updated AS updated \
         FROM search JOIN docs m ON m.n=search.rowid JOIN drafts d ON d.id=m.id WHERE 1",
        if ranked { "bm25(search)" } else { "0" }
    );
    let mut values = Vec::new();
    if ranked {
        sql.push_str(" AND search MATCH ?");
        values.push(Value::Text(long.join(" AND ")));
    }
    for t in terms.iter().filter(|t| t.chars().count() < 3) {
        sql.push_str(" AND (search.title LIKE ? ESCAPE '\\' OR search.body LIKE ? ESCAPE '\\')");
        let pattern = like(t);
        values.push(Value::Text(pattern.clone()));
        values.push(Value::Text(pattern));
    }
    sql.push_str(if ranked {
        " ORDER BY bm25(search),d.updated DESC,d.id"
    } else {
        " ORDER BY d.updated DESC,d.id"
    });
    (sql, values)
}

fn paged(columns: &str, joins: &str, terms: &[String], offset: u64, limit: u64) -> (String, Vec<Value>) {
    let (inner, mut values) = matches(terms);
    values.push(Value::Integer(limit.min(i64::MAX as u64) as i64));
    values.push(Value::Integer(offset.min(i64::MAX as u64) as i64));
    // CROSS JOIN keeps the page as the outer loop: only its rows are fetched.
    let sql = format!(
        "SELECT {columns} FROM ({inner} LIMIT ? OFFSET ?) p CROSS JOIN drafts d ON d.id=p.id{joins} \
         ORDER BY p.rank,p.updated DESC,p.id"
    );
    (sql, values)
}

/// Builds the paged search statement and its parameters. Without terms only
/// the start of each body is read (enough for [`excerpt`]).
pub(crate) fn statement(terms: &[String], offset: u64, limit: u64) -> (String, Vec<Value>) {
    let body = if terms.is_empty() {
        "COALESCE(substr(s.body,1,400),'')"
    } else {
        "COALESCE(s.body,'')"
    };
    paged(
        &format!("d.id,d.title,d.updated,d.revision,{body}"),
        " LEFT JOIN docs m ON m.id=d.id LEFT JOIN search s ON s.rowid=m.n",
        terms,
        offset,
        limit,
    )
}

/// Paged `id,title,updated,revision` of all drafts without any body text.
pub(crate) fn summaries(offset: u64, limit: u64) -> (String, Vec<Value>) {
    paged("d.id,d.title,d.updated,d.revision", "", &[], offset, limit)
}

fn fold(c: char) -> char {
    let mut l = c.to_lowercase();
    match (l.next(), l.next()) {
        (Some(x), None) => x,
        _ => c,
    }
}

fn caseless(c: char) -> bool {
    c.to_lowercase().eq(c.to_uppercase())
}

fn match_at(body: &str, byte: usize, term: &[char]) -> bool {
    let mut chars = body[byte..].chars();
    term.iter().all(|&want| chars.next().is_some_and(|c| fold(c) == want))
}

/// A short window of `body` around the first hit of any term, or its start.
/// Caseless terms (CJK, digits) use substring search; others fold as they
/// scan. Long articles are not copied into a `Vec<char>` first.
/// 長文摘要：無大小寫的詞直接找子字串，其餘逐字折疊；不必先複製整篇字元。
pub(crate) fn excerpt(body: &str, terms: &[String]) -> String {
    const BEFORE: usize = 40;
    const LENGTH: usize = 160;
    let parsed: Vec<(&str, Vec<char>)> = terms
        .iter()
        .map(|t| (t.as_str(), t.chars().map(fold).collect::<Vec<_>>()))
        .filter(|(_, t)| !t.is_empty())
        .collect();
    let mut hit = None;
    if !parsed.is_empty() {
        let mut uncased_byte = None;
        for (raw, folded) in &parsed {
            if folded.iter().copied().all(caseless) {
                if let Some(byte) = body.find(raw) {
                    uncased_byte = Some(uncased_byte.map_or(byte, |prev: usize| prev.min(byte)));
                }
            }
        }
        if let Some(byte) = uncased_byte {
            hit = Some(body[..byte].chars().count());
        }
        let cased: Vec<&[char]> = parsed
            .iter()
            .filter(|(_, folded)| !folded.iter().copied().all(caseless))
            .map(|(_, folded)| folded.as_slice())
            .collect();
        if !cased.is_empty() {
            for (i, (byte, _)) in body.char_indices().enumerate() {
                if hit.is_some_and(|h| i >= h) {
                    break;
                }
                if cased.iter().any(|term| match_at(body, byte, term)) {
                    hit = Some(i);
                    break;
                }
            }
        }
    }
    let total = body.chars().count();
    let start = hit.map_or(0, |h| h.saturating_sub(BEFORE));
    let end = (start + LENGTH).min(total);
    let start = end.saturating_sub(LENGTH).min(start);
    let mut s: String = body.chars().skip(start).take(end - start).collect();
    if start > 0 {
        s.insert(0, '…');
    }
    if end < total {
        s.push('…');
    }
    s
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn text_drops_markup_and_decodes_entities() {
        let html = "<!-- wp:paragraph --><p>Hello&nbsp;<b>Wor</b>ld &amp; 中文&#x4E2D;&#25991;</p>\
                    <script>var x='<p>hidden</p>';</script><STYLE>p{}</STYLE><p>a < b &bogus; c</p>\
                    <img src=x alt=y><li>one</li><li>two</li>";
        assert_eq!(
            text(html),
            "Hello World & 中文中文 a < b &bogus; c one two"
        );
        assert_eq!(text("<p>unterminated <b"), "unterminated");
        assert_eq!(text("<!-- open"), "");
    }

    #[test]
    fn terms_and_like_escaping() {
        assert_eq!(terms("  a  中文 \t\"x\" "), vec!["a", "中文", "\"x\""]);
        assert_eq!(like("50%_a\\"), "%50\\%\\_a\\\\%");
        let (sql, values) = statement(&terms("寫作 hello \"q\"uote"), 20, 10);
        assert!(sql.contains("MATCH") && sql.contains("LIKE") && sql.contains("bm25"));
        assert_eq!(values.len(), 5);
        assert_eq!(values[0], Value::Text("\"hello\" AND \"\"\"q\"\"uote\"".into()));
    }

    #[test]
    fn excerpt_centres_on_the_first_hit() {
        let body = format!("{}關鍵字{}", "前".repeat(100), "後".repeat(300));
        let e = excerpt(&body, &["關鍵字".into()]);
        assert!(e.starts_with('…') && e.ends_with('…') && e.contains("關鍵字"));
        assert_eq!(e.chars().count(), 162);
        assert_eq!(excerpt("Short TEXT", &["text".into()]), "Short TEXT");
        assert_eq!(excerpt("abc", &[]), "abc");
    }

    /// Previous excerpt: fold every character of a collected `Vec<char>`.
    /// Kept as the oracle for long bodies, mixed case and window edges.
    fn excerpt_oracle(body: &str, terms: &[String]) -> String {
        const BEFORE: usize = 40;
        const LENGTH: usize = 160;
        let chars: Vec<char> = body.chars().collect();
        let terms: Vec<Vec<char>> = terms
            .iter()
            .map(|t| t.chars().map(fold).collect())
            .filter(|t: &Vec<char>| !t.is_empty())
            .collect();
        let hit = if terms.is_empty() {
            None
        } else {
            (0..chars.len()).find(|&i| {
                terms.iter().any(|t| {
                    chars.len() - i >= t.len() && t.iter().zip(&chars[i..]).all(|(&a, &b)| a == fold(b))
                })
            })
        };
        let start = hit.map_or(0, |h| h.saturating_sub(BEFORE));
        let end = (start + LENGTH).min(chars.len());
        let start = end.saturating_sub(LENGTH).min(start);
        let mut s: String = chars[start..end].iter().collect();
        if start > 0 {
            s.insert(0, '…');
        }
        if end < chars.len() {
            s.push('…');
        }
        s
    }

    #[test]
    fn excerpt_matches_oracle_on_long_mixed_and_edge_bodies() {
        let long = format!("{}長文關鍵字{}", "軟體與 editor 可以 WordPress。".repeat(8_000), "尾".repeat(80));
        let cases: &[(&str, &[&str])] = &[
            (&long, &["長文關鍵字"]),
            (&long, &["wordpress"]),
            (&long, &["無此詞"]),
            (&long, &["WordPress", "長文關鍵字"]),
            ("Short TEXT and more", &["text"]),
            ("前綴關鍵字", &["關鍵字"]),
            (&format!("{}終點", "甲".repeat(30)), &["終點"]),
            ("abc", &[]),
            ("", &["x"]),
            ("İstanbul", &["istanbul"]),
        ];
        for (body, terms) in cases {
            let terms: Vec<String> = terms.iter().map(|t| (*t).to_string()).collect();
            assert_eq!(excerpt(body, &terms), excerpt_oracle(body, &terms), "{terms:?}");
        }
        let near_end = format!("{}HIT{}", "a".repeat(200), "b".repeat(10));
        let e = excerpt(&near_end, &["hit".into()]);
        assert_eq!(e, excerpt_oracle(&near_end, &["hit".into()]));
        assert!(e.starts_with('…') && !e.ends_with('…') && e.contains("HIT"));
    }
}
