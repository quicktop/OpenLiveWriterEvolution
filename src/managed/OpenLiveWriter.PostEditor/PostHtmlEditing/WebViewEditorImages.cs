// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Newtonsoft.Json;

namespace OpenLiveWriter.PostEditor.PostHtmlEditing
{
    internal sealed partial class BlogPostWebViewEditorControl
    {
        // Only serve registered attachments. Never open a path supplied by article HTML.
        private const string ImageHost = "https://writer-images.invalid/";
        private readonly Dictionary<string, Uri> _imageFiles = new Dictionary<string, Uri>();
        private ISupportingFileService _files;
        private BlogPostImageDataList _images;

        internal void SetImageContext(ISupportingFileService files, BlogPostImageDataList images)
        {
            _files = files;
            _images = images;
            _imageFiles.Clear();
        }

        private string RegisterImage(Uri uri)
        {
            string url = ImageHost + Guid.NewGuid().ToString("N");
            _imageFiles.Add(url, uri);
            return url;
        }

        private Dictionary<string, string> GetImageUrls()
        {
            _imageFiles.Clear();
            var urls = new Dictionary<string, string>();
            if (_images != null)
                foreach (BlogPostImageData image in _images)
                {
                    var file = image.InlineImageFile?.SupportingFile;
                    if (file != null && file.Embedded && file.FileUri.IsFile)
                        urls[file.FileUri.AbsoluteUri] = RegisterImage(file.FileUri);
                }
            return urls;
        }

        private void RegisterImageHandler(CoreWebView2 core)
        {
            core.AddWebResourceRequestedFilter(ImageHost + "*", CoreWebView2WebResourceContext.Image);
            core.WebResourceRequested += (sender, args) =>
            {
                Uri uri;
                if (_imageFiles.TryGetValue(args.Request.Uri, out uri))
                {
                    try
                    {
                        var stream = new MemoryStream(File.ReadAllBytes(uri.LocalPath), false);
                        args.Response = core.Environment.CreateWebResourceResponse(stream, 200, "OK",
                            "Content-Type: " + (uri.LocalPath.EndsWith(".webp", StringComparison.OrdinalIgnoreCase) ? "image/webp" : System.Web.MimeMapping.GetMimeMapping(uri.LocalPath)) + "\r\nCache-Control: no-store");
                        return;
                    }
                    catch (IOException ex) { Trace.WriteLine(ex); }
                    catch (UnauthorizedAccessException ex) { Trace.WriteLine(ex); }
                }
                args.Response = core.Environment.CreateWebResourceResponse(null, 404, "Not Found", "");
            };
        }

        public override bool CanPaste => !_failed && (_ready || _titleActive);

        public override void Paste()
        {
            if (_titleActive) { _title.Paste(); return; }
            if (!CanPaste) return;
            PasteClipboard(false);
        }

        private void PasteClipboard(bool pictureOnly)
        {
            try { PasteData(Clipboard.GetDataObject(), pictureOnly); }
            catch (Exception ex) { ImageError(ex); }
        }

        internal void PasteData(IDataObject data, bool pictureOnly = false)
        {
            if (data == null) return;
            var paths = data.GetData(DataFormats.FileDrop) as string[];
            if (paths != null && paths.Length > 0)
            {
                InsertImages(Array.FindAll(paths, IsClipboardPicture), true);
                return;
            }
            // Office often includes a bitmap rendering of the selected text.
            var text = pictureOnly ? null : data.GetData(DataFormats.UnicodeText) as string;
            if (!String.IsNullOrEmpty(text))
            {
                SendInsertion(new { generation = _generation, text });
                return;
            }
            // Prefer the PNG stream (keeps transparency), then a bitmap such as a screenshot.
            byte[] png = GetPngData(data);
            var bitmap = png == null ? data.GetData(DataFormats.Bitmap, true) as Image : null;
            if (png != null || bitmap != null)
            {
                using (bitmap)
                using (var stream = png == null ? new MemoryStream() : new MemoryStream(png, false))
                {
                    if (bitmap != null) bitmap.Save(stream, ImageFormat.Png);
                    stream.Position = 0;
                    InsertImage(stream, "image_" + Guid.NewGuid().ToString("N") + ".png");
                }
                return;
            }
        }

        internal static bool IsClipboardPicture(string path)
        {
            switch (Path.GetExtension(path)?.ToLowerInvariant())
            {
                case ".jpg": case ".jpeg": case ".jfif": case ".png":
                case ".gif": case ".bmp": case ".tif": case ".tiff":
                    return true;
                default: return false;
            }
        }

        internal static byte[] GetPngData(IDataObject data)
        {
            foreach (string format in new[] { "PNG", "image/png" })
            {
                if (!data.GetDataPresent(format, false)) continue;
                var value = data.GetData(format, false);
                var bytes = (value as MemoryStream)?.ToArray() ?? value as byte[];
                if (bytes != null && bytes.Length > 0) return bytes;
            }
            return null;
        }

        internal void InsertImages(string[] paths, bool fromClipboard = false)
        {
            foreach (string path in paths)
            {
                try
                {
                    using (var stream = File.OpenRead(path))
                        InsertImage(stream, Path.GetFileName(path));
                }
                catch (ArgumentException ex) when (fromClipboard) { Trace.WriteLine(ex); }
                catch (Exception ex) { ImageError(ex); }
            }
        }

        private void InsertImage(Stream stream, string name)
        {
            if (!_ready || _failed || _files == null || _images == null)
                throw new InvalidOperationException("Image context is unavailable.");

            int width, height;
            using (var image = Image.FromStream(stream, false, true))
            {
                width = image.Width;
                height = image.Height;
            }
            stream.Position = 0;
            var source = _files.CreateSupportingFile(name, stream);
            stream.Position = 0;
            var inline = _files.CreateSupportingFile(name, stream);
            var data = new BlogPostImageData(new ImageFileData(source, width, height, ImageFileRelationship.Source));
            data.InlineImageFile = new ImageFileData(inline, width, height, ImageFileRelationship.Inline);
            if (GlobalEditorOptions.ContentTarget != null && GlobalEditorOptions.SupportsFeature(ContentEditorFeature.ShadowImageForDrafts))
                data.InitShadowFile(_files);
            _images.AddImage(data);
            SendInsertion(new { generation = _generation, src = inline.FileUri.AbsoluteUri,
                display = RegisterImage(inline.FileUri), width, height });
        }

        private void SendInsertion(object insertion)
        {
            _webView.Focus();
            _webView.CoreWebView2.PostWebMessageAsJson(JsonConvert.SerializeObject(new { insert = insertion }));
        }

        private void ImageError(Exception ex)
        {
            Trace.WriteLine(ex);
            MessageBox.Show(this, CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh"
                ? "無法插入圖片。請確認圖片格式或重新複製後再試。"
                : "Unable to insert the image. Check its format or copy it again.",
                Application.ProductName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
        }
    }
}
