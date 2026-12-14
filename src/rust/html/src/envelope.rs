//! Text envelope exchanged across the C ABI, all UTF-8:
//!
//! ```text
//! OLWHTML/1\n
//! op=analyze|format\n          request header lines, key=value, any order
//! indent=0..8|tab\n           format only, default 2
//! breaks=0|1\n                format only, insert breaks between adjacent blocks, default 0
//! \n                          an empty line ends the header
//! <html source>               the rest, byte for byte
//! ```
//!
//! The response uses the same framing. Header keys: status (ok, uncertain, formatted,
//! unchanged, refused), changed, the statistics, issues (total) and up to 100 `issue=<code> <line>`
//! lines. The body is present only when status=formatted; otherwise the caller keeps its source.

use crate::{analyze, format, Indent, Options, Outcome, Report};

pub const MAGIC: &str = "OLWHTML/1";
const MAX_LISTED_ISSUES: usize = 100;
pub const INVALID_UTF8: i32 = 1;
pub const BAD_ENVELOPE: i32 = 2;

pub(crate) fn run(input: &[u8]) -> Result<Vec<u8>, i32> {
    let text = std::str::from_utf8(input).map_err(|_| INVALID_UTF8)?;
    respond(text).map(String::into_bytes)
}

pub(crate) fn respond(text: &str) -> Result<String, i32> {
    let (headers, body) = split(text).ok_or(BAD_ENVELOPE)?;
    let mut op = None;
    let mut options = Options::default();
    for (key, value) in headers {
        match key {
            "op" => op = Some(value),
            "indent" => {
                options.indent = match value {
                    "tab" => Indent::Tab,
                    v => match v.parse::<u8>() {
                        Ok(n) if n <= 8 => Indent::Spaces(n),
                        _ => return Err(BAD_ENVELOPE),
                    },
                }
            }
            "breaks" => {
                options.insert_breaks = match value {
                    "0" => false,
                    "1" => true,
                    _ => return Err(BAD_ENVELOPE),
                }
            }
            _ => {} // Unknown keys are ignored so newer hosts can add hints.
        }
    }
    let mut out = String::from(MAGIC);
    out.push('\n');
    match op {
        Some("analyze") => {
            let report = analyze(body);
            let status = if report.is_certain() { "ok" } else { "uncertain" };
            write_report(&mut out, status, 0, &report);
            out.push('\n');
        }
        Some("format") => {
            let (report, outcome) = format(body, &options);
            match outcome {
                Outcome::Formatted { html, changed } => {
                    write_report(&mut out, "formatted", changed, &report);
                    out.push('\n');
                    out.push_str(&html);
                }
                Outcome::Unchanged => {
                    write_report(&mut out, "unchanged", 0, &report);
                    out.push('\n');
                }
                Outcome::Refused => {
                    write_report(&mut out, "refused", 0, &report);
                    out.push('\n');
                }
            }
        }
        _ => return Err(BAD_ENVELOPE),
    }
    Ok(out)
}

fn split(text: &str) -> Option<(Vec<(&str, &str)>, &str)> {
    let rest = text.strip_prefix(MAGIC)?.strip_prefix('\n')?;
    let end = if rest.starts_with('\n') { 0 } else { rest.find("\n\n")? + 1 };
    let mut headers = Vec::new();
    for line in rest[..end].split_terminator('\n') {
        headers.push(line.split_once('=')?);
    }
    Some((headers, &rest[end + 1..]))
}

fn write_report(out: &mut String, status: &str, changed: usize, report: &Report) {
    let s = &report.stats;
    let mut line = |key: &str, value: &dyn std::fmt::Display| {
        out.push_str(key);
        out.push('=');
        out.push_str(&value.to_string());
        out.push('\n');
    };
    line("status", &status);
    line("changed", &changed);
    line("elements", &s.elements);
    line("comments", &s.comments);
    line("blocks", &s.blocks);
    line("more", &s.more);
    line("nextpage", &s.nextpage);
    line("scripts", &s.scripts);
    line("styles", &s.styles);
    line("preformatted", &s.preformatted);
    line("foreign", &s.foreign);
    line("depth", &s.max_depth);
    line("issues", &report.issues.len());
    for issue in report.issues.iter().take(MAX_LISTED_ISSUES) {
        line("issue", &format_args!("{} {}", issue.kind.code(), issue.line));
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn body(response: &str) -> &str {
        &response[response.find("\n\n").unwrap() + 2..]
    }

    #[test]
    fn format_request_returns_the_formatted_body() {
        let r = respond("OLWHTML/1\nop=format\nindent=tab\n\n<div> <p>a</p> </div>").unwrap();
        assert!(r.starts_with("OLWHTML/1\nstatus=formatted\nchanged=2\n"));
        assert_eq!(body(&r), "<div>\n\t<p>a</p>\n</div>");
    }

    #[test]
    fn refused_and_unchanged_carry_no_body() {
        let r = respond("OLWHTML/1\nop=format\n\n<div><p>a</div>").unwrap();
        assert!(r.contains("status=refused\n"));
        assert!(r.contains("issue=mismatched-end-tag 1\n"));
        assert_eq!(body(&r), "");
        let r = respond("OLWHTML/1\nop=format\n\n<p>a</p>").unwrap();
        assert!(r.contains("status=unchanged\n"));
        assert_eq!(body(&r), "");
    }

    #[test]
    fn analyze_reports_statistics_and_line_numbers() {
        let src = "<!-- wp:paragraph -->\r\n<p>a<!--more--></p>\r\n<!-- /wp:paragraph -->\r\n<span>";
        let r = respond(&format!("OLWHTML/1\nop=analyze\n\n{src}")).unwrap();
        assert!(r.contains("status=uncertain\n"));
        assert!(r.contains("blocks=1\nmore=1\n"));
        assert!(r.contains("issue=unclosed-element 4\n"));
    }

    #[test]
    fn empty_header_and_body_are_valid() {
        assert!(respond("OLWHTML/1\nop=analyze\n\n").unwrap().contains("status=ok"));
    }

    #[test]
    fn malformed_envelopes_are_rejected() {
        assert_eq!(respond("<p>"), Err(BAD_ENVELOPE));
        assert_eq!(respond("OLWHTML/1\nop=format\n"), Err(BAD_ENVELOPE));
        assert_eq!(respond("OLWHTML/1\nop=format\nindent=9\n\n"), Err(BAD_ENVELOPE));
        assert_eq!(respond("OLWHTML/1\nop=delete\n\n"), Err(BAD_ENVELOPE));
        assert_eq!(respond("OLWHTML/1\n\n"), Err(BAD_ENVELOPE));
        assert_eq!(run(&[b'O', 0xFF]), Err(INVALID_UTF8));
    }
}
