// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using NUnit.Framework;
using OpenLiveWriter.PostEditor;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture]
    public class StudioBridgeTests
    {
        private const string Post = "<p>Intro</p>\r\n<!--more-->\r\n<div class=\"wlWriterSmartContent\" id=\"scid:1\">x</div>";

        [Test]
        public void SameSourceIgnoresOnlyLineBreakSpelling()
        {
            Assert.IsTrue(StudioBridge.SameSource("<p>a</p>\r\n<p>b</p>", "<p>a</p>\n<p>b</p>"));
            Assert.IsTrue(StudioBridge.SameSource("a\rb", "a\nb"));
            Assert.IsFalse(StudioBridge.SameSource("<p>a</p>", "<p>a </p>"));
            Assert.IsFalse(StudioBridge.SameSource("<P>a</P>", "<p>a</p>"));
            Assert.IsFalse(StudioBridge.SameSource(null, ""));
            Assert.IsFalse(StudioBridge.SameSource("", null));
        }

        [Test]
        public void NotReadyWhenEditorCannotReport()
        {
            Assert.AreEqual(StudioApplyDecision.NotReady, StudioBridge.Decide(null, Post, "<p>new</p>"));
            Assert.AreEqual(StudioApplyDecision.NotReady, StudioBridge.Decide(Post, null, "<p>new</p>"));
            Assert.AreEqual(StudioApplyDecision.NotReady, StudioBridge.Decide(Post, Post, null));
        }

        [Test]
        public void ConflictWhenPostChangedMeanwhile()
        {
            Assert.AreEqual(StudioApplyDecision.Conflict, StudioBridge.Decide(Post + "<p>typed</p>", Post, "<p>new</p>"));
            Assert.AreEqual(StudioApplyDecision.Conflict, StudioBridge.Decide("", Post, ""));
        }

        [Test]
        public void ConflictCheckToleratesLineBreakSpelling()
        {
            string lf = StudioBridge.NormalizeLineBreaks(Post);
            Assert.AreEqual(StudioApplyDecision.Apply, StudioBridge.Decide(lf, Post, Post + "<p>more</p>"));
        }

        [Test]
        public void UnchangedResultIsNoOp()
        {
            Assert.AreEqual(StudioApplyDecision.Unchanged, StudioBridge.Decide(Post, Post, Post));
            Assert.AreEqual(StudioApplyDecision.Unchanged, StudioBridge.Decide("", "", ""));
        }

        [Test]
        public void LineBreakOnlyEditStillApplies()
        {
            Assert.AreEqual(StudioApplyDecision.Apply, StudioBridge.Decide(Post, Post, StudioBridge.NormalizeLineBreaks(Post)));
        }

        [Test]
        public void EditKeepsMoreBreakAndSmartContentVerbatim()
        {
            string result = Post.Replace("Intro", "Intro <b>bold</b>");
            Assert.AreEqual(StudioApplyDecision.Apply, StudioBridge.Decide(Post, Post, result));
            StringAssert.Contains("<!--more-->", result);
            StringAssert.Contains("id=\"scid:1\"", result);
        }

        [Test]
        public void ClearingTheBodyIsAllowed()
        {
            Assert.AreEqual(StudioApplyDecision.Apply, StudioBridge.Decide(Post, Post, ""));
        }

        [Test]
        public void RejectsPreviewOrDocumentFrame()
        {
            Assert.AreEqual(StudioApplyDecision.Rejected,
                StudioBridge.Decide(Post, Post, "<!DOCTYPE html><html><head></head><body>" + Post + "</body></html>"));
            Assert.AreEqual(StudioApplyDecision.Rejected, StudioBridge.Decide(Post, Post, "<BODY class='x'>" + Post));
            Assert.AreEqual(StudioApplyDecision.Rejected, StudioBridge.Decide(Post, Post, Post + "</body >"));
        }

        [Test]
        public void FrameCheckIgnoresCommentsLookalikesAndExistingFrames()
        {
            Assert.IsFalse(StudioBridge.IntroducesDocumentFrame(Post, Post + "<!-- <html><body> -->"));
            Assert.IsFalse(StudioBridge.IntroducesDocumentFrame(Post, "<header>h</header><bodyguard/><htmlx/>"));
            Assert.IsFalse(StudioBridge.IntroducesDocumentFrame(Post, "&lt;html&gt;&lt;body&gt;"));

            string legacy = "<script>var s='<body>';</script>";
            Assert.IsFalse(StudioBridge.IntroducesDocumentFrame(legacy, legacy + "<p>edit</p>"));
            Assert.IsTrue(StudioBridge.IntroducesDocumentFrame(legacy, legacy + "<body>"));
        }

        [Test]
        public void TargetModePrefersSourceView()
        {
            foreach (EditingMode mode in new[] { EditingMode.Wysiwyg, EditingMode.Preview, EditingMode.Source, EditingMode.PlainText })
                Assert.AreEqual(EditingMode.Source, StudioBridge.TargetMode(mode, true));
        }

        [Test]
        public void TargetModeWithoutSourceViewAvoidsPreviewAndPlainText()
        {
            Assert.AreEqual(EditingMode.Wysiwyg, StudioBridge.TargetMode(EditingMode.Preview, false));
            Assert.AreEqual(EditingMode.Wysiwyg, StudioBridge.TargetMode(EditingMode.PlainText, false));
            Assert.AreEqual(EditingMode.Wysiwyg, StudioBridge.TargetMode(EditingMode.Wysiwyg, false));
        }
    }
}
