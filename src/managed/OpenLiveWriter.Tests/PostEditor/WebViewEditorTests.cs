// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.IO;
using OpenLiveWriter.PostEditor;
using OpenLiveWriter.PostEditor.SupportingFiles;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;
using NUnit.Framework;
using OpenLiveWriter.BlogClient.Detection;
using OpenLiveWriter.PostEditor.PostHtmlEditing;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture, Apartment(ApartmentState.STA)]
    public partial class WebViewEditorTests
    {
        [Test]
        public void SourcePreservesLayoutAndFormatsCollapsedBlocksOnlyForDisplay()
        {
            using (var source = new HtmlSourceEditorControl(null, null, null))
            {
                const string original = "<!--\n  中文\n-->\n<div>\n  <p style='color:#eee'>A <b>B</b> C</p>\n</div>";
                source.LoadHtmlFragment(original);
                Assert.AreEqual(original.Replace("\n", "\r\n"), source.GetRawText());
                source.SetWordWrap(true);
                Assert.AreEqual(original, source.GetEditedHtml(false));
                source.SetWordWrap(false);
                Assert.AreEqual(original, source.GetEditedHtml(false));
                const string compact = "<div>  <p>第一段</p> <p>第二段</p></div><!--more--><pre><p>a</p>  <p>b</p></pre>";
                source.LoadHtmlFragment(compact);
                StringAssert.Contains("<div>\r\n  <p>第一段</p>\r\n  <p>第二段</p>\r\n</div>", source.GetRawText());
                StringAssert.Contains("<pre><p>a</p>  <p>b</p></pre>", source.GetRawText());
                Assert.AreEqual(compact, source.GetEditedHtml(true));
                source.EditorControl.Text = source.GetRawText().Replace("第一段", "新內容");
                StringAssert.Contains("新內容", source.GetEditedHtml(false));
            }
        }

        [Test]
        public void ClassicEditorFindsTheRequestedPictureInsideALink()
        {
            var doc = (mshtml.IHTMLDocument2)new mshtml.HTMLDocumentClass();
            const string src = "file:///C:/Writer%20Tests/cover.png";
            doc.write(new object[] { "<html><body><img src='" + src + "'><img src='about:blank'>" +
                "<a href='about:blank'><img id='target' src='" + src + "'></a></body></html>" });
            doc.close();
            var body = (mshtml.IHTMLElement2)doc.body;
            Assert.AreEqual("target", BlogPostHtmlEditorControl.FindPicture(body, src, 1).id);
            Assert.IsNull(BlogPostHtmlEditorControl.FindPicture(body, src, 2));
        }

        [Test]
        public void PreviewRetainsUnmodifiedSource()
        {
            using (var preview = new BlogPostWebViewPreviewEditorControl(null))
            {
                preview.SetPostHtmlSnapshot("title", "<P>original</P>");
                Assert.IsTrue(preview.ReadOnly);
                Assert.IsFalse(preview.IsDirty);
                Assert.AreEqual("<P>original</P>", preview.GetEditedHtml(false));
            }
        }

        [TestCase(false)]
        [TestCase(true)]
        public void LiveEditingAndStartupFailure(bool failStartup)
        {
            if (!WebViewEditorBase.IsRuntimeAvailable())
                Assert.Ignore("WebView2 Runtime is required for this integration test.");

            string path = Path.Combine(Path.GetTempPath(), "WriterTest-" + Guid.NewGuid().ToString("N"));
            new RestDraftTests().PrepareIsolatedEnvironment();
            if (GlobalEditorOptions.ContentTarget == null)
                GlobalEditorOptions.Init(new OpenLiveWriterContentTarget(), new OpenLiveWriterSettingsProvider());
            if (failStartup) File.WriteAllText(path, "Not a directory");
            Exception error = null;
            using (var form = new Form { ShowInTaskbar = false, Opacity = 0 })
            using (var editor = new BlogPostWebViewEditorControl(null, path))
            {
                form.Controls.Add(editor);
                form.Shown += async delegate
                {
                    try { await CheckEditor(editor, failStartup); }
                    catch (Exception ex) { error = ex; }
                    finally { form.Close(); }
                };
                form.ShowDialog();
            }
            if (failStartup) File.Delete(path);
            else if (Directory.Exists(path))
            {
                // Browser processes may hold the profile briefly after disposal.
                for (int i = 0; i < 20; i++)
                {
                    try { Directory.Delete(path, true); break; }
                    catch (IOException) { Thread.Sleep(100); }
                    catch (UnauthorizedAccessException) { Thread.Sleep(100); }
                }
            }
            if (error != null) Assert.Fail(error.ToString());
        }

        private static async Task CheckEditor(BlogPostWebViewEditorControl editor, bool failStartup)
        {
            var web = editor.Controls.OfType<WebView2>().Single();
            var title = editor.Controls.OfType<TextBox>().Single();
            bool failed = false;
            int edits = 0;
            editor.Failed += delegate { failed = true; };
            editor.IsDirtyEvent += delegate { edits++; };
            var template = new BlogEditingTemplate("<html><body>{post-title}{post-body}</body></html>");
            const string original = "<P class='x'>Hello</P><img src='bad' onerror='window.hacked=1'>";
            editor.LoadHtmlFragment("first", "discard", "", template);
            editor.LoadHtmlFragment("second", original, "", template);
            for (int i = 0; i < 320 && !failed; i++)
            {
                await Task.Delay(100);
                if (web.CoreWebView2 != null &&
                    await web.ExecuteScriptAsync("!!document.querySelector('main[contenteditable=true]')") == "true")
                    break;
            }
            Assert.AreEqual(failStartup, failed);
            Assert.AreEqual(original, editor.GetEditedHtmlFast());
            Assert.AreEqual("second", editor.GetEditedTitleHtml());
            Assert.IsFalse(editor.IsDirty);
            Assert.AreEqual(0, edits);
            if (failed) return;

            Assert.AreEqual("false", await web.ExecuteScriptAsync("!!window.hacked"));
            Assert.AreEqual("\"Hello\"", await web.ExecuteScriptAsync("document.querySelector('main').innerText.trim()"));
            title.Text = "中文標題";
            Assert.AreEqual(title.Text, editor.GetEditedTitleHtml());
            Assert.AreEqual(original, editor.GetEditedHtml(false));
            await web.ExecuteScriptAsync("document.querySelector('main').focus(); document.execCommand('selectAll');" +
                "document.execCommand('insertText',false,'hello世界')");
            StringAssert.Contains("hello世界", editor.GetEditedHtmlFast());
            Assert.AreEqual(2, edits);
            Assert.IsTrue(editor.IsDirty);

            editor.LoadHtmlFragment("third", "<p>next</p>", "", template);
            await web.ExecuteScriptAsync("chrome.webview.hostObjects.sync.writer.UpdateBody(2,'stale')");
            Assert.AreEqual("<p>next</p>", editor.GetEditedHtmlFast());
            Assert.AreEqual(2, edits);

            var images = new BlogPostImageDataList();
            var storage = new BlogPostSupportingFileStorage();
            var files = new SupportingFileService(storage);
            editor.SetImageContext(files, images);
            var clipboard = new DataObject();
            using (var bitmap = new System.Drawing.Bitmap(80, 40))
            {
                clipboard.SetData(DataFormats.Bitmap, bitmap);
                clipboard.SetData(DataFormats.UnicodeText, "Office text");
                editor.PasteData(clipboard);
                Assert.AreEqual(0, images.Count);
                for (int i = 0; i < 100 && !editor.GetEditedHtmlFast().Contains("Office text"); i++)
                    await Task.Delay(25);
                StringAssert.Contains("Office text", editor.GetEditedHtmlFast());
                editor.PasteData(clipboard, true);
            }
            Assert.AreEqual(1, images.Count);
            const string img = "document.querySelector('main img')";
            for (int i = 0; i < 300 && await web.ExecuteScriptAsync(img + "?.naturalWidth") != "80"; i++)
                await Task.Delay(50);
            StringAssert.Contains("file://", editor.GetEditedHtmlFast());
            StringAssert.DoesNotContain("writer-images.invalid", editor.GetEditedHtmlFast());
            Assert.AreEqual("80", await web.ExecuteScriptAsync(img + ".naturalWidth"));
            var local = editor.GetEditedHtmlFast();
            CheckClipboardDraft(local, storage, files, images);
            editor.LoadHtmlFragment("attachment", local + "\r\n<!--more-->\r\n<P id='media-edit'>one</P>", "", template);
            await WaitForFidelityDocument(web, "media-edit");
            await web.ExecuteScriptAsync("document.querySelector('#media-edit').textContent='two';" +
                "document.querySelector('main').dispatchEvent(new InputEvent('input'))");
            StringAssert.StartsWith(local + "\r\n<!--more-->\r\n", editor.GetEditedHtmlFast());
            StringAssert.Contains("two", editor.GetEditedHtmlFast());
            StringAssert.DoesNotContain("writer-images.invalid", editor.GetEditedHtmlFast());
            StringAssert.DoesNotContain("data-writer-", editor.GetEditedHtmlFast());
            await CheckPicture(editor, web);
            await CheckHome(editor, web);
            await CheckFormatting(editor, web);
            await CheckFidelity(editor, web);
            await CheckLinks(editor, web);
            await CheckInsert(editor, web);
        }
    }
}
