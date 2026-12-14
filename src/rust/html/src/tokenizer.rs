//! Lossless HTML tokenizer. Every byte of the input belongs to exactly one token, so
//! concatenating the token spans in order always reproduces the source unchanged.
//! Tag and attribute names are lowercased for analysis only; output always copies spans.

use std::ops::Range;

use crate::IssueKind;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TokenKind {
    /// Character data outside markup, entities left encoded.
    Text,
    StartTag,
    EndTag,
    /// `<!-- ... -->`, including Gutenberg delimiters and `<!--more-->`.
    Comment,
    /// `<![CDATA[ ... ]]>` inside SVG or MathML.
    Cdata,
    Doctype,
    /// Markup a browser would treat as a bogus comment or drop: `<?...>`, `<!x>`, `</>`, unterminated constructs.
    Bogus,
    /// Contents of script, style, textarea, title and other raw text elements.
    RawText,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Attribute {
    /// ASCII-lowercased name.
    pub name: String,
    /// Byte range of the raw value without quotes; entities are not decoded.
    pub value: Option<Range<usize>>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Token {
    pub kind: TokenKind,
    pub span: Range<usize>,
    /// ASCII-lowercased tag name for StartTag and EndTag, otherwise empty.
    pub name: String,
    pub self_closing: bool,
    pub attributes: Vec<Attribute>,
}

impl Token {
    pub fn text<'a>(&self, source: &'a str) -> &'a str {
        &source[self.span.clone()]
    }

    pub fn attribute<'a>(&self, source: &'a str, name: &str) -> Option<&'a str> {
        self.attributes
            .iter()
            .find(|a| a.name == name)
            .map(|a| a.value.clone().map_or("", |r| &source[r]))
    }

    fn simple(kind: TokenKind, span: Range<usize>) -> Token {
        Token { kind, span, name: String::new(), self_closing: false, attributes: Vec::new() }
    }
}

/// Elements whose contents the HTML parser reads as text up to the matching end tag.
const RAW_TEXT: &[&str] = &[
    "script", "style", "textarea", "title", "xmp", "iframe", "noembed", "noframes", "noscript",
];

/// HTML start tags that end SVG/MathML parsing, plus integration points we do not model.
const FOREIGN_BREAKOUT: &[&str] = &[
    "b", "big", "blockquote", "body", "br", "center", "code", "dd", "div", "dl", "dt", "em",
    "embed", "h1", "h2", "h3", "h4", "h5", "h6", "head", "hr", "i", "img", "li", "listing",
    "menu", "meta", "nobr", "ol", "p", "pre", "ruby", "s", "small", "span", "strong", "strike",
    "sub", "sup", "table", "tt", "u", "ul", "var", "font", "foreignobject", "annotation-xml",
];

pub fn is_space(b: u8) -> bool {
    matches!(b, b' ' | b'\t' | b'\n' | b'\r' | 0x0C)
}

pub fn is_space_only(text: &str) -> bool {
    text.bytes().all(is_space)
}

pub fn tokenize(src: &str) -> (Vec<Token>, Vec<(IssueKind, usize)>) {
    let b = src.as_bytes();
    let n = b.len();
    let mut tokens = Vec::new();
    let mut issues = Vec::new();
    let mut text_start = 0;
    let mut i = 0;
    let mut foreign = 0usize;

    while i < n {
        if b[i] != b'<' {
            i += 1;
            continue;
        }
        let parsed = match b.get(i + 1).copied() {
            Some(b'!') => Some(declaration(src, i, foreign > 0, &mut issues)),
            Some(b'?') => {
                issues.push((IssueKind::BogusMarkup, i));
                Some(until_gt(src, i, &mut issues))
            }
            Some(b'/') => match b.get(i + 2).copied() {
                Some(c) if c.is_ascii_alphabetic() => Some(tag(src, i, true, &mut issues)),
                Some(b'>') => {
                    issues.push((IssueKind::BogusMarkup, i));
                    Some((Token::simple(TokenKind::Bogus, i..i + 3), i + 3))
                }
                Some(_) => {
                    issues.push((IssueKind::BogusMarkup, i));
                    Some(until_gt(src, i, &mut issues))
                }
                None => None,
            },
            Some(c) if c.is_ascii_alphabetic() => Some(tag(src, i, false, &mut issues)),
            _ => None,
        };
        let Some((token, end)) = parsed else {
            i += 1;
            continue;
        };
        if text_start < i {
            tokens.push(Token::simple(TokenKind::Text, text_start..i));
        }
        let kind = token.kind;
        let name = token.name.clone();
        let self_closing = token.self_closing;
        tokens.push(token);
        i = end;
        text_start = end;

        match kind {
            TokenKind::StartTag if foreign > 0 => {
                if FOREIGN_BREAKOUT.contains(&name.as_str()) {
                    issues.push((IssueKind::ForeignContent, tokens.last().unwrap().span.start));
                }
                if (name == "svg" || name == "math") && !self_closing {
                    foreign += 1;
                }
            }
            TokenKind::StartTag if name == "svg" || name == "math" => {
                if !self_closing {
                    foreign += 1;
                }
            }
            TokenKind::StartTag if name == "plaintext" => {
                issues.push((IssueKind::Plaintext, tokens.last().unwrap().span.start));
                if i < n {
                    tokens.push(Token::simple(TokenKind::RawText, i..n));
                }
                i = n;
                text_start = n;
            }
            // The HTML parser ignores the slash on these, so the raw text always follows.
            TokenKind::StartTag if RAW_TEXT.contains(&name.as_str()) => {
                let close = find_end_tag(b, i, &name);
                let stop = close.unwrap_or(n);
                if close.is_none() {
                    issues.push((IssueKind::UnterminatedRawText, tokens.last().unwrap().span.start));
                }
                if i < stop {
                    tokens.push(Token::simple(TokenKind::RawText, i..stop));
                }
                i = stop;
                text_start = stop;
            }
            TokenKind::EndTag if foreign > 0 && (name == "svg" || name == "math") => foreign -= 1,
            _ => {}
        }
    }
    if text_start < n {
        tokens.push(Token::simple(TokenKind::Text, text_start..n));
    }
    (tokens, issues)
}

/// Finds `</name` followed by whitespace, `/` or `>`, ASCII case-insensitively.
fn find_end_tag(b: &[u8], from: usize, name: &str) -> Option<usize> {
    let name = name.as_bytes();
    let mut j = from;
    while j + 2 + name.len() <= b.len() {
        if b[j] == b'<' && b[j + 1] == b'/' && b[j + 2..j + 2 + name.len()].eq_ignore_ascii_case(name) {
            match b.get(j + 2 + name.len()).copied() {
                Some(c) if is_space(c) || c == b'/' || c == b'>' => return Some(j),
                _ => {}
            }
        }
        j += 1;
    }
    None
}

fn until_gt(src: &str, i: usize, issues: &mut Vec<(IssueKind, usize)>) -> (Token, usize) {
    match src[i..].find('>') {
        Some(p) => (Token::simple(TokenKind::Bogus, i..i + p + 1), i + p + 1),
        None => {
            issues.push((IssueKind::UnterminatedTag, i));
            (Token::simple(TokenKind::Bogus, i..src.len()), src.len())
        }
    }
}

fn declaration(src: &str, i: usize, foreign: bool, issues: &mut Vec<(IssueKind, usize)>) -> (Token, usize) {
    let rest = &src[i..];
    if rest.starts_with("<!--") {
        let body = &rest[4..];
        // `<!-->` and `<!--->` close immediately in HTML; treat them as suspicious.
        if body.starts_with('>') || body.starts_with("->") {
            issues.push((IssueKind::BogusMarkup, i));
            let end = i + 4 + if body.starts_with('>') { 1 } else { 2 };
            return (Token::simple(TokenKind::Comment, i..end), end);
        }
        let close = body.find("-->");
        let bang = body.find("--!>");
        return match (close, bang) {
            (Some(c), Some(x)) if x < c => {
                issues.push((IssueKind::BogusMarkup, i));
                (Token::simple(TokenKind::Comment, i..i + 4 + x + 4), i + 4 + x + 4)
            }
            (Some(c), _) => (Token::simple(TokenKind::Comment, i..i + 4 + c + 3), i + 4 + c + 3),
            (None, Some(x)) => {
                issues.push((IssueKind::BogusMarkup, i));
                (Token::simple(TokenKind::Comment, i..i + 4 + x + 4), i + 4 + x + 4)
            }
            (None, None) => {
                issues.push((IssueKind::UnterminatedComment, i));
                (Token::simple(TokenKind::Bogus, i..src.len()), src.len())
            }
        };
    }
    if rest.len() >= 9 && rest.as_bytes()[2..9].eq_ignore_ascii_case(b"doctype") {
        let (mut token, end) = until_gt(src, i, issues);
        if token.span.end == end && src[i..end].ends_with('>') {
            token.kind = TokenKind::Doctype;
        }
        return (token, end);
    }
    if foreign && rest.starts_with("<![CDATA[") {
        return match rest.find("]]>") {
            Some(p) => (Token::simple(TokenKind::Cdata, i..i + p + 3), i + p + 3),
            None => {
                issues.push((IssueKind::UnterminatedComment, i));
                (Token::simple(TokenKind::Bogus, i..src.len()), src.len())
            }
        };
    }
    issues.push((IssueKind::BogusMarkup, i));
    until_gt(src, i, issues)
}

fn tag(src: &str, i: usize, end_tag: bool, issues: &mut Vec<(IssueKind, usize)>) -> (Token, usize) {
    let b = src.as_bytes();
    let n = b.len();
    let unterminated = |issues: &mut Vec<(IssueKind, usize)>| {
        issues.push((IssueKind::UnterminatedTag, i));
        (Token::simple(TokenKind::Bogus, i..n), n)
    };
    let mut j = i + if end_tag { 2 } else { 1 };
    let name_start = j;
    while j < n && !is_space(b[j]) && b[j] != b'/' && b[j] != b'>' {
        j += 1;
    }
    let name = src[name_start..j].to_ascii_lowercase();
    let mut attributes = Vec::new();
    let mut self_closing = false;
    loop {
        while j < n && is_space(b[j]) {
            j += 1;
        }
        if j >= n {
            return unterminated(issues);
        }
        match b[j] {
            b'>' => {
                j += 1;
                break;
            }
            b'/' => {
                if b.get(j + 1) == Some(&b'>') {
                    self_closing = true;
                    j += 2;
                    break;
                }
                j += 1;
                continue;
            }
            _ => {}
        }
        let attr_start = j;
        j += 1; // The first character may be '=' per the HTML tokenizer.
        while j < n && !is_space(b[j]) && !matches!(b[j], b'/' | b'>' | b'=') {
            j += 1;
        }
        let attr_name = src[attr_start..j].to_ascii_lowercase();
        let mut k = j;
        while k < n && is_space(b[k]) {
            k += 1;
        }
        let mut value = None;
        if k < n && b[k] == b'=' {
            k += 1;
            while k < n && is_space(b[k]) {
                k += 1;
            }
            if k >= n {
                return unterminated(issues);
            }
            if b[k] == b'"' || b[k] == b'\'' {
                let quote = b[k];
                match b[k + 1..].iter().position(|&c| c == quote) {
                    Some(p) => {
                        value = Some(k + 1..k + 1 + p);
                        j = k + 1 + p + 1;
                    }
                    None => return unterminated(issues),
                }
            } else {
                let start = k;
                while k < n && !is_space(b[k]) && b[k] != b'>' {
                    k += 1;
                }
                value = Some(start..k);
                j = k;
            }
        }
        attributes.push(Attribute { name: attr_name, value });
    }
    let kind = if end_tag { TokenKind::EndTag } else { TokenKind::StartTag };
    (Token { kind, span: i..j, name, self_closing, attributes }, j)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn join(src: &str) -> String {
        tokenize(src).0.iter().map(|t| t.text(src)).collect()
    }

    #[test]
    fn spans_always_cover_the_source() {
        for src in [
            "",
            "plain < text > & more",
            "<p class=\"a>b\" data-x='1' hidden>中文</p>",
            "<!-- wp:paragraph --><p>x</p><!-- /wp:paragraph -->",
            "<script>if (a < b && c > d) {}</script>",
            "<pre>  keep\n\tthis  </pre>",
            "<p unterminated=\"oops",
            "<!-- never closed",
            "<?php echo 1 ?>",
            "</>",
            "<svg><![CDATA[x<y]]></svg>",
            "<textarea></TEXTAREA >",
            "a <",
            "a </",
        ] {
            assert_eq!(join(src), src);
        }
    }

    #[test]
    fn raw_text_is_one_token_until_the_matching_end_tag() {
        let src = "<script>var s = '</p><div>';</script><p>";
        let (tokens, issues) = tokenize(src);
        assert!(issues.is_empty());
        let kinds: Vec<_> = tokens.iter().map(|t| t.kind).collect();
        assert_eq!(kinds, [TokenKind::StartTag, TokenKind::RawText, TokenKind::EndTag, TokenKind::StartTag]);
        assert_eq!(tokens[1].text(src), "var s = '</p><div>';");
    }

    #[test]
    fn attributes_keep_raw_values() {
        let src = "<IMG SRC=a.png alt='x &amp; y' data-empty= >";
        let (tokens, _) = tokenize(src);
        assert_eq!(tokens[0].name, "img");
        assert_eq!(tokens[0].attribute(src, "alt"), Some("x &amp; y"));
        assert_eq!(tokens[0].attribute(src, "src"), Some("a.png"));
        assert_eq!(tokens[0].attribute(src, "data-empty"), Some(""));
    }

    #[test]
    fn suspicious_markup_is_reported() {
        assert!(tokenize("<p title='x>").1.contains(&(IssueKind::UnterminatedTag, 0)));
        assert!(tokenize("<!-- x").1.contains(&(IssueKind::UnterminatedComment, 0)));
        assert!(tokenize("<style>a{}").1.contains(&(IssueKind::UnterminatedRawText, 0)));
        assert!(tokenize("<!-- a --!>").1.contains(&(IssueKind::BogusMarkup, 0)));
        assert!(tokenize("<svg><div></div></svg>").1.iter().any(|i| i.0 == IssueKind::ForeignContent));
    }
}
