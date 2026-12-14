using System;
using System.Windows.Forms;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.BlogClient;

namespace OpenLiveWriter.PostEditor
{
    internal partial class PostEditorMainControl
    {
        private SeoPanel _seoPanel;

        partial void AddSeoTools(ContextMenuStrip menu)
        {
            menu.Items.Add(ToolText("SEO 與自訂欄位", "SEO and custom fields"), null, delegate
            {
                if (_seoPanel == null)
                {
                    _seoPanel = new SeoPanel { Dock = DockStyle.Right, Visible = false };
                    _seoPanel.CloseRequested += delegate { _seoPanel.Hide(); };
                    _mainEditorPanel.Controls.Add(_seoPanel);
                    _mainEditorPanel.Controls.SetChildIndex(_seoPanel, _mainEditorPanel.Controls.Count - 1);
                }
                if (_seoPanel.Visible) { _seoPanel.Hide(); return; }
                _seoPanel.Width = Math.Min(Math.Max(320, _mainEditorPanel.Width / 4), Math.Max(240, _mainEditorPanel.Width / 2));
                _seoPanel.Show();
                RefreshSeoPanel();
            });
        }

        private void RefreshSeoPanel()
        {
            if (_seoPanel == null || !_seoPanel.Visible || _editingManager == null) return;
            var context = (IBlogPostEditingContext)_editingManager;
            BlogPost post = context.BlogPost;
            if (post == null) return;
            var site = context.BlogId;
            bool page = post.IsPage;
            Func<string> fetch = null;
            if (_editingManager.Blog.RestClient != null)
                fetch = () =>
                {
                    using (var blog = new Blog(site))
                        return blog.RestClient.GetWritableMetaSchema(page);
                };
            _seoPanel.Bind(post, fetch, delegate
            {
                if (post == context.BlogPost && context.BlogId == site) _editingManager.ForceDirty();
            });
        }
    }
}
