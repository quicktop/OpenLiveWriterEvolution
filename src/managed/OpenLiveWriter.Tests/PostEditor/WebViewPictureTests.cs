// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;
using NUnit.Framework;
using Alignment = OpenLiveWriter.Api.Alignment;
using OpenLiveWriter.BlogClient.Detection;
using OpenLiveWriter.Localization;
using OpenLiveWriter.PostEditor.PostHtmlEditing;

namespace OpenLiveWriter.Tests.PostEditor
{
    public partial class WebViewEditorTests
    {
        private static async Task CheckPicture(BlogPostWebViewEditorControl editor, WebView2 web)
        {
            const string image = "data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='80'%20height='40'/%3E";
            const string markup = "<img id='first' width='80' height='40' src=\"" + image + "\">" +
                "<img id='second' width='80' height='40' src=\"" + image + "\">" +
                "<span id='preceding'>Prior</span><a id='shared' href='https://example.org/shared'>Caption " +
                "<img id='third' src=\"" + image + "\"></a>";
            var template = new BlogEditingTemplate("<html><body>{post-title}{post-body}</body></html>");
            editor.LoadHtmlFragment("Pictures", markup, "", template);
            Assert.IsNull(editor.PictureState);

            for (int i = 0; i < 80; i++)
            {
                if (await web.ExecuteScriptAsync("document.querySelector('#second')?.naturalWidth") == "80") break;
                await Task.Delay(25);
            }
            await web.ExecuteScriptAsync("document.querySelector('main').focus(); document.querySelector('#second').click();");
            await WaitForPicture(() => editor.PictureState?.NaturalWidth == 80);
            Assert.AreEqual(markup, editor.GetEditedHtmlFast(), "Selection must leave the post source unchanged.");
            var selected = editor.PictureState;
            Assert.IsTrue(selected.Locked);

            editor.SendPictureCommand(selected, "width", 40);
            await WaitForPicture(() => editor.PictureState?.Width == 40 && editor.PictureState?.Height == 20);
            Assert.AreEqual("80", await web.ExecuteScriptAsync("document.querySelector('#first').width"));
            editor.SendPictureCommand(editor.PictureState, "lock");
            await WaitForPicture(() => editor.PictureState?.Locked == false);
            editor.SendPictureCommand(editor.PictureState, "height", 32);
            await WaitForPicture(() => editor.PictureState?.Height == 32);
            Assert.AreEqual(40, editor.PictureState.Width);

            editor.SendPictureCommand(editor.PictureState, "alignment", "center");
            await WaitForPicture(() => editor.PictureState?.Alignment == Alignment.Center);
            editor.SendPictureCommand(editor.PictureState, "alt", new { alt = "Picture alt", title = "Picture title" });
            await WaitForPicture(() => editor.PictureState?.Alt == "Picture alt" && editor.PictureState?.Title == "Picture title");

            const string link = "https://example.org/photo";
            editor.SendPictureCommand(editor.PictureState, "link", new { href = link, title = "Photo", target = "_blank", rel = "nofollow" });
            await WaitForPicture(() => editor.PictureState?.Href == link && editor.PictureState?.Target == "_blank");
            Assert.AreEqual("Photo", editor.PictureState.LinkTitle);
            Assert.AreEqual("nofollow", editor.PictureState.Rel);
            Assert.AreEqual("\"https://example.org/photo\"", await web.ExecuteScriptAsync("document.querySelector('#second').closest('a').href"));

            editor.SendPictureCommand(editor.PictureState, "link");
            await WaitForPicture(() => editor.PictureState?.Href == "");
            Assert.AreEqual("true", await web.ExecuteScriptAsync("!document.querySelector('#second').closest('a')"));

            string fallbackSource = null;
            int fallbackOccurrence = -1;
            Action<string, int> fallback = (source, occurrence) => { fallbackSource = source; fallbackOccurrence = occurrence; };
            editor.PictureFormatRequested += fallback;
            try
            {
                await web.ExecuteScriptAsync("document.querySelector('[data-action=format]').click()");
                await WaitForPicture(() => fallbackOccurrence >= 0);
                Assert.AreEqual(image, fallbackSource);
                Assert.AreEqual(1, fallbackOccurrence);
            }
            finally { editor.PictureFormatRequested -= fallback; }

            Assert.IsFalse(editor.CanUseClassicPictureTool(editor.PictureState), "Only attached local pictures can use the classic watermark.");
            string toolSource = null;
            int toolOccurrence = -1;
            CommandId? toolCommand = null;
            Action<string, int, CommandId> tool = (source, occurrence, command) =>
            {
                toolSource = source; toolOccurrence = occurrence; toolCommand = command;
            };
            editor.PictureToolRequested += tool;
            try
            {
                string beforeHandoff = editor.GetEditedHtmlFast();
                editor.RequestClassicPictureTool(editor.PictureState, CommandId.Watermark);
                await WaitForPicture(() => toolCommand.HasValue);
                Assert.AreEqual(image, toolSource);
                Assert.AreEqual(1, toolOccurrence);
                Assert.AreEqual(CommandId.Watermark, toolCommand);
                Assert.AreEqual(beforeHandoff, editor.GetEditedHtmlFast(), "Handing off must not edit the post.");
            }
            finally { editor.PictureToolRequested -= tool; }

            await web.ExecuteScriptAsync("document.querySelector('#third').click()");
            await WaitForPicture(() => editor.PictureState?.CanEditLink == false);
            editor.SendPictureCommand(editor.PictureState, "alt", new { alt = "Shared image", title = "" });
            await WaitForPicture(() => editor.PictureState?.Alt == "Shared image");
            Assert.AreEqual("\"Caption\"", await web.ExecuteScriptAsync("document.querySelector('#shared').textContent.trim()"));
            Assert.AreEqual("true", await web.ExecuteScriptAsync("!!document.querySelector('#shared #third')"));
            Assert.AreEqual("\"preceding\"", await web.ExecuteScriptAsync("document.querySelector('#shared').previousElementSibling?.id"));
            StringAssert.DoesNotContain("\u200b", editor.GetEditedHtmlFast());

            editor.Controls.OfType<TextBox>().Single().Focus();
            await WaitForPicture(() => editor.PictureState == null);
            editor.LoadHtmlFragment("Wide", "<img id='wide' width='1600' height='900' src=\"" + image + "\">", "", template);
            for (int i = 0; i < 60 && await web.ExecuteScriptAsync("!!document.getElementById('wide')") != "true"; i++) await Task.Delay(25);
            editor.FocusBody();
            await web.ExecuteScriptAsync("document.querySelector('#wide').click()");
            await WaitForPicture(() => editor.PictureState?.Width == 1600 && editor.PictureState?.Height == 900);
            editor.SendPictureCommand(editor.PictureState, "width", 800);
            await WaitForPicture(() => editor.PictureState?.Width == 800 && editor.PictureState?.Height == 450);
            StringAssert.Contains("height=\"450\"", editor.GetEditedHtmlFast());
            editor.LoadHtmlFragment("Other post", "<p>Next</p>", "", template);
            await web.ExecuteScriptAsync("chrome.webview.postMessage('pictureState:' + JSON.stringify({generation:" +
                selected.Generation + ",id:" + selected.Id + "}))");
            editor.SendPictureCommand(selected, "width", 10);
            await Task.Delay(100);
            Assert.IsNull(editor.PictureState);
            Assert.AreEqual("<p>Next</p>", editor.GetEditedHtmlFast());
        }

        [Test]
        public void PictureToolMessagesOnlyOpenKnownClassicTools()
        {
            string source;
            int occurrence;
            CommandId command;
            Assert.IsTrue(BlogPostWebViewEditorControl.TryParsePictureTool(
                "pictureTool:3:watermark:2:file:///C:/Post/image_1.png", 3, out source, out occurrence, out command));
            Assert.AreEqual("file:///C:/Post/image_1.png", source);
            Assert.AreEqual(2, occurrence);
            Assert.AreEqual(CommandId.Watermark, command);

            foreach (var message in new[]
            {
                "pictureTool:2:watermark:0:file:///C:/a.png",
                "pictureTool:3:crop:0:file:///C:/a.png",
                "pictureTool:3:watermark:-1:file:///C:/a.png",
                "pictureTool:3:watermark:0:",
                "pictureTool:3:watermark",
                "formatImage:3:0:file:///C:/a.png",
                null
            })
                Assert.IsFalse(BlogPostWebViewEditorControl.TryParsePictureTool(message, 3, out source, out occurrence, out command), message);
        }

        [Test]
        public void ClassicPictureToolMatchesTheHandedOffSource()
        {
            Assert.IsTrue(PictureEditingManager.IsSamePictureSource("file:///C:/Post/a%20b.png", "file:///C:/Post/a b.png"));
            Assert.IsTrue(PictureEditingManager.IsSamePictureSource("https://example.org/a.png", "https://example.org/a.png"));
            Assert.IsFalse(PictureEditingManager.IsSamePictureSource("file:///C:/Post/a.png", "file:///C:/Post/b.png"));
            Assert.IsFalse(PictureEditingManager.IsSamePictureSource("https://example.org/a.png#1", "https://example.org/a.png#2"));
            Assert.IsFalse(PictureEditingManager.IsSamePictureSource(null, "file:///C:/Post/a.png"));
        }

        [Test]
        public void ClipboardFileListSkipsDocumentsAndKeepsFollowingPictures()
        {
            var files = new[] { "first.docx", "image.PNG", "notes.txt", "last.jpg" };
            CollectionAssert.AreEqual(new[] { "image.PNG", "last.jpg" },
                Array.FindAll(files, BlogPostWebViewEditorControl.IsClipboardPicture));
        }

        [Test]
        public void ClipboardPngIsReadFromStreamsAndBytes()
        {
            var bytes = new byte[] { 0x89, 0x50, 0x4E, 0x47 };
            var stream = new DataObject();
            stream.SetData("PNG", false, new MemoryStream(bytes));
            CollectionAssert.AreEqual(bytes, BlogPostWebViewEditorControl.GetPngData(stream));

            var browser = new DataObject();
            browser.SetData("image/png", false, bytes);
            CollectionAssert.AreEqual(bytes, BlogPostWebViewEditorControl.GetPngData(browser));

            var text = new DataObject();
            text.SetData(DataFormats.UnicodeText, "text");
            Assert.IsNull(BlogPostWebViewEditorControl.GetPngData(text));
        }

        private static async Task WaitForPicture(Func<bool> condition)
        {
            for (int i = 0; i < 80 && !condition(); i++) await Task.Delay(25);
            Assert.IsTrue(condition(), "The WebView2 picture operation did not reach the expected state.");
        }
    }
}
