using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using NUnit.Framework;
using OpenLiveWriter.PostEditor;
using OpenLiveWriter.PostEditor.SupportingFiles;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture]
    public class ProcessedAttachmentTests
    {
        [TestCase(".png")]
        [TestCase(".jpg")]
        [TestCase(".webp")]
        public void ProcessedImagesSurviveStudioCleanupAndDraftReload(string ext)
        {
            new RestDraftTests().PrepareIsolatedEnvironment();
            if (GlobalEditorOptions.ContentTarget == null)
                GlobalEditorOptions.Init(new OpenLiveWriterContentTarget(), new OpenLiveWriterSettingsProvider());
            var folder = Directory.CreateDirectory(Path.Combine(Path.GetTempPath(), "WriterStudio-" + Guid.NewGuid().ToString("N")));
            string path = Path.Combine(folder.FullName, "文章 01" + ext);
            string draft = Path.Combine(folder.FullName, "studio.wpost");
            try
            {
                using (var sample = new Bitmap(122, 67))
                {
                    using (var g = Graphics.FromImage(sample)) g.Clear(Color.DarkOrchid);
                    if (ext == ".webp") WebpEncoder.Save(sample, path, 86);
                    else sample.Save(path, ext == ".jpg" ? ImageFormat.Jpeg : ImageFormat.Png);
                }
                byte[] expected = File.ReadAllBytes(path);
                var storage = new BlogPostSupportingFileStorage();
                var service = new SupportingFileService(storage);
                var picture = ContentEditor.ImportProcessedPicture(path, service);
                File.Delete(path);
                var images = new BlogPostImageDataList();
                images.AddImage(picture);
                var post = new BlogPost { Contents = "<img src=\"" + picture.InlineImageFile.Uri.AbsoluteUri + "\" />" };
                var file = PostEditorFile.CreateNew(folder);
                file.SaveContentEditorFile(new BlogPostEditingContext("test", post, file, null, string.Empty, storage,
                    images, null, service), draft, false);
                var loaded = PostEditorFile.GetExisting(new FileInfo(draft)).Load(false);
                Assert.AreEqual(1, loaded.ImageDataList.Count);
                var image = loaded.ImageDataList[0];
                CollectionAssert.AreEqual(expected, File.ReadAllBytes(image.InlineImageFile.Uri.LocalPath));
                StringAssert.Contains(image.InlineImageFile.Uri.AbsoluteUri, loaded.BlogPost.Contents);
                using (var source = Image.FromFile(image.ImageSourceFile.Uri.LocalPath))
                    Assert.AreEqual(new Size(122, 67), source.Size);
            }
            finally
            {
                File.Delete(path);
                File.Delete(draft);
                if (folder.GetFileSystemInfos().Length == 0) folder.Delete();
            }
        }
    }
}
