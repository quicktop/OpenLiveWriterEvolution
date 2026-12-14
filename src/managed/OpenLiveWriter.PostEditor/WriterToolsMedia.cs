using System;
using System.IO;
using System.Windows.Forms;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.PostEditor
{
    internal partial class PostEditorMainControl
    {
        partial void AddMediaCommands(ContextMenuStrip menu)
        {
            menu.Items.Add(ToolText("WordPress 媒體庫與精選圖片…", "WordPress media and featured image…"), null,
                delegate
                {
                    var client = _editingManager.Blog.RestClient;
                    if (client == null)
                    {
                        MessageBox.Show(this, ToolText("請先切換到 WordPress REST 帳號。", "Select a WordPress REST account first."));
                        return;
                    }
                    var context = (IBlogPostEditingContext)_editingManager;
                    var post = context.BlogPost;
                    using (var dialog = new WordPressMediaDialog(client))
                    {
                        if (dialog.ShowDialog(this) != DialogResult.OK || context.BlogPost != post) return;
                        if (dialog.FeaturedMediaId.HasValue)
                        {
                            if (post.RestFeaturedMediaId == dialog.FeaturedMediaId) return;
                            post.RestFeaturedMediaId = dialog.FeaturedMediaId;
                            _editingManager.ForceDirty();
                        }
                        else if (!String.IsNullOrEmpty(dialog.SelectedHtml))
                        {
                            if (_htmlEditor.CurrentEditingMode == EditingMode.Preview)
                                _htmlEditor.ChangeToCodeMode();
                            _htmlEditor.FocusBody();
                            _htmlEditor.InsertHtml(dialog.SelectedHtml, true);
                        }
                    }
                });
        }
    }
}
