// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;
using NUnit.Framework;
using OpenLiveWriter.BlogClient.Detection;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.HtmlEditor;
using OpenLiveWriter.PostEditor.PostHtmlEditing;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture, Apartment(ApartmentState.STA)]
    public class WebViewToolbarTests
    {
        private static readonly string[] EditingItems =
        {
            "toolbarStyle", "toolbarFont", "toolbarSize", "toolbarBold", "toolbarItalic", "toolbarUnderline",
            "toolbarForeColor", "toolbarBackColor", "toolbarAlignLeft", "toolbarAlignCenter", "toolbarAlignRight",
            "toolbarJustify", "toolbarBullets", "toolbarNumbers", "toolbarLink", "toolbarPasteImage",
            "toolbarInsertPicture", "toolbarUndo", "toolbarRedo", "toolbarClearFormatting"
        };

        private static string NewProfile()
        {
            return Path.Combine(Path.GetTempPath(), "WriterToolbar-" + Guid.NewGuid().ToString("N"));
        }

        [Test]
        public void ToolbarSitsBetweenTitleAndBodyAndStartsDisabled()
        {
            using (var editor = new BlogPostWebViewEditorControl(null, NewProfile()))
            {
                var toolbar = editor.FormattingToolbar;
                var title = editor.Controls.OfType<TextBox>().Single();
                var web = editor.Controls.OfType<WebView2>().Single();
                Assert.AreSame(editor, toolbar.Parent);
                Assert.AreEqual(DockStyle.Top, toolbar.Dock);
                Assert.IsFalse(toolbar.TabStop, "The toolbar stays out of the title/body tab order.");
                Assert.IsTrue(toolbar.CanOverflow, "Narrow windows move items into the overflow menu.");

                editor.Size = new Size(900, 600);
                editor.PerformLayout();
                Assert.AreEqual(0, title.Top);
                Assert.AreEqual(title.Bottom, toolbar.Top, "The toolbar sits directly under the title.");
                Assert.AreEqual(toolbar.Bottom, web.Top, "The body starts under the toolbar.");

                foreach (string name in EditingItems)
                {
                    var item = toolbar.Items[name];
                    Assert.IsNotNull(item, name);
                    Assert.IsFalse(item.Enabled, name + " is disabled before the editor is ready.");
                    Assert.IsFalse(String.IsNullOrWhiteSpace(item.ToolTipText), name + " has a tooltip.");
                    Assert.IsFalse(String.IsNullOrWhiteSpace(item.AccessibleName), name + " has an accessible name.");
                    Assert.AreEqual(ToolStripItemOverflow.AsNeeded, item.Overflow, name);
                }
                foreach (string name in new[] { "toolbarBold", "toolbarItalic", "toolbarUnderline", "toolbarAlignCenter", "toolbarBullets",
                    "toolbarNumbers", "toolbarLink", "toolbarInsertPicture", "toolbarUndo", "toolbarRedo", "toolbarClearFormatting" })
                    Assert.IsNotNull(toolbar.Items[name].Image, name + " shows an icon.");
                Assert.AreEqual(ToolStripItemOverflow.Never, toolbar.Items["toolbarToggle"].Overflow, "The hide toggle never overflows.");
                Assert.IsFalse(toolbar.Items["toolbarPictureTools"].Available, "The picture hint waits for a selected picture.");
            }
        }

        [Test]
        public void ToolbarCollapsesToItsToggle()
        {
            using (var editor = new BlogPostWebViewEditorControl(null, NewProfile()))
            {
                var toolbar = editor.FormattingToolbar;
                editor.SetToolbarExpanded(false, false);
                Assert.IsFalse(editor.ToolbarExpanded);
                foreach (string name in EditingItems)
                    Assert.IsFalse(toolbar.Items[name].Available, name + " is hidden.");
                Assert.IsTrue(toolbar.Items.OfType<ToolStripSeparator>().All(item => !item.Available));
                Assert.IsTrue(toolbar.Items["toolbarToggle"].Available, "The toggle remains to restore the toolbar.");
                Assert.IsFalse(String.IsNullOrWhiteSpace(toolbar.Items["toolbarToggle"].ToolTipText));

                editor.SetToolbarExpanded(true, false);
                Assert.IsTrue(editor.ToolbarExpanded);
                foreach (string name in EditingItems)
                    Assert.IsTrue(toolbar.Items[name].Available, name + " is shown again.");
            }
        }

        [Test]
        public void ToolbarValuesMapToEditorFormatting()
        {
            Assert.AreEqual(0, BlogPostWebViewEditorControl.ToolbarStyleIndex("p"));
            Assert.AreEqual(3, BlogPostWebViewEditorControl.ToolbarStyleIndex("h3"));
            Assert.AreEqual(-1, BlogPostWebViewEditorControl.ToolbarStyleIndex("li"));
            Assert.AreEqual(-1, BlogPostWebViewEditorControl.ToolbarStyleIndex(null));

            var htmlSizes = BlogPostWebViewEditorControl.ToolbarFontSizes.Select(HTMLElementHelper.PointFontSizeToHtmlFontSize).ToArray();
            CollectionAssert.AreEqual(new[] { 1, 2, 3, 4, 5, 6, 7 }, htmlSizes, "Each listed size maps to its own HTML font size.");

            Assert.AreEqual(12f, BlogPostWebViewEditorControl.ParseToolbarSize("12"));
            Assert.AreEqual(14f, BlogPostWebViewEditorControl.ParseToolbarSize(" 14pt "));
            Assert.IsNull(BlogPostWebViewEditorControl.ParseToolbarSize("abc"));
            Assert.IsNull(BlogPostWebViewEditorControl.ParseToolbarSize("0"));
            Assert.IsNull(BlogPostWebViewEditorControl.ParseToolbarSize(""));
            Assert.AreEqual(String.Empty, BlogPostWebViewEditorControl.ToolbarSizeText(0));
            Assert.AreEqual(10.5.ToString("0.#", CultureInfo.CurrentCulture), BlogPostWebViewEditorControl.ToolbarSizeText(10.5f));
        }

        [Test]
        public void ToolbarFormatsTheBodySelection()
        {
            if (!WebViewEditorBase.IsRuntimeAvailable())
                Assert.Ignore("WebView2 Runtime is required for this integration test.");

            string path = NewProfile();
            Exception error = null;
            using (var form = new Form { ShowInTaskbar = false, Opacity = 0, Width = 1000, Height = 700 })
            using (var editor = new BlogPostWebViewEditorControl(null, path) { Dock = DockStyle.Fill })
            {
                form.Controls.Add(editor);
                form.Shown += async delegate
                {
                    try { await CheckToolbar(editor); }
                    catch (Exception ex) { error = ex; }
                    finally { form.Close(); }
                };
                form.ShowDialog();
            }
            for (int i = 0; i < 20 && Directory.Exists(path); i++)
            {
                try { Directory.Delete(path, true); }
                catch (IOException) { Thread.Sleep(100); }
                catch (UnauthorizedAccessException) { Thread.Sleep(100); }
            }
            if (error != null) Assert.Fail(error.ToString());
        }

        private static async Task CheckToolbar(BlogPostWebViewEditorControl editor)
        {
            var web = editor.Controls.OfType<WebView2>().Single();
            var title = editor.Controls.OfType<TextBox>().Single();
            var toolbar = editor.FormattingToolbar;
            var bold = (ToolStripButton)toolbar.Items["toolbarBold"];
            var center = (ToolStripButton)toolbar.Items["toolbarAlignCenter"];
            var style = (ToolStripComboBox)toolbar.Items["toolbarStyle"];
            var template = new BlogEditingTemplate("<html><body>{post-title}{post-body}</body></html>");
            editor.LoadHtmlFragment("toolbar", "<p id='toolbar-first'>Alpha</p><p>Beta</p>", "", template);
            for (int i = 0; i < 150; i++)
            {
                await Task.Delay(100);
                if (web.CoreWebView2 != null && await web.ExecuteScriptAsync("!!document.querySelector('#toolbar-first')") == "true")
                    break;
            }
            editor.FocusBody();
            await web.ExecuteScriptAsync("(() => { const p = document.querySelector('#toolbar-first'); p.closest('main').focus(); " +
                "const r = document.createRange(); r.selectNodeContents(p); getSelection().removeAllRanges(); getSelection().addRange(r); })()");
            await WaitFor(() => bold.Enabled && style.SelectedIndex == 0, "The toolbar enables on a body selection and shows its paragraph style.");
            Assert.IsFalse(toolbar.Items["toolbarInsertPicture"].Enabled, "Insert picture needs the post's attachment context.");

            bold.PerformClick();
            await WaitFor(() => editor.SelectionBold && bold.Checked, "Bold applies and the button reflects the selection.");
            Assert.AreEqual("\"Alpha\"", await web.ExecuteScriptAsync("getSelection().toString()"), "The selection survives the toolbar click.");

            center.PerformClick();
            await WaitFor(() => center.Checked && editor.GetSelectionAlignment() == EditorTextAlignment.Center, "Alignment applies to the paragraph.");

            style.SelectedIndex = 2;
            await WaitFor(() => editor.SelectionStyleName == "h2", "The paragraph style list applies a heading.");
            StringAssert.Contains("<h2", editor.GetEditedHtmlFast().ToLowerInvariant());
            Assert.AreEqual("\"Alpha\"", await web.ExecuteScriptAsync("getSelection().toString()"), "The selection survives the style change.");

            await WaitFor(() => toolbar.Items["toolbarUndo"].Enabled, "Undo follows the editor's undo state.");

            title.Focus();
            await WaitFor(() => !bold.Enabled && !center.Enabled, "Formatting is disabled while the title has focus.");
        }

        private static async Task WaitFor(Func<bool> check, string message)
        {
            for (int i = 0; i < 120 && !check(); i++) await Task.Delay(25);
            Assert.IsTrue(check(), message);
        }
    }
}
