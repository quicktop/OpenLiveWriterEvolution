//! Structural walk over the token stream: element and Gutenberg block nesting, the
//! statistics shown to the user, and for every gap between tokens whether whitespace
//! there could ever be rendered. Anything the walk cannot vouch for becomes an issue,
//! and any issue makes the formatter leave the document untouched.

use crate::tokenizer::{is_space_only, Token, TokenKind};
use crate::{IssueKind, Stats};

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub(crate) enum Role {
    /// Start or end tag of a block-level element: whitespace beside it is not rendered.
    Boundary,
    /// Renders nothing: comments, script, style, link, meta. Skipped when looking for neighbours.
    Transparent,
    /// Text or inline markup. Whitespace next to it may be significant.
    Other,
    /// A text token made only of HTML whitespace: the gap the formatter may rewrite.
    Space,
}

pub(crate) struct Walk {
    pub issues: Vec<(IssueKind, usize)>,
    pub stats: Stats,
    pub roles: Vec<Role>,
    /// Open elements before each token.
    pub depth: Vec<usize>,
    /// Whether the gap before each token sits directly in a block container, outside preserved text.
    pub flow: Vec<bool>,
}

const VOID: &[&str] = &[
    "area", "base", "br", "col", "embed", "hr", "img", "input", "keygen", "link", "meta", "param",
    "source", "track", "wbr",
];
const BLOCK: &[&str] = &[
    "address", "article", "aside", "blockquote", "caption", "center", "col", "colgroup", "dd",
    "details", "dialog", "div", "dl", "dt", "fieldset", "figcaption", "figure", "footer", "form",
    "h1", "h2", "h3", "h4", "h5", "h6", "header", "hgroup", "hr", "li", "main", "menu", "nav",
    "ol", "p", "pre", "section", "summary", "table", "tbody", "td", "tfoot", "th", "thead", "tr",
    "ul",
];
/// Blocks whose children are laid out as blocks, so whitespace between child blocks is invisible.
const CONTAINER: &[&str] = &[
    "address", "article", "aside", "blockquote", "center", "colgroup", "dd", "details", "dialog",
    "div", "dl", "fieldset", "figure", "footer", "form", "header", "hgroup", "li", "main", "menu",
    "nav", "ol", "section", "table", "tbody", "td", "tfoot", "th", "thead", "tr", "ul",
];
/// Elements whose whitespace is significant or whose parsing we do not model further.
const PRESERVE: &[&str] = &["pre", "textarea", "listing", "xmp", "plaintext", "svg", "math"];
const FRAME: &[&str] = &["html", "head", "body", "frameset"];
/// Start tags that close an open paragraph in the HTML parser.
const CLOSES_P: &[&str] = &[
    "address", "article", "aside", "blockquote", "center", "details", "dialog", "dir", "div", "dl",
    "fieldset", "figcaption", "figure", "footer", "form", "h1", "h2", "h3", "h4", "h5", "h6",
    "header", "hgroup", "hr", "listing", "main", "menu", "nav", "ol", "p", "pre", "section",
    "summary", "table", "ul", "xmp",
];
const HEADINGS: &[&str] = &["h1", "h2", "h3", "h4", "h5", "h6"];
/// Gutenberg blocks whose inner markup is user-authored source and is never reflowed.
const PRESERVE_BLOCKS: &[&str] = &["html", "code", "preformatted", "verse", "shortcode", "freeform"];

struct Open {
    name: String,
    offset: usize,
    block: bool,
    container: bool,
    preserve: bool,
    transparent: bool,
    foreign: bool,
}

struct Block {
    name: String,
    offset: usize,
    html_depth: usize,
    preserve: bool,
}

pub(crate) enum Delimiter<'a> {
    Open { name: &'a str, void: bool },
    Close { name: &'a str },
}

/// Parses `wp:name {json}`, `wp:name {json} /` or `/wp:name` from a trimmed comment body.
/// Returns None for ordinary comments and Some(Err) for malformed delimiters.
pub(crate) fn block_delimiter(body: &str) -> Option<Result<Delimiter<'_>, ()>> {
    let (close, rest) = if let Some(r) = body.strip_prefix("/wp:") {
        (true, r)
    } else if let Some(r) = body.strip_prefix("wp:") {
        (false, r)
    } else {
        return None;
    };
    let name_end = rest.find(|c: char| c.is_ascii_whitespace()).unwrap_or(rest.len());
    let name = &rest[..name_end];
    let tail = rest[name_end..].trim_matches(|c: char| c.is_ascii_whitespace());
    if !valid_block_name(name) {
        return Some(Err(()));
    }
    let name = name.strip_prefix("core/").unwrap_or(name);
    if close {
        return Some(if tail.is_empty() { Ok(Delimiter::Close { name }) } else { Err(()) });
    }
    let void = tail.ends_with('/');
    let attrs = tail.strip_suffix('/').unwrap_or(tail).trim_end_matches(|c: char| c.is_ascii_whitespace());
    if !attrs.is_empty() && !(attrs.starts_with('{') && attrs.ends_with('}')) {
        return Some(Err(()));
    }
    Some(Ok(Delimiter::Open { name, void }))
}

fn valid_block_name(name: &str) -> bool {
    let segment = |s: &str| {
        let mut chars = s.chars();
        matches!(chars.next(), Some('a'..='z'))
            && chars.all(|c| matches!(c, 'a'..='z' | '0'..='9' | '_' | '-'))
    };
    match name.split_once('/') {
        Some((ns, n)) => segment(ns) && segment(n),
        None => segment(name),
    }
}

/// Inner text of a comment token, without `<!--` and `-->`.
pub(crate) fn comment_inner(text: &str) -> &str {
    if text.len() >= 7 && text.starts_with("<!--") && text.ends_with("-->") {
        &text[4..text.len() - 3]
    } else {
        ""
    }
}

fn table_section(name: &str) -> bool {
    matches!(name, "table" | "tbody" | "thead" | "tfoot" | "tr")
}

fn allowed_in_table(parent: &str, child: &str) -> bool {
    if matches!(child, "script" | "style" | "template") {
        return true;
    }
    match parent {
        "table" => matches!(child, "caption" | "colgroup" | "col" | "thead" | "tbody" | "tfoot" | "tr"),
        "tr" => matches!(child, "td" | "th"),
        _ => child == "tr",
    }
}

/// Table parts the parser drops or moves when they appear outside their table context.
fn table_parent_ok(parent: Option<&str>, child: &str) -> bool {
    match child {
        "tr" => matches!(parent, Some("table" | "tbody" | "thead" | "tfoot")),
        "td" | "th" => parent == Some("tr"),
        "tbody" | "thead" | "tfoot" | "caption" | "colgroup" => parent == Some("table"),
        "col" => matches!(parent, Some("table" | "colgroup")),
        _ => true,
    }
}

/// An li (or dd/dt) start tag closes an open item even through div, address and p.
fn closes_list_item(stack: &[Open], name: &str) -> bool {
    let same: &[&str] = match name {
        "li" => &["li"],
        "dd" | "dt" => &["dd", "dt"],
        _ => return false,
    };
    for open in stack.iter().rev() {
        if same.contains(&open.name.as_str()) {
            return true;
        }
        if !matches!(open.name.as_str(), "div" | "address" | "p") {
            return false;
        }
    }
    false
}

pub(crate) fn walk(src: &str, tokens: &[Token]) -> Walk {
    let mut issues = Vec::new();
    let mut stats = Stats::default();
    let mut roles = Vec::with_capacity(tokens.len());
    let mut depth = Vec::with_capacity(tokens.len());
    let mut flow = Vec::with_capacity(tokens.len());
    let mut stack: Vec<Open> = Vec::new();
    let mut blocks: Vec<Block> = Vec::new();
    let mut preserved = 0usize;
    let mut foreign = 0usize;

    for token in tokens {
        depth.push(stack.len());
        flow.push(preserved == 0 && stack.last().map_or(true, |o| o.container));
        let start = token.span.start;
        let role = match token.kind {
            TokenKind::Text => {
                if is_space_only(token.text(src)) {
                    Role::Space
                } else {
                    if let Some(top) = stack.last() {
                        if table_section(&top.name) && foreign == 0 {
                            issues.push((IssueKind::TableContent, start));
                        }
                    }
                    Role::Other
                }
            }
            TokenKind::RawText => {
                if stack.last().map_or(false, |o| o.transparent) {
                    Role::Transparent
                } else {
                    Role::Other
                }
            }
            TokenKind::Cdata | TokenKind::Bogus => Role::Other,
            TokenKind::Doctype => {
                issues.push((IssueKind::DocumentFrame, start));
                Role::Other
            }
            TokenKind::Comment => {
                stats.comments += 1;
                let inner = comment_inner(token.text(src));
                if inner.starts_with("more") {
                    stats.more += 1;
                } else if inner == "nextpage" {
                    stats.nextpage += 1;
                }
                let body = inner.trim_matches(|c: char| c.is_ascii_whitespace());
                match block_delimiter(body) {
                    None => {}
                    Some(Err(())) => issues.push((IssueKind::MalformedBlockComment, start)),
                    Some(Ok(Delimiter::Open { name, void })) => {
                        stats.blocks += 1;
                        if !void {
                            let preserve = PRESERVE_BLOCKS.contains(&name);
                            if preserve {
                                preserved += 1;
                            }
                            blocks.push(Block { name: name.to_string(), offset: start, html_depth: stack.len(), preserve });
                        }
                    }
                    Some(Ok(Delimiter::Close { name })) => match blocks.last() {
                        Some(b) if b.name == name && b.html_depth == stack.len() => {
                            if b.preserve {
                                preserved -= 1;
                            }
                            blocks.pop();
                        }
                        _ => issues.push((IssueKind::UnbalancedBlock, start)),
                    },
                }
                Role::Transparent
            }
            TokenKind::StartTag => {
                stats.elements += 1;
                let name = token.name.as_str();
                if FRAME.contains(&name) {
                    issues.push((IssueKind::DocumentFrame, start));
                }
                if foreign == 0 {
                    if let Some(top) = stack.last() {
                        if top.name == "p" && CLOSES_P.contains(&name)
                            || HEADINGS.contains(&top.name.as_str()) && HEADINGS.contains(&name)
                            || closes_list_item(&stack, name)
                        {
                            issues.push((IssueKind::ImplicitClose, start));
                        }
                        if table_section(&top.name) && !allowed_in_table(&top.name, name) {
                            issues.push((IssueKind::TableContent, start));
                        }
                    }
                    if !table_parent_ok(stack.last().map(|o| o.name.as_str()), name) {
                        issues.push((IssueKind::TableContent, start));
                    }
                }
                let style = token.attribute(src, "style").unwrap_or("").to_ascii_lowercase();
                let restyled = style.contains("display");
                let ws_style = style.contains("white-space");
                if foreign > 0 || name == "svg" || name == "math" {
                    if name == "svg" || name == "math" {
                        stats.foreign += 1;
                    }
                    if !token.self_closing {
                        foreign += 1;
                        preserved += 1;
                        stack.push(Open {
                            name: name.to_string(), offset: start, block: false, container: false,
                            preserve: true, transparent: false, foreign: true,
                        });
                    }
                    Role::Other
                } else if VOID.contains(&name) {
                    if name == "link" || name == "meta" {
                        Role::Transparent
                    } else if BLOCK.contains(&name) && !restyled {
                        Role::Boundary
                    } else {
                        Role::Other
                    }
                } else {
                    if token.self_closing {
                        issues.push((IssueKind::SelfClosingNonVoid, start));
                    }
                    let transparent = name == "script" || name == "style";
                    let block = BLOCK.contains(&name) && !restyled;
                    let preserve = PRESERVE.contains(&name) || ws_style;
                    match name {
                        "script" => stats.scripts += 1,
                        "style" => stats.styles += 1,
                        "pre" | "textarea" | "listing" | "xmp" => stats.preformatted += 1,
                        _ => {}
                    }
                    if preserve {
                        preserved += 1;
                    }
                    stack.push(Open {
                        name: name.to_string(),
                        offset: start,
                        block,
                        container: CONTAINER.contains(&name) && !restyled && !ws_style,
                        preserve,
                        transparent,
                        foreign: false,
                    });
                    if transparent {
                        Role::Transparent
                    } else if block {
                        Role::Boundary
                    } else {
                        Role::Other
                    }
                }
            }
            TokenKind::EndTag => match stack.last() {
                Some(top) if top.name == token.name => {
                    let open = stack.pop().unwrap();
                    if open.preserve {
                        preserved -= 1;
                    }
                    if open.foreign {
                        foreign -= 1;
                    }
                    if open.transparent {
                        Role::Transparent
                    } else if open.block {
                        Role::Boundary
                    } else {
                        Role::Other
                    }
                }
                _ => {
                    let kind = if stack.iter().any(|o| o.name == token.name) {
                        IssueKind::MismatchedEndTag
                    } else {
                        IssueKind::UnexpectedEndTag
                    };
                    issues.push((kind, start));
                    Role::Other
                }
            },
        };
        stats.max_depth = stats.max_depth.max(stack.len());
        roles.push(role);
    }
    for open in &stack {
        issues.push((IssueKind::UnclosedElement, open.offset));
    }
    for block in &blocks {
        issues.push((IssueKind::UnclosedBlock, block.offset));
    }
    Walk { issues, stats, roles, depth, flow }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn block_delimiters_follow_the_gutenberg_grammar() {
        assert!(matches!(block_delimiter("wp:paragraph"), Some(Ok(Delimiter::Open { name: "paragraph", void: false }))));
        assert!(matches!(block_delimiter("wp:core/image {\"id\":1}"), Some(Ok(Delimiter::Open { name: "image", .. }))));
        assert!(matches!(block_delimiter("wp:spacer {\"height\":\"8px\"} /"), Some(Ok(Delimiter::Open { void: true, .. }))));
        assert!(matches!(block_delimiter("/wp:acme/hero"), Some(Ok(Delimiter::Close { name: "acme/hero" }))));
        assert!(matches!(block_delimiter("wp:Bad"), Some(Err(()))));
        assert!(matches!(block_delimiter("/wp:x extra"), Some(Err(()))));
        assert!(block_delimiter("more").is_none());
    }
}
