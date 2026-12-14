using System;
using System.IO;
using System.Windows.Forms;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.PostEditor
{
    internal partial class PostEditorMainControl
    {
        private LivePreviewForm _writerPreview;

        partial void AddLibraryCommands(ContextMenuStrip menu)
        {
            menu.Items.Add(ToolText("即時預覽", "Live preview"), null, delegate
            {
                if (_writerPreview == null || _writerPreview.IsDisposed)
                {
                    _writerPreview = new LivePreviewForm(() => _htmlEditor.ReadStudioHtml());
                    _writerPreview.Show(FindForm());
                }
                else
                {
                    if (_writerPreview.WindowState == FormWindowState.Minimized)
                        _writerPreview.WindowState = FormWindowState.Normal;
                    _writerPreview.Activate();
                }
            });
            menu.Items.Add(ToolText("文章管理中心…", "Post manager…"), null, delegate
            {
                var site = _editingManager.BlogId;
                var client = _editingManager.Blog.RestClient;
                // REST accounts read through olw_wordpress.dll when it ships next to Writer, otherwise through the
                // C# transport. XML-RPC accounts have no reader and stay offline-only here. Nothing connects until
                // the user selects a WordPress command in the dialog.
                // REST 帳號優先使用應用程式目錄的 olw_wordpress.dll，否則用 C#；XML-RPC 維持原狀；使用者按下才連線。
                Func<int, System.Threading.CancellationToken, WordPressSyncPage> fetch = RustWordPressSync.CreateFetch(client);
                using (var library = new OfflineLibraryDialog(site, fetch))
                {
                    if (library.ShowDialog(this) != DialogResult.OK || site != _editingManager.BlogId) return;
                    try
                    {
                        string selectedSite = library.SelectedSiteId ?? site;
                        IBlogPostEditingContext snapshot;
                        if (!String.IsNullOrEmpty(library.SelectedPath))
                            snapshot = PostEditorFile.GetExisting(new FileInfo(library.SelectedPath)).Load(!library.DuplicateRequested);
                        else if (library.SelectedPost != null)
                            snapshot = new BlogPostEditingContext(selectedSite, library.SelectedPost);
                        else return;
                        if (snapshot.BlogId != selectedSite || !BlogSettings.BlogIdIsValid(selectedSite))
                            throw new InvalidOperationException("The account for this post is no longer available.");
                        if (library.DuplicateRequested)
                        {
                            snapshot = DraftCopy.Create(snapshot, PostEditorFile.DraftsFolder, ToolText("副本 — ", "Copy — "));
                            snapshot.LocalFile.SaveBlogPost(snapshot);
                        }
                        _editingManager.OpenOfflinePost(snapshot);
                    }
                    catch (Exception ex)
                    {
                        System.Diagnostics.Trace.WriteLine(ex.GetType().Name);
                        MessageBox.Show(this, ToolText("無法開啟離線文章，請重新整理清單後再試。", "Could not open this offline post. Refresh the list and try again."));
                    }
                }
            });
        }
    }
}
