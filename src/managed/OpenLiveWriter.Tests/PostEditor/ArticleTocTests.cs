// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Text.RegularExpressions;
using System.Threading;
using System.Windows.Forms;
using NUnit.Framework;
using OpenLiveWriter.PostEditor;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture]
    public class ArticleTocTests
    {
        [Test]
        public void AddsAnchorsWithoutRewritingArticleMarkupOrSplittingBlocks()
        {
            const string intro = "  <P data-a='1'> Intro &amp; <Gadget-x>unknown</Gadget-x></P>\r\n<!--more-->\r\n";
            const string original = "  <!-- wp:group -->\r\n<DiV class='wp-block-group'>\r\n" +
                "  <!-- wp:heading -->\r\n  <H2 CLASS='title' >中文 &amp; <em>重點</em></H2>\r\n" +
                "  <!-- /wp:heading -->\r\n  <h3>Step&nbsp;one</h3>\r\n</DiV>\r\n<!-- /wp:group -->\r\n" +
                "<TABLE><TR><TD data-value='a > b'>unchanged</TD></TR></TABLE>\r\n";
            var result = Build(intro + original, ArticleTocPosition.BeforeFirstHeading);
            string exactBody = original.Replace("<H2 CLASS", "<H2 id=\"中文-重點\" CLASS").Replace("<h3>", "<h3 id=\"step-one\">");
            Assert.AreEqual(intro + "\r\n" + exactBody, RemoveToc(result.Html));
            StringAssert.StartsWith(intro + ArticleTocMarkup.StartMarker + "\r\n", result.Html);
            Assert.AreEqual("中文 & 重點", result.Entries[0].Text);
            Assert.AreEqual("Step one", result.Entries[0].Children[0].Text);
            StringAssert.Contains("href=\"#%E4%B8%AD%E6%96%87-%E9%87%8D%E9%BB%9E\">中文 &amp; 重點</a>\r\n      <ul>", result.Html);
        }

        [Test]
        public void KeepsValidIdsAndResolvesCollisionsWithAllArticleAnchors()
        {
            const string source = "<p ID='alpha'></p><a NAME='alpha-2'></a><h2 id='&#97;lpha'>Alpha</h2>" +
                "<h2>Alpha</h2><h3 id=\"keep&amp;me\">Another</h3><h2 id>Alpha</h2>" +
                "<h2 id=shared>First shared</h2><h2 id=shared>Second shared</h2>";
            var result = Build(source, ArticleTocPosition.Start);
            StringAssert.Contains("<h2 id='alpha-3'>Alpha</h2><h2 id=\"alpha-4\">Alpha</h2>", result.Html);
            StringAssert.Contains("<h3 id=\"keep&amp;me\">Another</h3><h2 id=\"alpha-5\">Alpha</h2>", result.Html);
            StringAssert.Contains("href=\"#keep%26me\"", result.Html);
            StringAssert.Contains("<h2 id=shared>First shared</h2><h2 id=second-shared>Second shared</h2>", result.Html);
        }

        [Test]
        public void ExcludesEmptyHiddenAndInertHeadingsAndKeepsLeadingH3AtTheRoot()
        {
            const string source = "<!-- <h2>Comment</h2> --><script>var source = '<h2>Script</h2>';</script>" +
                "<textarea><h2>Text area</h2></textarea><template><h2>Template</h2></template>" +
                "<nav><h2>Other menu</h2></nav><h2 hidden>Hidden</h2><h2><!-- blank -->&nbsp;<br></h2>" +
                "<h3>Leading</h3><h2>Literal &lt;tag&gt; and &#x4E2D; <code>x</code></h2><h3>Child</h3>";
            var result = Build(source, ArticleTocPosition.End);
            Assert.AreEqual(2, result.Entries.Count);
            Assert.AreEqual("Leading", result.Entries[0].Text);
            Assert.IsEmpty(result.Entries[0].Children);
            Assert.AreEqual("Literal <tag> and 中 x", result.Entries[1].Text);
            Assert.AreEqual("Child", result.Entries[1].Children[0].Text);
            StringAssert.Contains("Literal &lt;tag&gt; and 中 x", result.Html);
            StringAssert.Contains("<h2 hidden>Hidden</h2><h2><!-- blank -->&nbsp;<br></h2>", result.Html);
        }

        [Test]
        public void UpdatesOnlyTheWriterTocAndPreservesExistingSelectionDefaults()
        {
            const string source = "<nav><ul><li>Manual</li></ul></nav>\n<h2>Main</h2>\n<h3>Child</h3>\n";
            var initial = Build(source, ArticleTocPosition.BeforeFirstHeading, "First & only");
            var writer = new ArticleToc(initial.Html);
            Assert.IsTrue(writer.HasToc);
            Assert.AreEqual("First & only", writer.ExistingTitle);
            Assert.AreEqual("23", writer.ExistingLevels);
            ArticleToc.Result updated;
            Assert.AreEqual(ArticleTocError.None, writer.TryBuild("Updated", false, true, ArticleTocPosition.Current, out updated));
            Assert.AreEqual(RemoveToc(initial.Html), RemoveToc(updated.Html));
            Assert.AreEqual(1, Regex.Matches(updated.Html, ArticleTocMarkup.StartMarker).Count);
            StringAssert.DoesNotContain("href=\"#main\"", updated.Html);
            StringAssert.Contains("aria-label=\"Updated\" data-writer-toc-levels=\"3\"", updated.Html);
            Assert.AreEqual("3", new ArticleToc(updated.Html).ExistingLevels);
            Assert.AreEqual(updated.Html, Build(updated.Html, ArticleTocPosition.Current, "Updated", false, true).Html);
        }

        [Test]
        public void CanMoveAnExistingTocToTheEndWithoutDuplicatingIt()
        {
            var initial = Build("<h2>Main</h2>\n<h3>Child</h3>", ArticleTocPosition.Start);
            var result = Build(initial.Html, ArticleTocPosition.End);
            Assert.AreEqual(1, Regex.Matches(result.Html, ArticleTocMarkup.StartMarker).Count);
            StringAssert.EndsWith(ArticleTocMarkup.EndMarker, result.Html);
            StringAssert.Contains("<h2 id=\"main\">Main</h2>\n<h3 id=\"child\">Child</h3>\n", result.Html);
        }

        [Test]
        public void InsertsAtAReopenableBoundaryWithImplicitParagraphEnd()
        {
            const string source = "<p>Intro without an explicit end<h2>Heading</h2>";
            var result = Build(source, ArticleTocPosition.BeforeFirstHeading);
            StringAssert.StartsWith(ArticleTocMarkup.StartMarker, result.Html);
            Assert.IsTrue(new ArticleToc(result.Html).HasToc);
            Assert.AreEqual(ArticleTocError.UnsafePosition,
                new ArticleToc("<h2>Heading</h2><p>Trailing text").TryBuild("Contents", true, true, ArticleTocPosition.End, out _));
        }

        [Test]
        public void KeepsTheTocOutsideGutenbergBlocksThatContainImplicitEndTags()
        {
            const string source = "<!-- wp:paragraph --><p>Intro<!-- /wp:paragraph -->" +
                "<!-- wp:heading --><h2>Heading</h2><!-- /wp:heading -->";
            var result = Build(source, ArticleTocPosition.BeforeFirstHeading);
            StringAssert.StartsWith(ArticleTocMarkup.StartMarker, result.Html);
            StringAssert.Contains(source.Replace("<h2>", "<h2 id=\"heading\">"), result.Html);
            Assert.IsTrue(new ArticleToc(result.Html).HasToc);
        }

        [TestCase("<h2>Unclosed")]
        [TestCase("<div title='unfinished><h2>Heading</h2>")]
        [TestCase("<h2 id='first' ID='second'>Ambiguous</h2>")]
        [TestCase("<!-- wp:group --><h2>Missing Gutenberg end</h2>")]
        [TestCase("<!-- writer-toc:start --><h2>Unowned content</h2><!-- writer-toc:end -->")]
        [TestCase("<!-- writer-toc:end --><h2>Heading</h2>")]
        [TestCase("<h2>Heading</h2><!-- writer-toc:start -->")]
        public void UnsafeMarkupDoesNotProduceAnEdit(string source)
        {
            ArticleToc.Result result;
            Assert.AreEqual(ArticleTocError.UnsafeMarkup,
                new ArticleToc(source).TryBuild("Contents", true, true, ArticleTocPosition.Start, out result));
            Assert.IsNull(result);
        }

        [Test]
        public void NoSelectedHeadingsDoesNotModifyTheDocument()
        {
            var toc = new ArticleToc("<h3>Only a subheading</h3>");
            Assert.AreEqual(ArticleTocError.NoHeadings, toc.TryBuild("Contents", true, false, ArticleTocPosition.Start, out _));
            Assert.AreEqual(ArticleTocError.NoLevels, toc.TryBuild("Contents", false, false, ArticleTocPosition.Start, out _));
            Assert.AreEqual(ArticleTocError.NoTitle, toc.TryBuild(" ", true, true, ArticleTocPosition.Start, out _));
        }

        [Test, Apartment(ApartmentState.STA)]
        public void DialogReturnsHtmlOnlyAfterConfirmation()
        {
            using (var dialog = new ArticleTocDialog("<h2>Heading</h2>") { Opacity = 0 })
            {
                Assert.IsNull(dialog.ResultHtml);
                dialog.Shown += delegate
                {
                    dialog.AcceptButton.PerformClick();
                    if (dialog.DialogResult != DialogResult.OK)
                        dialog.Close();
                };
                Assert.AreEqual(DialogResult.OK, dialog.ShowDialog());
                StringAssert.Contains("<h2 id=\"heading\">Heading</h2>", dialog.ResultHtml);
            }
            using (var dialog = new ArticleTocDialog("<h2>Unclosed"))
            {
                Assert.IsFalse(((Control)dialog.AcceptButton).Enabled);
                Assert.IsNull(dialog.ResultHtml);
            }
        }

        private static ArticleToc.Result Build(string source, ArticleTocPosition position, string title = "Contents", bool h2 = true, bool h3 = true)
        {
            ArticleToc.Result result;
            Assert.AreEqual(ArticleTocError.None, new ArticleToc(source).TryBuild(title, h2, h3, position, out result));
            return result;
        }

        private static string RemoveToc(string html)
        {
            int start = html.IndexOf(ArticleTocMarkup.StartMarker, StringComparison.Ordinal);
            int end = html.IndexOf(ArticleTocMarkup.EndMarker, StringComparison.Ordinal) + ArticleTocMarkup.EndMarker.Length;
            return html.Remove(start, end - start);
        }
    }
}
