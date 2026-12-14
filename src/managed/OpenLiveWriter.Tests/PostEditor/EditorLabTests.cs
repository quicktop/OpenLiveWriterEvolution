// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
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
    public class EditorLabTests
    {
        [TestCase(true)]
        [TestCase(false)]
        public void PreviewDoesNotReturnArticleUntilExplicitlyApplied(bool apply)
        {
            if (!WebViewEditorBase.IsRuntimeAvailable()) Assert.Ignore("WebView2 Runtime is required.");

            const string prefix = "<P CLASS='copy'>";
            const string suffix = "</P>\r\n<!--more-->\r\n<TABLE><TR><TD>&#65;</TD></TR></TABLE>" +
                "<!-- wp:paragraph --><p>Gutenberg</p><!-- /wp:paragraph --><script>window.ran = true</script>";
            const string original = prefix + "Original" + suffix;
            Exception error = null;
            int confirmations = 0;
            using (var dialog = new EditorLabDialog(original) { Opacity = 0 })
            {
                // Decline the first discard request, then accept, so no message box can wait for a person.
                dialog.ConfirmDiscard = () => ++confirmations > 1;
                dialog.Shown += async delegate
                {
                    try
                    {
                        var web = Descendants(dialog).OfType<WebView2>().Single();
                        await WaitFor(web, "!document.getElementById('review').disabled");
                        Assert.IsNull(dialog.ResultHtml);
                        Assert.AreEqual("true", await web.ExecuteScriptAsync("typeof window.ran === 'undefined' && " +
                            "!document.querySelector('.ProseMirror table, .ProseMirror script')"));
                        Assert.AreEqual("true", await web.ExecuteScriptAsync("(() => {" +
                            "const root = document.querySelector('.ProseMirror'); root.focus();" +
                            "const range = document.createRange(); range.selectNodeContents(root.querySelector('p'));" +
                            "getSelection().removeAllRanges(); getSelection().addRange(range);" +
                            "return document.execCommand('insertText', false, 'Edited <&>'); })()"));
                        await web.ExecuteScriptAsync("document.getElementById('review').click()");
                        await WaitFor(web, "!document.getElementById('compare').hidden");
                        Assert.IsNull(dialog.ResultHtml);
                        Assert.AreEqual("true", await web.ExecuteScriptAsync("document.getElementById('edited-html').textContent" +
                            ".startsWith(\"<P CLASS='copy'>Edited &lt;&amp;&gt;\")"));
                        if (apply)
                        {
                            await web.ExecuteScriptAsync("document.getElementById('apply').click()");
                            for (int i = 0; i < 60 && dialog.DialogResult == DialogResult.None; i++) await Task.Delay(50);
                        }
                        else
                        {
                            // Esc leaves the review first, then asks to close the changed copy.
                            await web.ExecuteScriptAsync("for (let i = 0; i < 2; i++) document.dispatchEvent(" +
                                "new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))");
                            await WaitUntil(() => confirmations == 1);
                            await Task.Delay(100);
                            Assert.IsTrue(dialog.Visible);
                            Assert.AreEqual(DialogResult.None, dialog.DialogResult);
                            dialog.CancelButton.PerformClick();
                        }
                    }
                    catch (Exception exception) { error = exception; dialog.ConfirmDiscard = () => true; }
                    finally { if (dialog.DialogResult == DialogResult.None) dialog.Close(); }
                };
                var result = dialog.ShowDialog();
                if (error != null) Assert.Fail(error.ToString());
                Assert.AreEqual(apply ? DialogResult.OK : DialogResult.Cancel, result);
                Assert.AreEqual(apply ? prefix + "Edited &lt;&amp;&gt;" + suffix : null, dialog.ResultHtml);
                Assert.AreEqual(apply ? 0 : 2, confirmations);
            }
        }

        [Test]
        public void UnchangedOrRestoredCopyClosesWithoutConfirmation()
        {
            if (!WebViewEditorBase.IsRuntimeAvailable()) Assert.Ignore("WebView2 Runtime is required.");

            Exception error = null;
            int confirmations = 0;
            using (var dialog = new EditorLabDialog("<p>Original</p>") { Opacity = 0 })
            {
                dialog.ConfirmDiscard = () => ++confirmations > 0;
                dialog.Shown += async delegate
                {
                    try
                    {
                        var web = Descendants(dialog).OfType<WebView2>().Single();
                        await WaitFor(web, "!document.getElementById('review').disabled");
                        await web.ExecuteScriptAsync("(() => { const root = document.querySelector('.ProseMirror'); root.focus();" +
                            "const range = document.createRange(); range.selectNodeContents(root.querySelector('p'));" +
                            "getSelection().removeAllRanges(); getSelection().addRange(range);" +
                            "document.execCommand('insertText', false, 'Changed'); })()");
                        await WaitFor(web, "!document.getElementById('undo').disabled");
                        await web.ExecuteScriptAsync("while (!document.getElementById('undo').disabled) document.getElementById('undo').click()");
                        await WaitFor(web, "document.querySelector('.ProseMirror').textContent === 'Original'");
                        await Task.Delay(200);
                    }
                    catch (Exception exception) { error = exception; }
                    finally { dialog.Close(); }
                };
                var result = dialog.ShowDialog();
                if (error != null) Assert.Fail(error.ToString());
                Assert.AreEqual(DialogResult.Cancel, result);
                Assert.AreEqual(0, confirmations);
                Assert.IsNull(dialog.ResultHtml);
            }
        }

        private static IEnumerable<Control> Descendants(Control root)
        {
            foreach (Control child in root.Controls)
            {
                yield return child;
                foreach (var descendant in Descendants(child)) yield return descendant;
            }
        }

        private static async Task WaitUntil(Func<bool> condition)
        {
            for (int i = 0; i < 100 && !condition(); i++) await Task.Delay(50);
            Assert.IsTrue(condition(), "Editor Lab did not reach the expected state.");
        }

        private static async Task WaitFor(WebView2 web, string condition)
        {
            for (int i = 0; i < 200; i++)
            {
                if (web.CoreWebView2 != null && await web.ExecuteScriptAsync(condition) == "true") return;
                await Task.Delay(100);
            }
            Assert.Fail("Editor Lab did not become ready for " + condition);
        }
    }
}
