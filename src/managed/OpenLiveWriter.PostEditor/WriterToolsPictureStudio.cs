using System;
using System.Collections.Generic;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Text;
using System.Windows.Forms;
using OpenLiveWriter.PostEditor.PostHtmlEditing;
using OpenLiveWriter.PostEditor.SupportingFiles;

namespace OpenLiveWriter.PostEditor
{
    internal partial class PostEditorMainControl
    {
        partial void AddPictureStudio(ContextMenuStrip menu)
        {
            menu.Items.Add(ToolText("圖片處理中心…", "Picture studio…"), null, delegate
            {
                var context = (IBlogPostEditingContext)_editingManager;
                var post = context.BlogPost;
                using (var studio = new PictureStudioDialog())
                {
                    if (studio.ShowDialog(this) != DialogResult.OK || context.BlogPost != post) return;
                    try
                    {
                        _htmlEditor.InsertProcessedPictures(studio.ProcessedPaths);
                    }
                    catch (Exception ex)
                    {
                        System.Diagnostics.Trace.WriteLine(ex.GetType().Name);
                        MessageBox.Show(this, ToolText("無法插入圖片，請確認編輯器已載入並檢查圖片格式。",
                            "Could not insert the pictures. Check the image format and wait for the editor to load."));
                    }
                }
            });
        }
    }

    internal partial class ContentEditor
    {
        internal void InsertProcessedPictures(string[] paths)
        {
            if (paths == null || paths.Length == 0) return;
            bool webp = Array.Exists(paths, path => String.Equals(Path.GetExtension(path), ".webp", StringComparison.OrdinalIgnoreCase));
            if (CurrentEditingMode == EditingMode.Preview || CurrentEditingMode == EditingMode.PlainText ||
                (webp && _currentEditor == _normalHtmlContentEditor))
                ChangeToCodeMode();
            if (_currentEditor == null || CurrentEditingMode == EditingMode.Preview || IsEditorLoadSuppressed ||
                (webp && _currentEditor == _normalHtmlContentEditor)) throw new InvalidOperationException();
            var web = _currentEditor as BlogPostWebViewEditorControl;
            var prepared = new List<BlogPostImageData>();
            // Own the bytes before the processing dialog removes its temporary directory.
            foreach (var path in paths)
                prepared.Add(ImportProcessedPicture(path, _fileService));
            var html = new StringBuilder();
            foreach (var data in prepared)
            {
                _imageDataList.AddImage(data);
                if (web != null) continue;
                var file = data.InlineImageFile;
                html.AppendFormat(System.Globalization.CultureInfo.InvariantCulture,
                    "<img src=\"{0}\" width=\"{1}\" height=\"{2}\" alt=\"\" />",
                    System.Net.WebUtility.HtmlEncode(file.Uri.AbsoluteUri), file.Width, file.Height);
            }
            FocusBody();
            if (web != null) web.InsertPreparedBatch(prepared);
            else _currentEditor.InsertHtml(html.ToString(), true);
        }

        internal static BlogPostImageData ImportProcessedPicture(string path, ISupportingFileService files)
        {
            bool webp = String.Equals(Path.GetExtension(path), ".webp", StringComparison.OrdinalIgnoreCase);
            using (var stream = File.OpenRead(path))
            using (var image = webp ? WebpEncoder.Load(path) : Image.FromStream(stream, false, true))
            {
                string name = Path.GetFileName(path);
                stream.Position = 0;
                var inline = files.CreateSupportingFile(name, stream);
                stream.Position = 0;
                using (var png = new MemoryStream())
                {
                    // The classic decorators need a GDI+ compatible source, even for a WebP upload.
                    if (webp) { image.Save(png, ImageFormat.Png); png.Position = 0; }
                    var source = webp ? files.CreateSupportingFile(Path.ChangeExtension(name, ".png"), png)
                                      : files.CreateSupportingFile(name, stream);
                    var data = new BlogPostImageData(new ImageFileData(source, image.Width, image.Height, ImageFileRelationship.Source));
                    data.InlineImageFile = new ImageFileData(inline, image.Width, image.Height, ImageFileRelationship.Inline);
                    data.InitShadowFile(files);
                    return data;
                }
            }
        }
    }
}

namespace OpenLiveWriter.PostEditor.PostHtmlEditing
{
    internal sealed partial class BlogPostWebViewEditorControl
    {
        internal void InsertPreparedBatch(List<BlogPostImageData> pictures)
        {
            if (!_ready || _failed) throw new InvalidOperationException();
            var entries = new List<object>();
            foreach (var picture in pictures)
            {
                var inline = picture.InlineImageFile;
                entries.Add(new { display = RegisterImage(inline.Uri), src = inline.Uri.AbsoluteUri,
                    width = inline.Width, height = inline.Height });
            }
            SendInsertion(new { generation = _generation, pictures = entries });
        }
    }
}
