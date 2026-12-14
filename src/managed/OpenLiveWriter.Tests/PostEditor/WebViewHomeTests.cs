using System.Threading.Tasks;
using Microsoft.Web.WebView2.WinForms;
using NUnit.Framework;
using OpenLiveWriter.BlogClient.Detection;
using OpenLiveWriter.PostEditor.PostHtmlEditing;

namespace OpenLiveWriter.Tests.PostEditor
{
    public partial class WebViewEditorTests
    {
        private static async Task CheckHome(BlogPostWebViewEditorControl editor, WebView2 web)
        {
            editor.LoadHtmlFragment("home", "<p>abc</p>", "", new BlogEditingTemplate("<html><body>{post-title}{post-body}</body></html>"));
            editor.FocusBody();
            for (int i = 0; i < 60 && await web.ExecuteScriptAsync("document.querySelector('main').innerText") != "\"abc\""; i++)
                await Task.Delay(25);
            editor.SelectAll();
            for (int i = 0; i < 60 && !editor.CanCopy; i++) await Task.Delay(25);
            Assert.AreEqual("abc", editor.SelectedText.Trim());
            Assert.IsTrue(editor.CanCut);
            var clipboard = editor.CopySelection();
            Assert.AreEqual("abc", clipboard.GetText().Trim());
            StringAssert.Contains("abc", clipboard.GetText(System.Windows.Forms.TextDataFormat.Html));
            editor.InsertEuroSymbol();
            for (int i = 0; i < 60 && !editor.GetEditedHtmlFast().Contains("€"); i++) await Task.Delay(25);
            StringAssert.Contains("€", editor.GetEditedHtmlFast());
            editor.Undo();
            for (int i = 0; i < 60 && !editor.GetEditedHtmlFast().Contains("abc"); i++) await Task.Delay(25);
            StringAssert.Contains("abc", editor.GetEditedHtmlFast());
        }
    }
}
