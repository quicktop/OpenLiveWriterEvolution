// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;
using NUnit.Framework;
using OpenLiveWriter.PostEditor;
using OpenLiveWriter.PostEditor.PostHtmlEditing;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture, Apartment(ApartmentState.STA)]
    public class SourceStudioTests
    {
        [Test]
        public void PreviewNeutralizesResourceHintsWithoutChangingInlineFormatting()
        {
            const string source = "<LINK\r\nrel='preconnect' href='https://remote.invalid'><p style='color: red'>中</p>";
            string preview = SourceStudioPreview.PreviewMarkup(source);
            StringAssert.StartsWith("<writer-preview-link\r\n", preview);
            StringAssert.Contains("<p style='color: red'>中</p>", preview);
            StringAssert.Contains("sandbox; default-src 'none'", SourceStudioPreview.Policy);
        }

        [Test]
        public void SourceOnlyDialogReturnsTheExactOriginalAfterWrapAndSearch()
        {
            RequireWebView();
            const string source = "<P>你好</P>\r\n<!--more-->\r<div>雪</div>\n" +
                "<script>document.body.dataset.injected = 'yes'</script>\r\n";
            using (var dialog = new SourceStudioDialog(source, false) { Opacity = 0 })
            {
                var split = dialog.Controls.OfType<SplitContainer>().Single();
                var editor = split.Panel1.Controls.OfType<WebView2>().Single();
                Exception error = null;
                dialog.Shown += async delegate
                {
                    try
                    {
                        await WaitUntil(() => Task.FromResult(((Control)dialog.AcceptButton).Enabled));
                        Assert.IsEmpty(split.Panel2.Controls);
                        await editor.ExecuteScriptAsync("document.querySelector('#toolbar button:last-child').click();" +
                            "document.querySelector('#toolbar button').click()");
                        Assert.AreEqual("true", await editor.ExecuteScriptAsync(
                            "!!document.querySelector('.cm-search') && " +
                            "document.querySelector('#toolbar button:last-child').getAttribute('aria-pressed') === 'true'"));
                        Assert.AreEqual("false", await editor.ExecuteScriptAsync("!!document.body.dataset.injected"));
                        dialog.AcceptButton.PerformClick();
                        await WaitUntil(() => Task.FromResult(dialog.DialogResult == DialogResult.OK));
                    }
                    catch (Exception ex) { error = ex; dialog.ConfirmDiscard = () => true; dialog.Close(); }
                };
                Assert.AreEqual(DialogResult.OK, dialog.ShowDialog(), error?.ToString());
                Assert.AreEqual(source, dialog.ResultHtml);
            }
        }

        [Test]
        public void ChangedHtmlAsksBeforeEscOrCancelDiscardsIt()
        {
            RequireWebView();
            const string source = "<p>原文</p>\r\n";
            int confirmations = 0;
            using (var dialog = new SourceStudioDialog(source, false) { Opacity = 0 })
            {
                // Decline the first discard request, then accept, so no message box can wait for a person.
                dialog.ConfirmDiscard = () => ++confirmations > 1;
                var editor = dialog.Controls.OfType<SplitContainer>().Single().Panel1.Controls.OfType<WebView2>().Single();
                Exception error = null;
                dialog.Shown += async delegate
                {
                    try
                    {
                        await WaitUntil(() => Task.FromResult(((Control)dialog.AcceptButton).Enabled));
                        await editor.ExecuteScriptAsync("document.querySelector('.cm-content').focus();" +
                            "document.execCommand('insertText', false, 'X')");
                        await WaitUntil(async () => await editor.ExecuteScriptAsync(
                            "document.querySelector('.cm-content').textContent.includes('X')") == "true");
                        await editor.ExecuteScriptAsync("document.dispatchEvent(" +
                            "new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
                        await WaitUntil(() => Task.FromResult(confirmations == 1));
                        await Task.Delay(100);
                        Assert.IsTrue(dialog.Visible);
                        Assert.AreEqual(DialogResult.None, dialog.DialogResult);
                        dialog.CancelButton.PerformClick();
                    }
                    catch (Exception ex) { error = ex; dialog.ConfirmDiscard = () => true; dialog.Close(); }
                };
                Assert.AreEqual(DialogResult.Cancel, dialog.ShowDialog(), error?.ToString());
                if (error != null) Assert.Fail(error.ToString());
                Assert.AreEqual(2, confirmations);
                Assert.IsNull(dialog.ResultHtml);
            }
        }

        [Test]
        public void SideBySidePreviewIsOptionalAndUsesAnIsolatedWebView()
        {
            RequireWebView();
            const string source = "<p id='preview'>Preview</p>" +
                "<script>document.querySelector('#preview').textContent = 'Changed'</script>";
            int confirmations = 0;
            using (var dialog = new SourceStudioDialog(source, true) { Opacity = 0 })
            {
                dialog.ConfirmDiscard = () => ++confirmations > 0;
                var split = dialog.Controls.OfType<SplitContainer>().Single();
                var checkBox = dialog.Controls.OfType<FlowLayoutPanel>().Single().Controls.OfType<CheckBox>().Single();
                var web = split.Panel2.Controls.OfType<SourceStudioPreview>().Single().Controls.OfType<WebView2>().Single();
                Exception error = null;
                dialog.Shown += async delegate
                {
                    try
                    {
                        await WaitUntil(() => Task.FromResult(checkBox.Enabled));
                        Assert.IsTrue(split.Panel2Collapsed);
                        checkBox.Checked = true;
                        await WaitForText(web, "Preview");
                        Assert.IsFalse(split.Panel2Collapsed);
                        Assert.IsFalse(web.CoreWebView2.Settings.IsScriptEnabled);
                        Assert.IsFalse(web.CoreWebView2.Settings.IsWebMessageEnabled);
                        Assert.IsFalse(web.CoreWebView2.Settings.AreHostObjectsAllowed);
                        Assert.IsFalse(web.AllowExternalDrop);
                        checkBox.Checked = false;
                        Assert.IsTrue(split.Panel2Collapsed);
                    }
                    catch (Exception ex) { error = ex; }
                    finally { dialog.Close(); }
                };
                dialog.ShowDialog();
                if (error != null) Assert.Fail(error.ToString());
                Assert.IsNull(dialog.ResultHtml);
                Assert.AreEqual(0, confirmations, "Closing unchanged HTML must not ask for confirmation.");
            }
        }

        [Test]
        public void ModelessPreviewReadsChangedHtmlFromTheOwner()
        {
            RequireWebView();
            string source = "<p id='preview'>First</p>";
            using (var owner = new Form { Opacity = 0, ShowInTaskbar = false })
            using (var preview = new LivePreviewForm(() => source) { Opacity = 0 })
            {
                var web = preview.Controls.OfType<SourceStudioPreview>().Single().Controls.OfType<WebView2>().Single();
                Exception error = null;
                owner.Shown += async delegate
                {
                    try
                    {
                        preview.Show(owner);
                        Assert.IsFalse(preview.Modal);
                        await WaitForText(web, "First");
                        source = "<p id='preview'>Second</p>";
                        await WaitForText(web, "Second");
                    }
                    catch (Exception ex) { error = ex; }
                    finally { owner.Close(); }
                };
                owner.ShowDialog();
                if (error != null) Assert.Fail(error.ToString());
            }
        }

        private static void RequireWebView()
        {
            if (!WebViewEditorBase.IsRuntimeAvailable())
                Assert.Ignore("WebView2 Runtime is required for this integration test.");
        }

        private static Task WaitForText(WebView2 web, string expected)
        {
            return WaitUntil(async () => web.CoreWebView2 != null && web.Visible &&
                await web.ExecuteScriptAsync("document.querySelector('#preview')?.textContent") == "\"" + expected + "\"");
        }

        private static async Task WaitUntil(Func<Task<bool>> condition)
        {
            for (int attempt = 0; attempt < 450; attempt++)
            {
                if (await condition()) return;
                await Task.Delay(100);
            }
            Assert.Fail("Source Studio did not reach the expected state.");
        }
    }
}
