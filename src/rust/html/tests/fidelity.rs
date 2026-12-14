use olw_html::{analyze, format, tokenize, Indent, IssueKind, Options, Outcome};

fn full() -> Options {
    Options { indent: Indent::Spaces(2), insert_breaks: true }
}

fn formatted(src: &str, options: &Options) -> String {
    match format(src, options).1 {
        Outcome::Formatted { html, .. } => html,
        Outcome::Unchanged => src.to_string(),
        Outcome::Refused => panic!("refused: {:?}", analyze(src).issues),
    }
}

fn solid(s: &str) -> String {
    s.chars().filter(|c| !matches!(c, ' ' | '\t' | '\n' | '\r' | '\u{c}')).collect()
}

fn refused(src: &str) -> Vec<IssueKind> {
    let (report, outcome) = format(src, &full());
    assert_eq!(outcome, Outcome::Refused, "{src}");
    report.issues.iter().map(|i| i.kind).collect()
}

const GUTENBERG: &str = "<!-- wp:group {\"layout\":{\"type\":\"constrained\"}} --><div class=\"wp-block-group\"><!-- wp:paragraph --><p>Hello  <strong>world</strong> &amp;\n  friends&nbsp;!</p><!-- /wp:paragraph --><!-- wp:more --><!--more--><!-- /wp:more --><!-- wp:list --><ul><li>One</li><li>Two <em>2</em></li></ul><!-- /wp:list --></div><!-- /wp:group --><!-- wp:separator /--><hr class=\"wp-block-separator\"/>";

#[test]
fn gutenberg_document_is_laid_out_without_touching_markup() {
    let expected = "<!-- wp:group {\"layout\":{\"type\":\"constrained\"}} -->\n<div class=\"wp-block-group\">\n  <!-- wp:paragraph -->\n  <p>Hello  <strong>world</strong> &amp;\n  friends&nbsp;!</p>\n  <!-- /wp:paragraph -->\n  <!-- wp:more -->\n  <!--more-->\n  <!-- /wp:more -->\n  <!-- wp:list -->\n  <ul>\n    <li>One</li>\n    <li>Two <em>2</em></li>\n  </ul>\n  <!-- /wp:list -->\n</div>\n<!-- /wp:group -->\n<!-- wp:separator /-->\n<hr class=\"wp-block-separator\"/>";
    assert_eq!(formatted(GUTENBERG, &full()), expected);
    let stats = analyze(GUTENBERG).stats;
    assert_eq!((stats.blocks, stats.more), (5, 1));
}

#[test]
fn conservative_mode_only_reindents_existing_whitespace() {
    let src = "<div>\n<p>a</p><p>b</p>\n        <p>c</p>\n</div>";
    let expected = "<div>\n  <p>a</p><p>b</p>\n  <p>c</p>\n</div>";
    assert_eq!(formatted(src, &Options::default()), expected);
}

#[test]
fn formatting_is_idempotent_and_changes_only_whitespace() {
    let once = formatted(GUTENBERG, &full());
    assert_eq!(solid(&once), solid(GUTENBERG));
    assert_eq!(format(&once, &full()).1, Outcome::Unchanged);
}

#[test]
fn inline_whitespace_preformatted_text_and_scripts_are_verbatim() {
    let pre = "<pre>\n  line one\n\t<b>two</b>  \n</pre>";
    let script = "<script>\n if (a < b) { document.write('</p><div>'); }\n</script>";
    let style = "<style>\n  p > a { color: red }\n</style>";
    let textarea = "<textarea>  <p>not markup</p>  </textarea>";
    let src = format!("<div>{pre}{script}<p> a  <i>b</i>  c </p>{style}{textarea}</div>");
    let out = formatted(&src, &full());
    for part in [pre, script, style, textarea, "<p> a  <i>b</i>  c </p>"] {
        assert!(out.contains(part), "{part} missing from {out}");
    }
    assert_eq!(solid(&out), solid(&src));
}

#[test]
fn gutenberg_source_blocks_are_never_reflowed() {
    let src = "<!-- wp:html --><div><p>x</p>   <p>y</p></div><!-- /wp:html --><!-- wp:code --><pre class=\"wp-block-code\"><code>a\n  b</code></pre><!-- /wp:code -->";
    let out = formatted(src, &full());
    assert!(out.contains("<!-- wp:html --><div><p>x</p>   <p>y</p></div><!-- /wp:html -->"));
    assert!(out.contains("<pre class=\"wp-block-code\"><code>a\n  b</code></pre>"));
}

#[test]
fn whitespace_beside_inline_content_is_kept() {
    for src in [
        "<div>text<p>a</p></div>",
        "<div><span>a</span><div>b</div></div>",
        "<li>Item<ul><li>a</li></ul></li>",
        "a<!--x--><!--y-->b",
        "<p>a</p>tail",
        "<div>a<br>\n<br>b</div>",
    ] {
        let out = formatted(src, &full());
        assert_eq!(solid(&out), solid(src));
        assert!(!out.contains("a\n<!--y") && !out.contains("text\n"), "{out}");
    }
    assert_eq!(formatted("a<!--x--><!--y-->b", &full()), "a<!--x--><!--y-->b");
    // Only the end of the container, after the last block, may gain a break.
    assert_eq!(formatted("<div><span>a</span><div>b</div></div>", &full()), "<div><span>a</span><div>b</div>\n</div>");
}

#[test]
fn blank_lines_between_blocks_survive_for_wpautop() {
    let src = "<p>a</p>\n\n\n<p>b</p>\n<p>c</p>";
    assert_eq!(formatted(src, &full()), "<p>a</p>\n\n<p>b</p>\n<p>c</p>");
}

#[test]
fn document_line_break_style_is_kept() {
    let src = "<div>\r\n<p>a</p><p>b</p></div>";
    assert_eq!(formatted(src, &full()), "<div>\r\n  <p>a</p>\r\n  <p>b</p>\r\n</div>");
}

#[test]
fn restyled_and_empty_elements_are_left_alone() {
    let src = "<div style=\"display:inline-block\">a</div><div style=\"display:inline-block\">b</div>";
    assert_eq!(formatted(src, &full()), src);
    let src = "<div style=\"white-space: pre\"><p>a</p>  <p>b</p></div>";
    assert_eq!(formatted(src, &full()), src);
    assert_eq!(formatted("<div><div></div></div>", &full()), "<div>\n  <div></div>\n</div>");
}

#[test]
fn attributes_entities_and_case_are_copied_exactly() {
    let src = "<DIV Class='a>b' data-json='{\"x\":\"<p>\"}' hidden><P ALIGN=center>&lt;中文&gt;&#160;</P></DIV>";
    assert_eq!(
        formatted(src, &full()),
        "<DIV Class='a>b' data-json='{\"x\":\"<p>\"}' hidden>\n  <P ALIGN=center>&lt;中文&gt;&#160;</P>\n</DIV>"
    );
}

#[test]
fn svg_and_math_are_verbatim() {
    let src = "<div><svg viewBox=\"0 0 1 1\"><g>  <path d=\"M0 0\"/>  </g></svg><p>a</p></div>";
    let out = formatted(src, &full());
    assert!(out.contains("<svg viewBox=\"0 0 1 1\"><g>  <path d=\"M0 0\"/>  </g></svg>"));
}

#[test]
fn uncertain_structures_are_refused() {
    assert!(refused("<p>a<div>b</div></p>").contains(&IssueKind::ImplicitClose));
    assert!(refused("<ul><li>a<li>b</ul>").contains(&IssueKind::ImplicitClose));
    assert!(refused("<div><p>a</div>").contains(&IssueKind::MismatchedEndTag));
    assert!(refused("<p>a</p></div>").contains(&IssueKind::UnexpectedEndTag));
    assert!(refused("<div><p>a</p>").contains(&IssueKind::UnclosedElement));
    assert!(refused("<div/><p>a</p>").contains(&IssueKind::SelfClosingNonVoid));
    assert!(refused("<?php echo 1; ?><p>a</p>").contains(&IssueKind::BogusMarkup));
    assert!(refused("<table><p>a</p></table>").contains(&IssueKind::TableContent));
    assert!(refused("<table>text<tr><td>a</td></tr></table>").contains(&IssueKind::TableContent));
    assert!(refused("<div><td>a</td></div>").contains(&IssueKind::TableContent));
    assert!(refused("<ul><li><div><li>b</li></div></li></ul>").contains(&IssueKind::ImplicitClose));
    assert_eq!(formatted("<table><tr><td>a</td></tr></table>", &full()), "<table>\n  <tr>\n    <td>a</td>\n  </tr>\n</table>");
    assert!(refused("<html><body><p>a</p></body></html>").contains(&IssueKind::DocumentFrame));
    assert!(refused("<!-- wp:group --><div><!-- /wp:group --></div>").contains(&IssueKind::UnbalancedBlock));
    assert!(refused("<!-- wp:group --><p>a</p>").contains(&IssueKind::UnclosedBlock));
    assert!(refused("<!-- wp:Bad --><p>a</p>").contains(&IssueKind::MalformedBlockComment));
    assert!(refused("<svg><p>a</p></svg>").contains(&IssueKind::ForeignContent));
    assert!(refused("<p title=\"x>a</p>").contains(&IssueKind::UnterminatedTag));
    assert!(refused("<p>a</p><!-- open").contains(&IssueKind::UnterminatedComment));
    assert!(refused("<p>a</p><script>x").contains(&IssueKind::UnterminatedRawText));
}

#[test]
fn issues_carry_line_numbers() {
    let report = analyze("<div>\r\n<p>\r\n</div>\n");
    let mismatch = report.issues.iter().find(|i| i.kind == IssueKind::MismatchedEndTag).unwrap();
    assert_eq!(mismatch.line, 3);
    assert_eq!(report.issues[0].line, 1);
}

#[test]
fn tab_indent_and_classic_more_tag() {
    let src = "Intro text\n<!--more-->\nRest<div><p>a</p></div>";
    let out = formatted(src, &Options { indent: Indent::Tab, insert_breaks: true });
    assert_eq!(out, "Intro text\n<!--more-->\nRest<div>\n\t<p>a</p>\n</div>");
}

struct Rng(u64);

impl Rng {
    fn next(&mut self, bound: usize) -> usize {
        self.0 ^= self.0 << 13;
        self.0 ^= self.0 >> 7;
        self.0 ^= self.0 << 17;
        (self.0 % bound as u64) as usize
    }

    fn pick<'a>(&mut self, items: &[&'a str]) -> &'a str {
        items[self.next(items.len())]
    }
}

const SPACE: &[&str] = &["", "", " ", "\n", "\n\n", "\r\n", "\t  ", "\n    "];
const INLINE: &[&str] = &["text", " a  b ", "<b>bold</b>", "&nbsp;", "\u{a0}", "<br>", "<img src=x alt='>'>", "a < b", "<!-- c -->", "<!--more-->", "<span> s </span>"];
const LEAF: &[&str] = &["<pre> x\n  y </pre>", "<script>a<b</script>", "<style>p>a{}</style>", "<hr/>", "<!-- wp:spacer /-->", "<textarea> t </textarea>"];

fn tree(rng: &mut Rng, depth: usize, out: &mut String) {
    for _ in 0..rng.next(4) + 1 {
        out.push_str(rng.pick(SPACE));
        match rng.next(if depth > 3 { 3 } else { 6 }) {
            0 => out.push_str(rng.pick(LEAF)),
            1 | 2 => {
                let tag = rng.pick(&["p", "h2", "li", "dd"]);
                out.push_str(&format!("<{tag}>{}{}{}</{tag}>", rng.pick(INLINE), rng.pick(SPACE), rng.pick(INLINE)));
            }
            3 => {
                let name = rng.pick(&["group", "columns", "html", "quote"]);
                out.push_str(&format!("<!-- wp:{name} -->"));
                tree(rng, depth + 1, out);
                out.push_str(rng.pick(SPACE));
                out.push_str(&format!("<!-- /wp:{name} -->"));
            }
            _ => {
                let tag = rng.pick(&["div", "section", "blockquote", "ul", "figure", "div style='white-space:pre'", "div style='display:flex'"]);
                let close = tag.split(' ').next().unwrap();
                out.push_str(&format!("<{tag}>"));
                tree(rng, depth + 1, out);
                out.push_str(rng.pick(SPACE));
                out.push_str(&format!("</{close}>"));
            }
        }
    }
}

fn check(src: &str, options: &Options) -> bool {
    let joined: String = tokenize(src).0.iter().map(|t| t.text(src)).collect();
    assert_eq!(joined, src);
    match format(src, options) {
        (report, Outcome::Formatted { html, .. }) => {
            assert!(report.issues.is_empty());
            assert_eq!(solid(&html), solid(src), "{src:?}");
            assert_eq!(format(&html, options).1, Outcome::Unchanged, "{src:?}");
            for keep in ["<pre> x\n  y </pre>", "<script>a<b</script>", "<textarea> t </textarea>"] {
                assert_eq!(html.matches(keep).count(), src.matches(keep).count(), "{src:?}");
            }
            true
        }
        _ => false,
    }
}

/// Deterministic generators: every outcome must be lossless, whitespace-only and stable.
#[test]
fn generated_documents_never_lose_content() {
    let mut rng = Rng(0x2545F4914F6CDD1D);
    let mut formatted_count = 0;
    for _ in 0..5_000 {
        let mut src = String::new();
        tree(&mut rng, 0, &mut src);
        for options in [full(), Options::default(), Options { indent: Indent::Tab, insert_breaks: true }] {
            formatted_count += check(&src, &options) as usize;
        }
    }
    assert!(formatted_count > 5_000, "generator too weak: {formatted_count}");

    const PARTS: &[&str] = &[
        "<div>", "</div>", "<p>", "</p>", "<ul>", "</ul>", "<li>", "</li>", " ", "\n", "\n\n", "text",
        "<b>", "</b>", "<!-- wp:group -->", "<!-- /wp:group -->", "<!--more-->", "<br>", "<hr/>",
        "<pre> x </pre>", "<script>a<b</script>", "<table>", "</table>", "<tr>", "</tr>", "<td>",
        "</td>", "&nbsp;", "<", ">", "<!-- c -->", "\r\n", "<svg>", "</svg>", "<!--", "-->", "'", "\"",
    ];
    for _ in 0..20_000 {
        let len = rng.next(24);
        let src: String = (0..len).map(|_| rng.pick(PARTS)).collect();
        check(&src, &full());
    }
}

/// The C# host localizes issue codes; keep its table in step with the engine.
#[test]
fn host_knows_every_issue_code() {
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../../managed/OpenLiveWriter.PostEditor/RustHtml/RustHtmlProtocol.cs");
    let Ok(host) = std::fs::read_to_string(path) else { return };
    for kind in IssueKind::ALL {
        assert!(host.contains(&format!("\"{}\"", kind.code())), "{} missing from RustHtmlProtocol.cs", kind.code());
    }
}
