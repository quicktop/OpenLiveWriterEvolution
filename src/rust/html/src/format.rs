//! Optional formatting. Only whitespace-only gaps that sit between block boundaries
//! inside a block container are rewritten; every tag, attribute, comment, text run,
//! script, style and preformatted region is copied byte for byte from the source.

use crate::structure::{self, Role, Walk};
use crate::tokenizer::{is_space_only, tokenize, Token, TokenKind};
use crate::{Indent, IssueKind, Options, Outcome, Report};

const MAX_INDENT_LEVEL: usize = 40;

/// The line break the document already uses, like writer-rust/format.js: the first one found.
pub fn newline_of(src: &str) -> &'static str {
    match src.find(|c| c == '\r' || c == '\n') {
        Some(p) if src[p..].starts_with("\r\n") => "\r\n",
        Some(p) if src.as_bytes()[p] == b'\r' => "\r",
        _ => "\n",
    }
}

fn line_breaks(gap: &str) -> usize {
    gap.matches('\n').count() + gap.matches('\r').count() - gap.matches("\r\n").count()
}

struct Neighbours {
    /// Index of the nearest token before each gap that is not whitespace or transparent.
    left: Vec<Option<usize>>,
    /// Index of the nearest such token at or after each gap.
    right: Vec<Option<usize>>,
}

fn significant(role: Role) -> bool {
    matches!(role, Role::Boundary | Role::Other)
}

fn neighbours(roles: &[Role]) -> Neighbours {
    let n = roles.len();
    let mut left = vec![None; n + 1];
    let mut last = None;
    for t in 0..=n {
        left[t] = last;
        if t < n && significant(roles[t]) {
            last = Some(t);
        }
    }
    let mut right = vec![None; n + 1];
    let mut next = None;
    for t in (0..=n).rev() {
        if t < n && significant(roles[t]) {
            next = Some(t);
        }
        right[t] = next;
    }
    Neighbours { left, right }
}

pub(crate) fn report(src: &str, issues: Vec<(IssueKind, usize)>, walk: &Walk) -> Report {
    let mut issues = issues;
    issues.extend(walk.issues.iter().copied());
    issues.sort_by_key(|i| i.1);
    issues.dedup();
    Report::new(src, issues, walk.stats.clone())
}

/// Formats `src`, or leaves it untouched when anything about it is uncertain.
pub fn format(src: &str, options: &Options) -> (Report, Outcome) {
    let (tokens, issues) = tokenize(src);
    let walk = structure::walk(src, &tokens);
    let report = report(src, issues, &walk);
    if !report.issues.is_empty() {
        return (report, Outcome::Refused);
    }
    let (html, changed) = render(src, &tokens, &walk, options);
    if changed == 0 || html == src {
        return (report, Outcome::Unchanged);
    }
    if !self_check(src, &html, options) {
        let mut report = report;
        report.push_issue(src, IssueKind::SelfCheck, 0);
        return (report, Outcome::Refused);
    }
    (report, Outcome::Formatted { html, changed })
}

fn render(src: &str, tokens: &[Token], walk: &Walk, options: &Options) -> (String, usize) {
    let newline = newline_of(src);
    let unit = match options.indent {
        Indent::Tab => "\t".to_string(),
        Indent::Spaces(n) => " ".repeat(n.min(8) as usize),
    };
    let roles = &walk.roles;
    let near = neighbours(roles);
    let boundary_or_edge = |i: Option<usize>| i.map_or(true, |i| roles[i] == Role::Boundary);
    // The gap before token t may be rewritten only if whitespace there can never render.
    let safe = |t: usize| {
        t < tokens.len()
            && walk.flow[t]
            && boundary_or_edge(near.left[t])
            && boundary_or_edge(near.right[t])
    };
    let indent = |t: usize| {
        let mut level = walk.depth[t];
        if tokens[t].kind == TokenKind::EndTag && level > 0 {
            level -= 1;
        }
        unit.repeat(level.min(MAX_INDENT_LEVEL))
    };

    let mut out = String::with_capacity(src.len() + src.len() / 8 + 16);
    let mut changed = 0;
    let mut previous: Option<usize> = None;
    for (t, token) in tokens.iter().enumerate() {
        let text = token.text(src);
        if roles[t] == Role::Space {
            // Leading and trailing whitespace of the whole document stays as written.
            let next = t + 1;
            if previous.is_some() && next < tokens.len() && safe(next) {
                let breaks = if line_breaks(text) >= 2 { 2 } else { 1 };
                let gap = newline.repeat(breaks) + &indent(next);
                if gap != text {
                    changed += 1;
                }
                out.push_str(&gap);
            } else {
                out.push_str(text);
            }
            previous = Some(t);
            continue;
        }
        if options.insert_breaks {
            if let Some(p) = previous {
                // Never add a child to an element that had none: CSS :empty would stop matching.
                let empty_element = matches!(
                    (near.left[t], near.right[t]),
                    (Some(l), Some(r)) if tokens[l].kind == TokenKind::StartTag && tokens[r].kind == TokenKind::EndTag
                );
                if roles[p] != Role::Space && safe(t) && !empty_element {
                    out.push_str(newline);
                    out.push_str(&indent(t));
                    changed += 1;
                }
            }
        }
        out.push_str(text);
        previous = Some(t);
    }
    (out, changed)
}

/// Re-reads the result: it must parse cleanly, keep every non-whitespace token byte for byte
/// and be stable when formatted again.
fn self_check(src: &str, html: &str, options: &Options) -> bool {
    let (before, _) = tokenize(src);
    let (after, issues) = tokenize(html);
    if !issues.is_empty() || !structure::walk(html, &after).issues.is_empty() {
        return false;
    }
    let solid = |tokens: &[Token], text: &str| -> Vec<(TokenKind, String)> {
        tokens
            .iter()
            .filter(|t| !(t.kind == TokenKind::Text && is_space_only(t.text(text))))
            .map(|t| (t.kind, t.text(text).to_string()))
            .collect()
    };
    if solid(&before, src) != solid(&after, html) {
        return false;
    }
    let walk = structure::walk(html, &after);
    render(html, &after, &walk, options).0 == html
}
