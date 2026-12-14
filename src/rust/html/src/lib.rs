//! Source-preserving HTML analysis and optional formatting for Open Live Writer.
//!
//! The pure Rust interface (`tokenize`, `analyze`, `format`) has no platform dependencies and
//! can be reused by the x64 writer-rust edition. The C ABI below is for the x86 .NET editor and
//! uses the shared `olw-bridge` buffer contract: `olw_html_run` allocates, `olw_html_release` frees.
//!
//! Guarantees:
//! * Nothing is ever re-serialized. Tags, attributes, entities, comments (Gutenberg delimiters,
//!   `<!--more-->`, `<!--nextpage-->`), script, style, pre, textarea, SVG and MathML are copied
//!   byte for byte.
//! * Only whitespace-only gaps between block boundaries inside a block container are rewritten.
//!   Inline whitespace and non-breaking spaces are never touched.
//! * Any structure the walk cannot vouch for (unclosed or mismatched tags, implicit closes,
//!   bogus markup, unbalanced blocks, foreign-content breakout, table foster parenting) makes
//!   `format` return `Outcome::Refused` and the caller keeps the original.

mod envelope;
mod format;
mod structure;
mod tokenizer;

pub use format::newline_of;
pub use tokenizer::{tokenize, Attribute, Token, TokenKind};

use olw_bridge::Buffer;

/// Version of the request/response envelope understood by `olw_html_run`.
pub const ABI_VERSION: u32 = 1;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord)]
pub enum IssueKind {
    UnterminatedTag,
    UnterminatedComment,
    UnterminatedRawText,
    BogusMarkup,
    Plaintext,
    ForeignContent,
    DocumentFrame,
    UnexpectedEndTag,
    MismatchedEndTag,
    UnclosedElement,
    SelfClosingNonVoid,
    ImplicitClose,
    TableContent,
    MalformedBlockComment,
    UnbalancedBlock,
    UnclosedBlock,
    SelfCheck,
}

impl IssueKind {
    pub const ALL: [IssueKind; 17] = [
        IssueKind::UnterminatedTag,
        IssueKind::UnterminatedComment,
        IssueKind::UnterminatedRawText,
        IssueKind::BogusMarkup,
        IssueKind::Plaintext,
        IssueKind::ForeignContent,
        IssueKind::DocumentFrame,
        IssueKind::UnexpectedEndTag,
        IssueKind::MismatchedEndTag,
        IssueKind::UnclosedElement,
        IssueKind::SelfClosingNonVoid,
        IssueKind::ImplicitClose,
        IssueKind::TableContent,
        IssueKind::MalformedBlockComment,
        IssueKind::UnbalancedBlock,
        IssueKind::UnclosedBlock,
        IssueKind::SelfCheck,
    ];

    /// Stable code shared with the C# host, which localizes it.
    pub fn code(self) -> &'static str {
        match self {
            IssueKind::UnterminatedTag => "unterminated-tag",
            IssueKind::UnterminatedComment => "unterminated-comment",
            IssueKind::UnterminatedRawText => "unterminated-raw-text",
            IssueKind::BogusMarkup => "bogus-markup",
            IssueKind::Plaintext => "plaintext",
            IssueKind::ForeignContent => "foreign-content",
            IssueKind::DocumentFrame => "document-frame",
            IssueKind::UnexpectedEndTag => "unexpected-end-tag",
            IssueKind::MismatchedEndTag => "mismatched-end-tag",
            IssueKind::UnclosedElement => "unclosed-element",
            IssueKind::SelfClosingNonVoid => "self-closing-non-void",
            IssueKind::ImplicitClose => "implicit-close",
            IssueKind::TableContent => "table-content",
            IssueKind::MalformedBlockComment => "malformed-block-comment",
            IssueKind::UnbalancedBlock => "unbalanced-block",
            IssueKind::UnclosedBlock => "unclosed-block",
            IssueKind::SelfCheck => "self-check",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Issue {
    pub kind: IssueKind,
    /// Byte offset into the source.
    pub offset: usize,
    /// 1-based line, counting CRLF, CR and LF as one break each.
    pub line: usize,
}

#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Stats {
    pub elements: usize,
    pub comments: usize,
    /// Gutenberg block openers, including self-closing ones.
    pub blocks: usize,
    pub more: usize,
    pub nextpage: usize,
    pub scripts: usize,
    pub styles: usize,
    pub preformatted: usize,
    pub foreign: usize,
    pub max_depth: usize,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Report {
    pub issues: Vec<Issue>,
    pub stats: Stats,
}

impl Report {
    fn new(src: &str, issues: Vec<(IssueKind, usize)>, stats: Stats) -> Report {
        let mut report = Report { issues: Vec::with_capacity(issues.len()), stats };
        let mut line = 1;
        let mut scanned = 0;
        for (kind, offset) in issues {
            line += line_breaks_between(src, scanned, offset);
            scanned = offset;
            report.issues.push(Issue { kind, offset, line });
        }
        report
    }

    fn push_issue(&mut self, src: &str, kind: IssueKind, offset: usize) {
        let line = 1 + line_breaks_between(src, 0, offset);
        self.issues.push(Issue { kind, offset, line });
    }

    /// True when the structure is fully understood and `format` may change whitespace.
    pub fn is_certain(&self) -> bool {
        self.issues.is_empty()
    }
}

fn line_breaks_between(src: &str, from: usize, to: usize) -> usize {
    let b = src.as_bytes();
    (from.min(b.len())..to.min(b.len()))
        .filter(|&i| b[i] == b'\n' || (b[i] == b'\r' && b.get(i + 1) != Some(&b'\n')))
        .count()
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Indent {
    Spaces(u8),
    Tab,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub struct Options {
    pub indent: Indent,
    /// Also add a line break between adjacent block tags that had no whitespace at all.
    /// Off by default: elements restyled as inline-block by a theme class would gain a gap.
    pub insert_breaks: bool,
}

impl Default for Options {
    fn default() -> Self {
        Options { indent: Indent::Spaces(2), insert_breaks: false }
    }
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Outcome {
    /// `html` differs from the source only in rewritten whitespace gaps.
    Formatted { html: String, changed: usize },
    /// Nothing to change; the caller keeps the source.
    Unchanged,
    /// The structure is uncertain (see the report); the caller must keep the source.
    Refused,
}

/// Reads the document without changing anything.
pub fn analyze(src: &str) -> Report {
    let (tokens, issues) = tokenize(src);
    let walk = structure::walk(src, &tokens);
    format::report(src, issues, &walk)
}

/// Formats the document when its structure is certain, never altering anything but whitespace gaps.
pub fn format(src: &str, options: &Options) -> (Report, Outcome) {
    format::format(src, options)
}

/// Returns the envelope version this DLL speaks.
#[no_mangle]
pub extern "C" fn olw_html_abi() -> u32 {
    ABI_VERSION
}

/// Runs one envelope request (see `envelope.rs`). Zero means success; 1 invalid UTF-8;
/// 2 malformed envelope; negative codes come from the bridge (bad arguments, panic).
///
/// # Safety
/// Same contract as `olw_bridge::invoke`. Free the output only with `olw_html_release`.
#[no_mangle]
pub unsafe extern "C" fn olw_html_run(input: *const u8, len: usize, output: *mut Buffer) -> i32 {
    unsafe { olw_bridge::invoke(input, len, output, envelope::run) }
}

/// # Safety
/// Pass the unmodified Buffer returned by `olw_html_run`, by reference.
#[no_mangle]
pub unsafe extern "C" fn olw_html_release(output: *mut Buffer) {
    unsafe { olw_bridge::release(output) }
}
