// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Drawing;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.WinForms;
using NUnit.Framework;
using OpenLiveWriter.BlogClient.Detection;
using OpenLiveWriter.HtmlEditor;
using OpenLiveWriter.HtmlEditor.Controls;
using OpenLiveWriter.PostEditor.PostHtmlEditing;

namespace OpenLiveWriter.Tests.PostEditor
{
    public partial class WebViewEditorTests
    {
        private static async Task CheckFormatting(BlogPostWebViewEditorControl editor, WebView2 web)
        {
            const string selectFirst = "(() => { const p = document.querySelector('#format-first'); " +
                "p.closest('main').focus(); const r = document.createRange(); r.selectNodeContents(p); " +
                "getSelection().removeAllRanges(); getSelection().addRange(r); })()";
            const string original = "<p id='format-first'><a href='/relative' title='A title' rel='nofollow' target='_blank'>Alpha</a></p>" +
                "<p id='format-neighbor' style='text-align:right'><em>Beta</em></p>";
            var template = new BlogEditingTemplate("<html><body>{post-title}{post-body}</body></html>");
            editor.LoadHtmlFragment("formatting", original, "", template);
            editor.FocusBody();
            for (int i = 0; i < 80 && await web.ExecuteScriptAsync("!!document.querySelector('#format-first')") != "true"; i++)
                await Task.Delay(25);
            await web.ExecuteScriptAsync(selectFirst);
            IHtmlEditorCommandSource commands = editor.CommandSource;
            await WaitForFormatting(() => commands.CanApplyFormatting(null), "Formatting is available on the body selection.");
            Assert.AreEqual(original, editor.GetEditedHtmlFast(), "Selection updates leave the source unchanged.");

            commands.ApplyBold();
            await WaitForFormatting(() => commands.SelectionBold, "Bold state follows the selected text.");
            commands.ApplyFontFamily("Consolas");
            await WaitForFormatting(() => commands.SelectionFontFamily == "Consolas", "Font family is reported after applying it.");
            commands.ApplyFontSize(18);
            await WaitForFormatting(() => commands.SelectionFontSize == 18, "Font size is reported in points.");
            commands.ApplyFontForeColor(Color.FromArgb(0x11, 0x22, 0x33).ToArgb());
            await WaitForFormatting(() => commands.SelectionForeColor == Color.FromArgb(0x11, 0x22, 0x33).ToArgb(), "Text color uses ARGB.");
            commands.ApplyFontBackColor(Color.Yellow.ToArgb());
            await WaitForFormatting(() => commands.SelectionBackColor == Color.Yellow.ToArgb(), "Highlight uses ARGB.");
            commands.ApplyFontBackColor(null);
            await WaitForFormatting(() => commands.SelectionBackColor == 0, "The highlight can be cleared separately.");
            Assert.IsTrue(commands.SelectionBold);
            Assert.AreEqual("\"/relative\"", await web.ExecuteScriptAsync("document.querySelector('#format-first a').getAttribute('href')"));

            commands.InsertRTLTextBlock();
            await WaitForFormatting(() => commands.SelectionIsRTL, "RTL state follows the formatted paragraph.");
            Assert.AreEqual("\"rtl\"", await web.ExecuteScriptAsync("document.querySelector('#format-first').dir"));
            commands.ApplyAlignment(EditorTextAlignment.Center);
            await WaitForFormatting(() => commands.GetSelectionAlignment() == EditorTextAlignment.Center, "Alignment follows the selected paragraph.");
            commands.ApplyHtmlFormattingStyle(new HtmlStylePicker.HtmlElementFormattingStyle("Heading 2", "h2", mshtml._ELEMENT_TAG_ID.TAGID_H2));
            await WaitForFormatting(() => commands.SelectionStyleName == "h2", "HTML heading style follows the selection.");
            Assert.AreEqual("true", await web.ExecuteScriptAsync("!!document.querySelector('h2#format-first[dir=rtl]')"));
            commands.ClearFormatting();
            await WaitForFormatting(() => commands.SelectionStyleName == "p" && !commands.SelectionBold, "Clear Formatting resets the heading and inline formatting.");
            StringAssert.Contains("href=\"/relative\"", editor.GetEditedHtmlFast());
            await WaitForFormatting(() => commands.SelectionIsRTL, "Applying the heading retains the paragraph direction.");
            Assert.AreEqual("true", await web.ExecuteScriptAsync("document.querySelector('#format-neighbor').outerHTML === " +
                "'<p id=\"format-neighbor\" style=\"text-align:right\"><em>Beta</em></p>'"));

            commands.ApplyBlockquote();
            await WaitForFormatting(() => commands.SelectionBlockquoted, "Quote wraps the selected paragraph.");
            commands.ApplyBlockquote();
            await WaitForFormatting(() => !commands.SelectionBlockquoted, "Toggling Quote returns the paragraph to the body.");

            const string ordered = "<ol start='4'><li>One</li><li id='format-list'><b>Two</b></li><li>Three</li></ol>";
            editor.LoadHtmlFragment("list formatting", ordered, "", template);
            for (int i = 0; i < 80 && await web.ExecuteScriptAsync("!!document.querySelector('#format-list')") != "true"; i++)
                await Task.Delay(25);
            await web.ExecuteScriptAsync(selectFirst.Replace("format-first", "format-list"));
            await WaitForFormatting(() => commands.SelectionNumbered && commands.SelectionBold, "The state identifies a formatted list item.");
            commands.ClearFormatting();
            await WaitForFormatting(() => commands.SelectionStyleName == "p" && !commands.SelectionNumbered, "Clear Formatting extracts just the selected item.");
            Assert.AreEqual("true", await web.ExecuteScriptAsync("!!document.querySelector('ol[start=\"4\"] + p#format-list + ol[start=\"6\"]')"));
        }

        private static async Task WaitForFormatting(Func<bool> check, string message)
        {
            for (int i = 0; i < 80 && !check(); i++) await Task.Delay(25);
            Assert.IsTrue(check(), message);
        }
    }
}
