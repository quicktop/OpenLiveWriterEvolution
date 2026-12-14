using System;
using System.Windows.Forms;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.PostEditor
{
    internal partial class PostEditorMainControl
    {
        partial void AddArticleTools(ContextMenuStrip menu)
        {
            menu.Items.Add(ToolText("文章元件與 HTML 巨集…", "Article components and HTML macros…"), null, delegate
            {
                var snapshot = ((IBlogPostEditingContext)_editingManager).BlogPost;
                if (_htmlEditor.CurrentEditingMode == EditingMode.Preview || _htmlEditor.CurrentEditingMode == EditingMode.PlainText)
                    _htmlEditor.ChangeToCodeMode();
                if (_htmlEditor.ReadStudioHtml() == null) { ShowArticleBusy(); return; }
                if (_htmlEditor.IsEditFieldSelected) _htmlEditor.FocusBody();
                using (var component = new ArticleComponentDialog(_htmlEditor.SelectedText ?? String.Empty))
                {
                    if (component.ShowDialog(this) != DialogResult.OK || String.IsNullOrEmpty(component.ResultHtml)) return;
                    if (snapshot != ((IBlogPostEditingContext)_editingManager).BlogPost)
                    {
                        ShowArticleBusy();
                        return;
                    }
                    _htmlEditor.FocusBody();
                    _htmlEditor.InsertHtml(component.ResultHtml, true);
                }
            });
            menu.Items.Add(ToolText("產生或更新文章目錄…", "Create or update table of contents…"), null, delegate
            {
                var snapshot = ((IBlogPostEditingContext)_editingManager).BlogPost;
                var before = _htmlEditor.ReadStudioHtml();
                if (before == null) { ShowArticleBusy(); return; }
                using (var dialog = new ArticleTocDialog(before))
                {
                    if (dialog.ShowDialog(this) == DialogResult.OK &&
                        (snapshot != ((IBlogPostEditingContext)_editingManager).BlogPost ||
                         !_htmlEditor.ApplyStudioHtml(before, dialog.ResultHtml)))
                        ShowArticleBusy();
                }
            });
        }

        private void ShowArticleBusy()
        {
            MessageBox.Show(this, ToolText("文章仍在載入或已變動，請重新開啟工具。", "The post is loading or has changed. Reopen the tool to try again."));
        }
    }
}
