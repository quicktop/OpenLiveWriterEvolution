// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System.Threading.Tasks;
using Microsoft.Web.WebView2.WinForms;
using NUnit.Framework;
using OpenLiveWriter.BlogClient.Detection;
using OpenLiveWriter.PostEditor.PostHtmlEditing;

namespace OpenLiveWriter.Tests.PostEditor
{
    public partial class WebViewEditorTests
    {
        private static async Task CheckFidelity(BlogPostWebViewEditorControl editor, WebView2 web)
        {
            const string before =
                "<!-- author note: <P>example</P> -->\r\n" +
                "<STYLE>.entry > P { color: #334455; } /* <DIV> */</STYLE>\r\n" +
                "<DIV CLASS='entry'>\r\n  <P class='first'>Same &amp; text</P>\r\n  <P id='fidelity-edit'>";
            const string after =
                "</P>\r\n  <TABLE border = '0'><TR><TD><B>Table</B></TD></TR></TABLE>\r\n" +
                "  <FIGURE><IMG ALT='x &amp; y' SRC='data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7' />" +
                "</FIGURE>\r\n  <!--more-->\r\n</DIV>";
            const string original = before + "Before" + after;
            const string edited = before + "Updated &lt;&amp;&gt;" + after;
            var template = new BlogEditingTemplate("<html><body>{post-title}{post-body}</body></html>");

            editor.LoadHtmlFragment("fidelity", original, "", template);
            await WaitForFidelityDocument(web, "fidelity-edit");
            const string replaceText =
                "const field = document.getElementById('fidelity-edit'); field.closest('main').focus();" +
                "const range = document.createRange(); range.selectNodeContents(field);" +
                "getSelection().removeAllRanges(); getSelection().addRange(range);" +
                "document.execCommand('insertText', false, 'Updated <&>');";
            await web.ExecuteScriptAsync("(() => {" + replaceText + "})()");
            Assert.AreEqual(edited, editor.GetEditedHtmlFast());

            await web.ExecuteScriptAsync("document.execCommand('undo')");
            Assert.AreEqual(original, editor.GetEditedHtmlFast());
            await web.ExecuteScriptAsync("document.execCommand('redo')");
            Assert.AreEqual(edited, editor.GetEditedHtmlFast());

            const string replacement =
                "<DIV ID='fidelity-next'><P NAME='repeat'>Same</P><p name=\"repeat\">Same</p><!--more--></DIV>";
            editor.LoadHtmlFragment("next fidelity document", replacement, "", template);
            await WaitForFidelityDocument(web, "fidelity-next");
            await web.ExecuteScriptAsync("document.querySelector('main').focus(); document.execCommand('undo');");
            Assert.AreEqual(replacement, editor.GetEditedHtmlFast());
            await web.ExecuteScriptAsync("document.querySelector('main').blur()");
            await web.ExecuteScriptAsync("chrome.webview.hostObjects.sync.writer.UpdateBody(0, 'stale')");
            web.CoreWebView2.PostWebMessageAsJson("{\"generation\":0,\"html\":\"<p id='fidelity-obsolete'>stale</p>\",\"images\":{}}");
            // A later message crosses the same bridge only once the obsolete load has been processed.
            web.CoreWebView2.PostWebMessageAsString("focus");
            for (int i = 0; i < 60; i++)
            {
                if (await web.ExecuteScriptAsync("document.activeElement === document.querySelector('main')") == "true") break;
                await Task.Delay(50);
            }
            Assert.AreEqual("true", await web.ExecuteScriptAsync("document.activeElement === document.querySelector('main')"));
            Assert.AreEqual("true", await web.ExecuteScriptAsync("!!document.getElementById('fidelity-next')"));
            Assert.AreEqual(replacement, editor.GetEditedHtmlFast());
            await web.ExecuteScriptAsync("(() => { const root=document.querySelector('main');" +
                "root.querySelector('p').remove(); root.dispatchEvent(new InputEvent('input')); })()");
            Assert.AreEqual("<DIV ID='fidelity-next'><p name=\"repeat\">Same</p><!--more--></DIV>",
                editor.GetEditedHtmlFast());

            const string start = "<P CLASS=a>x</P>\r\n<!--more-->\r\n";
            editor.LoadHtmlFragment("more", start + "<P id='after-more'>y</P>", "", template);
            await WaitForFidelityDocument(web, "after-more");
            editor.FocusBody();
            await web.ExecuteScriptAsync("document.querySelector('#after-more').textContent='new';" +
                "document.querySelector('main').dispatchEvent(new InputEvent('input'))");
            StringAssert.StartsWith(start, editor.GetEditedHtmlFast());
            StringAssert.Contains("new", editor.GetEditedHtmlFast());
            editor.SelectAll();
            for (int i = 0; i < 60 && !editor.SelectedHtml.Contains("<!--more-->"); i++) await Task.Delay(25);
            StringAssert.Contains("<!--more-->", editor.SelectedHtml);
            StringAssert.DoesNotContain("data-writer-", editor.SelectedHtml);

            // A new block after an implicitly closed paragraph must remain a sibling.
            editor.LoadHtmlFragment("fallback", "<P id='fidelity-optional'>Start", "", template);
            await WaitForFidelityDocument(web, "fidelity-optional");
            await web.ExecuteScriptAsync("(() => { const root=document.querySelector('main');" +
                "root.appendChild(document.createElement('span')).textContent='Added';" +
                "root.dispatchEvent(new InputEvent('input')); })()");
            Assert.AreEqual("<p id=\"fidelity-optional\">Start</p><span>Added</span>", editor.GetEditedHtmlFast());
        }

        private static async Task WaitForFidelityDocument(WebView2 web, string id)
        {
            string script = "!!document.querySelector('main[contenteditable=true] #" + id + "')";
            for (int i = 0; i < 60; i++)
            {
                if (await web.ExecuteScriptAsync(script) == "true") return;
                await Task.Delay(50);
            }
            Assert.Fail("The WebView2 editor did not load the fidelity document " + id);
        }
    }
}
