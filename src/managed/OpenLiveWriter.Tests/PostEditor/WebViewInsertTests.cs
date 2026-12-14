// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.WinForms;
using NUnit.Framework;
using OpenLiveWriter.BlogClient.Detection;
using OpenLiveWriter.HtmlEditor;
using OpenLiveWriter.PostEditor;
using OpenLiveWriter.PostEditor.PostHtmlEditing;
using OpenLiveWriter.PostEditor.Tables;

namespace OpenLiveWriter.Tests.PostEditor
{
    public partial class WebViewEditorTests
    {
        private static async Task CheckInsert(BlogPostWebViewEditorControl editor, WebView2 web)
        {
            var template = new BlogEditingTemplate("<html><body>{post-title}{post-body}</body></html>");
            editor.LoadHtmlFragment("Insert", "<p>ABCDE</p>", "", template);
            editor.FocusBody();
            await WaitForInsertScript(web, "document.querySelector('main p')?.textContent === 'ABCDE'");
            await web.ExecuteScriptAsync("(() => { const t = document.querySelector('main p').firstChild;" +
                "getSelection().setBaseAndExtent(t,1,t,4); })()");
            editor.InsertHtml("<em>middle</em>", true);
            await WaitForInsertScript(web, "document.querySelector('main p')?.textContent === 'AmiddleE'");
            StringAssert.Contains("<em>middle</em>", editor.GetEditedHtmlFast());
            StringAssert.DoesNotContain("writer-insert-", editor.GetEditedHtmlFast());

            await web.ExecuteScriptAsync("document.execCommand('undo')");
            await WaitForInsertScript(web, "document.querySelector('main p')?.textContent === 'ABCDE'");
            await web.ExecuteScriptAsync("document.execCommand('redo')");
            await WaitForInsertScript(web, "document.querySelector('main p')?.textContent === 'AmiddleE'");
            StringAssert.DoesNotContain("writer-insert-", editor.GetEditedHtmlFast());

            editor.InsertHtml("start ", HtmlInsertionOptions.InsertAtBeginning);
            await WaitForInsertScript(web, "document.querySelector('main').textContent.startsWith('start')");
            await web.ExecuteScriptAsync("document.execCommand('insertText', false, 'before ')");
            await WaitForInsertScript(web, "document.querySelector('main').textContent.startsWith('before start')");
            editor.InsertHtml(" end", HtmlInsertionOptions.InsertAtEnd | HtmlInsertionOptions.MoveCursorAfter);
            await WaitForInsertScript(web, "document.querySelector('main').textContent.endsWith('end')");
            Assert.Throws<ArgumentException>(() => editor.InsertHtml("invalid",
                HtmlInsertionOptions.InsertAtBeginning | HtmlInsertionOptions.InsertAtEnd));

            editor.ChangeSelection(SelectionPosition.BodyEnd);
            editor.InsertHorizontalLine(false);
            editor.InsertClearBreak();
            await WaitForInsertScript(web, "!!document.querySelector('main hr') && !!document.querySelector('main br[clear=all]')");
            StringAssert.Contains("<hr", editor.GetEditedHtmlFast());
            StringAssert.Contains("clear=\"all\"", editor.GetEditedHtmlFast());

            editor.LoadHtmlFragment("Insert", "<section><p>ABCD</p></section>", "", template);
            await WaitForInsertScript(web, "document.querySelector('main section p')?.textContent === 'ABCD'");
            await web.ExecuteScriptAsync("(() => { const t = document.querySelector('main section p').firstChild;" +
                "getSelection().setBaseAndExtent(t,2,t,4); })()");
            editor.InsertExtendedEntryBreak();
            editor.InsertExtendedEntryBreak();
            await WaitForInsertScript(web, "document.querySelectorAll('main hr').length === 1");
            StringAssert.IsMatch("</section>\\s*<!--more-->\\s*<section>", editor.GetEditedHtmlFast());
            StringAssert.Contains("CD", editor.GetEditedHtmlFast());
            Assert.AreEqual(2, editor.GetEditedHtmlFast().Split(new[] { "<!--more-->" }, StringSplitOptions.None).Length);

            editor.ChangeSelection(SelectionPosition.BodyEnd);
            TableEditor.InsertTable(editor, new TableCreationParameters(2, 3, new TableProperties()));
            await WaitForInsertScript(web, "document.querySelectorAll('main table td').length === 6 && " +
                "document.querySelector('main table td').contains(getSelection().anchorNode)");
            await web.ExecuteScriptAsync("document.execCommand('insertText', false, 'first cell')");
            await WaitForInsertScript(web, "document.querySelector('main table td').textContent === 'first cell'");
            StringAssert.Contains("first cell", editor.GetEditedHtmlFast());

            editor.ChangeSelection(SelectionPosition.BodyEnd);
            editor.InsertHtml("<img alt=selected>", HtmlInsertionOptions.SelectFirstControl);
            await WaitForInsertScript(web, "(() => { const s = getSelection(); return s.rangeCount === 1 && " +
                "s.getRangeAt(0).cloneContents().querySelector('img[alt=selected]') !== null; })()");
            StringAssert.DoesNotContain("data-writer-insert-", editor.GetEditedHtmlFast());

            const string saved = "<p>lead</p><!--more--><p>rest</p>";
            editor.LoadHtmlFragment("Insert", saved, "", template);
            await WaitForInsertScript(web, "!!document.querySelector('main > hr') && " +
                "document.querySelector('main > p')?.textContent === 'lead'");
            Assert.AreEqual(saved, editor.GetEditedHtmlFast());
        }

        private static async Task WaitForInsertScript(WebView2 web, string condition)
        {
            for (int attempt = 0; attempt < 60; attempt++)
            {
                if (await web.ExecuteScriptAsync(condition) == "true") return;
                await Task.Delay(50);
            }
            Assert.Fail("WebView2 insertion condition did not become true: " + condition);
        }
    }
}
