// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.IO;
using NUnit.Framework;
using OpenLiveWriter.PostEditor.RustHtml;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture]
    public class RustHtmlTests
    {
        private sealed class StubEngine : IRustHtmlEngine
        {
            private readonly Func<string, string> _respond;
            internal string LastRequest;
            internal int Calls;

            internal StubEngine(Func<string, string> respond)
            {
                _respond = respond;
            }

            public string Run(string request)
            {
                Calls++;
                LastRequest = request;
                return _respond(request);
            }
        }

        private static string Response(string status, string body = "", string extra = "")
        {
            return "OLWHTML/1\nstatus=" + status + "\nchanged=2\nblocks=3\nissues=0\n" + extra + "\n" + body;
        }

        [Test]
        public void RequestEnvelopeCarriesOptionsAndExactBody()
        {
            const string html = "<p>中文\r\n\n</p>";
            string request = RustHtmlReport.BuildRequest("format", new RustHtmlOptions { Indent = RustHtmlIndent.Tab, InsertBreaks = true }, html);
            Assert.AreEqual("OLWHTML/1\nop=format\nindent=tab\nbreaks=1\n\n" + html, request);
            Assert.AreEqual("OLWHTML/1\nop=analyze\n\n", RustHtmlReport.BuildRequest("analyze", null, ""));
        }

        [Test]
        public void ResponseParsingReadsCountsIssuesAndBody()
        {
            var report = RustHtmlReport.Parse("OLWHTML/1\nstatus=refused\nchanged=0\nmore=1\nissues=2\nissue=mismatched-end-tag 12\nissue=unclosed-block 40\n\n");
            Assert.AreEqual("refused", report.Status);
            Assert.AreEqual(1, report.Count("more"));
            Assert.AreEqual(0, report.Count("missing"));
            Assert.AreEqual(2, report.Issues.Count);
            Assert.AreEqual("unclosed-block", report.Issues[1].Code);
            Assert.AreEqual(40, report.Issues[1].Line);
            Assert.IsNull(report.Body);

            var formatted = RustHtmlReport.Parse(Response("formatted", "<div>\n\n  <p>a</p>\n</div>"));
            Assert.AreEqual("<div>\n\n  <p>a</p>\n</div>", formatted.Body);

            Assert.IsNull(RustHtmlReport.Parse(null));
            Assert.IsNull(RustHtmlReport.Parse("<p>"));
            Assert.IsNull(RustHtmlReport.Parse("OLWHTML/1\nstatus=ok\n"));
            Assert.IsNull(RustHtmlReport.Parse("OLWHTML/1\nchanged=1\n\n"));
            Assert.IsNull(RustHtmlReport.Parse("OLWHTML/1\nstatus=refused\nissue=broken\n\n"));
        }

        [Test]
        public void WhitespaceGuardIgnoresOnlyHtmlWhitespace()
        {
            Assert.IsTrue(RustHtmlFormatter.OnlyWhitespaceDiffers("<div><p>a b</p></div>", "<div>\r\n\t<p>a b</p>\n</div>"));
            Assert.IsFalse(RustHtmlFormatter.OnlyWhitespaceDiffers("<p>a</p>", "<p>a</p><p>"));
            Assert.IsFalse(RustHtmlFormatter.OnlyWhitespaceDiffers("<p class=a>", "<p class=b>"));
            Assert.IsFalse(RustHtmlFormatter.OnlyWhitespaceDiffers("<p>a </p>", "<p>a </p>"), "NBSP is content");
            Assert.IsFalse(RustHtmlFormatter.OnlyWhitespaceDiffers("<p>a</p>", null));
        }

        [Test]
        public void ResultChangingContentIsNeverReturned()
        {
            const string html = "<div><p>a</p></div>";
            var engine = new StubEngine(_ => Response("formatted", "<div>\n  <p>b</p>\n</div>"));
            var result = RustHtmlFormatter.Format(engine, html, null);
            Assert.AreEqual(RustHtmlOutcome.Failed, result.Outcome);
            Assert.AreEqual(html, result.Html);
        }

        [Test]
        public void FormattedRefusedAndBrokenResponsesMapToOutcomes()
        {
            const string html = "<div><p>a</p></div>";
            var ok = RustHtmlFormatter.Format(new StubEngine(_ => Response("formatted", "<div>\n  <p>a</p>\n</div>")), html, null);
            Assert.AreEqual(RustHtmlOutcome.Formatted, ok.Outcome);
            Assert.AreEqual("<div>\n  <p>a</p>\n</div>", ok.Html);
            Assert.AreEqual(3, ok.Report.Count("blocks"));

            var refused = RustHtmlFormatter.Format(new StubEngine(_ => Response("refused", "", "issue=implicit-close 1\n")), html, null);
            Assert.AreEqual(RustHtmlOutcome.Refused, refused.Outcome);
            Assert.AreEqual(html, refused.Html);

            Assert.AreEqual(RustHtmlOutcome.Unchanged, RustHtmlFormatter.Format(new StubEngine(_ => Response("unchanged")), html, null).Outcome);
            Assert.AreEqual(RustHtmlOutcome.Failed, RustHtmlFormatter.Format(new StubEngine(_ => null), html, null).Outcome);
            Assert.AreEqual(RustHtmlOutcome.Failed, RustHtmlFormatter.Format(new StubEngine(_ => { throw new InvalidOperationException(); }), html, null).Outcome);
            Assert.AreEqual(RustHtmlOutcome.Failed, RustHtmlFormatter.Format(new StubEngine(_ => Response("surprise")), html, null).Outcome);
            Assert.AreEqual(RustHtmlOutcome.Unavailable, RustHtmlFormatter.Format(null, html, null).Outcome);
        }

        [Test]
        public void LoneSurrogatesNeverReachTheEngine()
        {
            var engine = new StubEngine(_ => Response("formatted", "x"));
            var result = RustHtmlFormatter.Format(engine, "<p>\ud800</p>", null);
            Assert.AreEqual(RustHtmlOutcome.Failed, result.Outcome);
            Assert.AreEqual(0, engine.Calls);
            Assert.IsFalse(RustHtmlFormatter.HasLoneSurrogate("<p>😀</p>"));
        }

        [Test]
        public void MissingDllLeavesTheEditorWorking()
        {
            string empty = Path.Combine(Path.GetTempPath(), "olw-html-missing-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(empty);
            try
            {
                Assert.IsNull(RustHtmlNative.TryLoad(empty));
                Assert.IsNull(RustHtmlNative.TryLoad(null));
                File.WriteAllText(Path.Combine(empty, RustHtmlNative.DllName), "not a DLL");
                Assert.IsNull(RustHtmlNative.TryLoad(empty), "an invalid file must be rejected, not thrown");
            }
            finally
            {
                Directory.Delete(empty, true);
            }
        }

        [Test]
        public void EveryIssueCodeHasBothLanguages()
        {
            foreach (string code in RustHtmlText.IssueCodes)
            {
                string zh = RustHtmlText.Issue(code, true), en = RustHtmlText.Issue(code, false);
                Assert.AreNotEqual(RustHtmlText.Issue("?", true).TrimEnd('?') + code, zh, code);
                Assert.AreNotEqual(RustHtmlText.Issue("?", false).TrimEnd('?') + code, en, code);
                Assert.AreNotEqual(zh, en, code);
            }
            Assert.AreEqual("Uncertain structure: future-code", RustHtmlText.Issue("future-code", false));
            Assert.AreEqual("無法確認的結構：future-code", RustHtmlText.Issue("future-code", true));
        }

        // Runs only when olw_html.dll (x86) is beside the test assembly or in OLW_HTML_DIR.
        private static IRustHtmlEngine NativeOrIgnore()
        {
            foreach (string directory in new[] { AppDomain.CurrentDomain.BaseDirectory, Environment.GetEnvironmentVariable("OLW_HTML_DIR") })
            {
                var native = RustHtmlNative.TryLoad(directory);
                if (native != null)
                    return native;
            }
            Assert.Ignore("olw_html.dll is not available; build src/rust/html for i686 to run native tests.");
            return null;
        }

        [Test]
        public void NativeFormattingKeepsGutenbergMoreScriptsAndPreformattedText()
        {
            IRustHtmlEngine engine = NativeOrIgnore();
            const string html = "<!-- wp:group -->\r\n<div class=\"wp-block-group\"><!-- wp:paragraph --><p>中文  <em>行內</em>\r\n空白&nbsp;</p><!-- /wp:paragraph -->" +
                "<!-- wp:more --><!--more--><!-- /wp:more --><pre>  keep\r\n\tme </pre><script>if (a < b) document.write('</p>');</script></div>\r\n<!-- /wp:group -->";
            var result = RustHtmlFormatter.Format(engine, html, new RustHtmlOptions { InsertBreaks = true });
            Assert.AreEqual(RustHtmlOutcome.Formatted, result.Outcome);
            Assert.AreEqual(
                "<!-- wp:group -->\r\n<div class=\"wp-block-group\">\r\n  <!-- wp:paragraph -->\r\n  <p>中文  <em>行內</em>\r\n空白&nbsp;</p>\r\n  <!-- /wp:paragraph -->\r\n" +
                "  <!-- wp:more -->\r\n  <!--more-->\r\n  <!-- /wp:more -->\r\n  <pre>  keep\r\n\tme </pre>\r\n  <script>if (a < b) document.write('</p>');</script>\r\n</div>\r\n<!-- /wp:group -->",
                result.Html);
            Assert.AreEqual(1, result.Report.Count("more"));
            Assert.AreEqual(3, result.Report.Count("blocks"));
            Assert.AreEqual(RustHtmlOutcome.Unchanged, RustHtmlFormatter.Format(engine, result.Html, new RustHtmlOptions { InsertBreaks = true }).Outcome);
        }

        [Test]
        public void NativeConservativeModeDoesNotInsertBreaks()
        {
            IRustHtmlEngine engine = NativeOrIgnore();
            Assert.AreEqual(RustHtmlOutcome.Unchanged, RustHtmlFormatter.Format(engine, "<div><p>a</p><p>b</p></div>", null).Outcome);
            var result = RustHtmlFormatter.Format(engine, "<div>\n<p>a</p>    <p>b</p></div>", new RustHtmlOptions { Indent = RustHtmlIndent.FourSpaces });
            Assert.AreEqual("<div>\n    <p>a</p>\n    <p>b</p></div>", result.Html);
        }

        [Test]
        public void NativeUncertainStructureIsRefusedWithLines()
        {
            IRustHtmlEngine engine = NativeOrIgnore();
            const string html = "<div>\n<p>a\n<div>b</div></p>\n</div>";
            var result = RustHtmlFormatter.Format(engine, html, new RustHtmlOptions { InsertBreaks = true });
            Assert.AreEqual(RustHtmlOutcome.Refused, result.Outcome);
            Assert.AreSame(html, result.Html);
            Assert.AreEqual("implicit-close", result.Report.Issues[0].Code);
            Assert.AreEqual(3, result.Report.Issues[0].Line);

            var analysis = RustHtmlFormatter.Analyze(engine, "<p>ok</p>");
            Assert.AreEqual(RustHtmlOutcome.Unchanged, analysis.Outcome);
            Assert.AreEqual("ok", analysis.Report.Status);
        }

        [Test]
        public void NativeRoundTripsLargeUnicodeDocuments()
        {
            IRustHtmlEngine engine = NativeOrIgnore();
            var builder = new System.Text.StringBuilder();
            for (int i = 0; i < 5000; i++)
                builder.Append("<!-- wp:paragraph -->\n<p>段落 ").Append(i).Append(" 😀 &amp;</p>\n<!-- /wp:paragraph -->\n\n");
            string html = builder.ToString();
            var result = RustHtmlFormatter.Format(engine, html, new RustHtmlOptions { InsertBreaks = true });
            Assert.AreEqual(RustHtmlOutcome.Unchanged, result.Outcome);
            Assert.AreSame(html, result.Html);
            Assert.AreEqual(5000, result.Report.Count("blocks"));
        }
    }
}
