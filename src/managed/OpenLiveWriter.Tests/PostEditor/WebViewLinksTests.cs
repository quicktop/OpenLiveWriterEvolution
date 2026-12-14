// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.WinForms;
using NUnit.Framework;
using OpenLiveWriter.BlogClient.Detection;
using OpenLiveWriter.PostEditor.PostHtmlEditing;

namespace OpenLiveWriter.Tests.PostEditor
{
    public partial class WebViewEditorTests
    {
        private static async Task CheckLinks(BlogPostWebViewEditorControl editor, WebView2 web)
        {
            var template = new BlogEditingTemplate("<html><body>{post-title}{post-body}</body></html>");
            editor.LoadHtmlFragment("Links", "<p>Choose <strong>the</strong> link here.</p><p id='first'>&#25628;&#23563;</p>" +
                "<p id='second'>&#25628;&#23563;</p>", "", template);
            editor.FocusBody();
            await WaitForLinkCheck(async () => await web.ExecuteScriptAsync("!!document.getElementById('second')") == "true");
            await web.ExecuteScriptAsync(@"(() => {
                const root = document.querySelector('main');
                root.focus();
                const p = root.querySelector('p');
                const range = document.createRange();
                range.setStart(p.firstChild, 7);
                range.setEnd(p.lastChild, 5);
                getSelection().removeAllRanges();
                getSelection().addRange(range);
            })()");
            await WaitForLinkCheck(() => Task.FromResult(editor.DiscoverCurrentLink().AnchorText == "the link"));
            Assert.IsTrue(editor.CanInsertLink);

            string before = editor.GetEditedHtmlFast();
            editor.InsertLink("java\nscript:alert(1)", "blocked", "", "", false);
            editor.InsertLink("data:text/html,blocked", "blocked", "", "", false);
            await web.ExecuteScriptAsync("0");
            Assert.AreEqual(before, editor.GetEditedHtmlFast());

            const string href = "https://example.org/?a=1&b=2";
            editor.InsertLink(href, "the link", "A \"title\"", "nofollow", true);
            await WaitForLinkCheck(() => Task.FromResult(editor.GetEditedHtmlFast().Contains("<a ")));
            const string anchor = "document.querySelector('main a')";
            Assert.AreEqual("true", await web.ExecuteScriptAsync(anchor + ".textContent === 'the link' && !!" + anchor + ".querySelector('strong')"));
            await web.ExecuteScriptAsync("getSelection().collapse(" + anchor + ".firstChild, 0)");
            await WaitForLinkCheck(() => Task.FromResult(editor.DiscoverCurrentLink().Url == href));
            var link = editor.DiscoverCurrentLink();
            Assert.AreEqual("the link", link.AnchorText);
            Assert.AreEqual("A \"title\"", link.LinkTitle);
            Assert.AreEqual("nofollow", link.Rel);
            Assert.IsTrue(link.NewWindow);
            Assert.IsTrue(editor.CanRemoveLink);

            editor.InsertLink("../article#details", "the link", null, null, false);
            await WaitForLinkCheck(() => Task.FromResult(editor.GetEditedHtmlFast().Contains("../article#details")));
            await web.ExecuteScriptAsync("getSelection().collapse(" + anchor + ".firstChild, 0)");
            await WaitForLinkCheck(() => Task.FromResult(editor.DiscoverCurrentLink().Url == "../article#details"));
            Assert.IsNull(editor.DiscoverCurrentLink().LinkTitle);
            Assert.IsNull(editor.DiscoverCurrentLink().Rel);
            Assert.IsFalse(editor.DiscoverCurrentLink().NewWindow);

            editor.RemoveLink();
            await WaitForLinkCheck(() => Task.FromResult(!editor.GetEditedHtmlFast().Contains("<a ")));
            Assert.AreEqual("true", await web.ExecuteScriptAsync("document.querySelector('main p strong').textContent === 'the'"));
            editor.Undo();
            await WaitForLinkCheck(() => Task.FromResult(editor.GetEditedHtmlFast().Contains("../article#details")));

            Assert.IsTrue(editor.CanFind);
            await web.ExecuteScriptAsync("getSelection().collapse(document.querySelector('main p').firstChild, 0)");
            const string query = "\u641C\u5C0B";
            const string selectedParagraphId = "getSelection().anchorNode.parentElement.id";
            Assert.IsTrue(await editor.FindBodyTextAsync(query, false));
            Assert.AreEqual("\"first\"", await web.ExecuteScriptAsync(selectedParagraphId));
            Assert.IsTrue(await editor.FindBodyTextAsync(query, false));
            Assert.AreEqual("\"second\"", await web.ExecuteScriptAsync(selectedParagraphId));
            Assert.IsTrue(await editor.FindBodyTextAsync(query, true));
            Assert.AreEqual("\"first\"", await web.ExecuteScriptAsync(selectedParagraphId));
            Assert.IsFalse(await editor.FindBodyTextAsync("absent from the post", false));
            Assert.AreEqual("\"first\"", await web.ExecuteScriptAsync(selectedParagraphId));
        }

        private static async Task WaitForLinkCheck(Func<Task<bool>> condition)
        {
            for (int attempt = 0; attempt < 100; attempt++)
            {
                if (await condition()) return;
                await Task.Delay(30);
            }
            Assert.Fail("The WebView2 link or selection state did not update.");
        }
    }
}
