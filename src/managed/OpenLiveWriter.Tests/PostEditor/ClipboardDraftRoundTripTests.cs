using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Reflection;
using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using Microsoft.Web.WebView2.WinForms;
using NUnit.Framework;
using OpenLiveWriter.BlogClient.Detection;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.PostEditor;
using OpenLiveWriter.PostEditor.PostHtmlEditing;
using OpenLiveWriter.PostEditor.SupportingFiles;

namespace OpenLiveWriter.Tests.PostEditor
{
    public partial class WebViewEditorTests
    {
        // Use the actual attachment pair just inserted by PasteData in the live WebView2 test.
        private static void CheckClipboardDraft(string html, BlogPostSupportingFileStorage storage,
            SupportingFileService files, BlogPostImageDataList images)
        {
            var before = images[0];
            Assert.IsNotNull(before.ImageSourceShadowFile);
            var original = File.ReadAllBytes(before.ImageSourceFile.Uri.LocalPath);
            var inline = File.ReadAllBytes(before.InlineImageFile.Uri.LocalPath);
            string dir = Path.Combine(Path.GetTempPath(), "WriterClipboard-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(dir);
            string path = Path.Combine(dir, "clipboard.wpost");
            try
            {
                var file = PostEditorFile.CreateNew(new DirectoryInfo(dir));
                var post = new BlogPost { Title = "貼圖測試", Contents = html };
                var context = new BlogPostEditingContext("clipboard-test", post, file, null, string.Empty,
                    storage, images, null, files);
                file.SaveContentEditorFile(context, path, false);
                var reopened = PostEditorFile.GetExisting(new FileInfo(path)).Load(false);
                Assert.AreEqual(post.RestDraftKey, reopened.BlogPost.RestDraftKey);
                Assert.AreEqual(1, reopened.ImageDataList.Count);
                var after = reopened.ImageDataList[0];
                Assert.IsTrue(File.Exists(after.ImageSourceShadowFile.Uri.LocalPath));
                CollectionAssert.AreEqual(original, File.ReadAllBytes(after.ImageSourceFile.Uri.LocalPath));
                CollectionAssert.AreEqual(inline, File.ReadAllBytes(after.InlineImageFile.Uri.LocalPath));
                StringAssert.Contains(after.InlineImageFile.Uri.AbsoluteUri, reopened.BlogPost.Contents);
                StringAssert.DoesNotContain("writer-images.invalid", reopened.BlogPost.Contents);
            }
            finally
            {
                File.Delete(path);
                if (Directory.GetFileSystemEntries(dir).Length == 0) Directory.Delete(dir);
            }
        }
    }

    /// <summary>
    /// Regression coverage for "paste a picture, save the draft, reopen it" in the WebView2 editor.
    /// A synthetic DataObject goes through PasteData (the system clipboard is never read or written),
    /// the post is saved to a real .wpost in a fresh temp folder and loaded again, and the picture
    /// files and the body references are compared on both sides. The body must always point at the
    /// attachment itself, never at the editor's display-only writer-images.invalid address, and both
    /// the source and the inline copy must come back. Settings stay in memory.
    /// </summary>
    [TestFixture, Apartment(ApartmentState.STA)]
    public class ClipboardDraftRoundTripTests
    {
        private const string BlogId = "clipboard-draft-site";
        private const string Title = "剪貼簿草稿";
        private const string InitialBody = "<p id=\"lead\">貼上前 &amp; O'Reilly</p>\r\n<!--more-->\r\n<p id=\"tail\">貼上後</p>";
        private const string DisplayHost = "writer-images.invalid";
        private const string StoredReference = "SupportingFileReference://";
        private const string RenderedSizes =
            "Array.from(document.querySelectorAll('main img'), i => i.naturalWidth + 'x' + i.naturalHeight).sort().join(',')";
        private const int SessionTimeoutMs = 120000;
        private static readonly Regex ImageSource = new Regex("<img\\b[^>]*?\\bsrc\\s*=\\s*([\"'])(.*?)\\1",
            RegexOptions.IgnoreCase | RegexOptions.Singleline);
        private static readonly Color Marker = Color.FromArgb(255, 250, 220, 10);
        private static readonly Color Translucent = Color.FromArgb(128, 20, 90, 200);
        private static readonly Color Opaque = Color.FromArgb(255, 200, 60, 30);

        private readonly List<KeyValuePair<DefaultTraceListener, bool>> _assertUi = new List<KeyValuePair<DefaultTraceListener, bool>>();
        private readonly List<string> _attachmentFolders = new List<string>();
        private string _fixtureRoot;
        private string _root;

        [OneTimeSetUp]
        public void PrepareIsolatedEnvironment()
        {
            // Same in-memory environment as the other draft fixtures: no registry, no UserData folder.
            new RestDraftTests().PrepareIsolatedEnvironment();
            if (GlobalEditorOptions.ContentTarget == null)
                GlobalEditorOptions.Init(new OpenLiveWriterContentTarget(), new OpenLiveWriterSettingsProvider());

            // A Debug.Assert on an unexpected path must fail or pass the test, never open a modal dialog.
            foreach (TraceListener listener in Trace.Listeners)
            {
                DefaultTraceListener defaultListener = listener as DefaultTraceListener;
                if (defaultListener != null)
                {
                    _assertUi.Add(new KeyValuePair<DefaultTraceListener, bool>(defaultListener, defaultListener.AssertUiEnabled));
                    defaultListener.AssertUiEnabled = false;
                }
            }

            _fixtureRoot = Path.Combine(Path.GetTempPath(), "WriterClipboardDraft-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_fixtureRoot);
        }

        [OneTimeTearDown]
        public void RestoreEnvironment()
        {
            foreach (KeyValuePair<DefaultTraceListener, bool> entry in _assertUi)
                entry.Key.AssertUiEnabled = entry.Value;
            _assertUi.Clear();

            // Let WebView2 exit normally. Never terminate a browser by a cached PID.
            if (_fixtureRoot != null)
                DeleteFolder(_fixtureRoot, 100);
        }

        [SetUp]
        public void SetUp()
        {
            _root = Path.Combine(_fixtureRoot, Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_root);
        }

        [TearDown]
        public void TearDown()
        {
            _attachmentFolders.Add(_root);
            foreach (string folder in _attachmentFolders)
                DeleteFolder(folder, 20);
            _attachmentFolders.Clear();
        }

        #region Tests

        [TestCase("PNG")]
        [TestCase("image/png")]
        [TestCase("Bitmap")]
        [TestCase("FileDrop")]
        public void PastedPictureSurvivesSaveAndReopen(string format)
        {
            RunInEditor(async (editor, web) =>
            {
                IBlogPostEditingContext draft = NewDraft();
                await Start(editor, web, draft);
                Picture picture = await Paste(editor, web, draft, format, 64, 48, format == "Bitmap" ? Opaque : Translucent);

                string body = editor.GetEditedHtmlFast();
                AssertBody(body, draft);
                StringAssert.Contains("貼上前", body);
                StringAssert.Contains("<!--more-->", body);
                StringAssert.Contains("貼上後", body);
                List<Stored> pasted = Capture(draft);
                AssertPicture(pasted[0], picture);

                string path = Save(draft, body);
                AssertStoredContents(path, 1);
                // The draft must be self-contained: the files the editor pasted into are gone on reopen.
                DeleteFolder(draft.SupportingFileStorage.StoragePath, 20);

                IBlogPostEditingContext reopened = Load(path);
                AssertReopened(pasted, body, reopened);
                AssertPicture(Capture(reopened)[0], picture);

                await Show(editor, web, reopened);
                Assert.AreEqual("\"64x48\"", await web.ExecuteScriptAsync(RenderedSizes));
            });
        }

        [Test]
        public void TwoPastedPicturesStayDistinctThroughEditAndSecondSave()
        {
            RunInEditor(async (editor, web) =>
            {
                IBlogPostEditingContext draft = NewDraft();
                await Start(editor, web, draft);
                Picture first = await Paste(editor, web, draft, "PNG", 64, 48, Translucent);
                Picture second = await Paste(editor, web, draft, "Bitmap", 80, 40, Opaque);

                string body = editor.GetEditedHtmlFast();
                AssertBody(body, draft);
                List<Stored> pasted = Capture(draft);
                AssertPicture(pasted[0], first);
                AssertPicture(pasted[1], second);

                string path = Save(draft, body);
                AssertStoredContents(path, 2);
                IBlogPostEditingContext reopened = Load(path);
                AssertReopened(pasted, body, reopened);

                // Keep working on the reopened draft, then save over the same file.
                await Show(editor, web, reopened);
                Assert.AreEqual("\"64x48,80x40\"", await web.ExecuteScriptAsync(RenderedSizes));
                await web.ExecuteScriptAsync("document.getElementById('tail').textContent='編輯後';" +
                    "document.querySelector('main').dispatchEvent(new InputEvent('input'))");
                string edited = editor.GetEditedHtmlFast();
                StringAssert.Contains("編輯後", edited);
                AssertBody(edited, reopened);
                List<Stored> beforeSecondSave = Capture(reopened);

                Assert.AreEqual(path, Save(reopened, edited));
                AssertStoredContents(path, 2);
                IBlogPostEditingContext again = Load(path);
                AssertReopened(beforeSecondSave, edited, again);
                List<Stored> final = Capture(again);
                AssertPicture(final[0], first);
                AssertPicture(final[1], second);
                for (int i = 0; i < pasted.Count; i++)
                {
                    CollectionAssert.AreEqual(pasted[i].Source.Bytes, final[i].Source.Bytes, "source picture " + i + " changed across two saves");
                    CollectionAssert.AreEqual(pasted[i].Inline.Bytes, final[i].Inline.Bytes, "inline picture " + i + " changed across two saves");
                }
            });
        }

        #endregion

        #region Editor session

        private void RunInEditor(Func<BlogPostWebViewEditorControl, WebView2, Task> scenario)
        {
            if (!WebViewEditorBase.IsRuntimeAvailable())
                Assert.Ignore("WebView2 Runtime is required for this integration test.");

            Exception error = null;
            bool timedOut = false;
            using (var form = new Form { ShowInTaskbar = false, Opacity = 0 })
            using (var editor = new BlogPostWebViewEditorControl(null, Path.Combine(_fixtureRoot, "WebView2")))
            using (var watchdog = new System.Windows.Forms.Timer { Interval = SessionTimeoutMs })
            {
                form.Controls.Add(editor);
                watchdog.Tick += delegate
                {
                    // Writer reports a failed file paste with a message box; do not let it hang the run.
                    watchdog.Stop();
                    timedOut = true;
                    CloseDialogs();
                    form.Close();
                };
                form.Shown += async delegate
                {
                    watchdog.Start();
                    WebView2 web = editor.Controls.OfType<WebView2>().Single();
                    try { await scenario(editor, web); }
                    catch (Exception ex) { error = ex; }
                    finally
                    {
                        form.Close();
                    }
                };
                form.ShowDialog();
            }
            if (timedOut)
                Assert.Fail("The editor session did not finish in time; Writer may have shown an error dialog." +
                    (error == null ? String.Empty : "\r\n" + error));
            if (error != null)
                ExceptionDispatchInfo.Capture(error).Throw();
        }

        private static async Task Start(BlogPostWebViewEditorControl editor, WebView2 web, IBlogPostEditingContext draft)
        {
            bool failed = false;
            editor.Failed += delegate { failed = true; };
            editor.SetImageContext(draft.SupportingFileService, draft.ImageDataList);
            editor.LoadHtmlFragment(draft.BlogPost.Title, draft.BlogPost.Contents, "", NewTemplate());
            await WaitFor(async () =>
            {
                Assert.IsFalse(failed, "The WebView2 editor failed to start.");
                return web.CoreWebView2 != null &&
                    await web.ExecuteScriptAsync("!!document.querySelector('main[contenteditable=true] #tail')") == "true";
            }, "the WebView2 editor document", 40000);

            // Paste at a known place: the end of the first paragraph.
            await web.ExecuteScriptAsync("(() => { document.querySelector('main').focus(); const range = document.createRange();" +
                "range.selectNodeContents(document.getElementById('lead')); range.collapse(false);" +
                "const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); })()");
            await Task.Delay(50);
        }

        private async Task<Picture> Paste(BlogPostWebViewEditorControl editor, WebView2 web, IBlogPostEditingContext draft,
            string format, int width, int height, Color fill)
        {
            int expected = draft.ImageDataList.Count + 1;
            byte[] png = CreatePng(width, height, fill);
            var picture = new Picture { Width = width, Height = height, Fill = fill };
            var clipboard = new DataObject(); // handed to the editor directly, never placed on the system clipboard
            switch (format)
            {
                case "PNG":
                    clipboard.SetData("PNG", false, new MemoryStream(png));
                    picture.Bytes = png;
                    break;
                case "image/png":
                    clipboard.SetData("image/png", false, png);
                    picture.Bytes = png;
                    break;
                case "Bitmap":
                    // A screenshot. Writer encodes it as PNG and disposes the bitmap it was given.
                    clipboard.SetData(DataFormats.Bitmap, CreateBitmap(width, height, fill));
                    break;
                case "FileDrop":
                    picture.FileName = "螢幕 擷取 " + expected + ".png";
                    picture.Bytes = png;
                    string file = Path.Combine(_root, picture.FileName);
                    File.WriteAllBytes(file, png);
                    clipboard.SetData(DataFormats.FileDrop, new[] { file });
                    break;
                default:
                    throw new ArgumentException("Unknown clipboard format " + format, "format");
            }

            editor.PasteData(clipboard);
            Assert.AreEqual(expected, draft.ImageDataList.Count, "PasteData did not register the " + format + " picture.");
            await WaitFor(async () => ImageSources(editor.GetEditedHtmlFast()).Count == expected &&
                await web.ExecuteScriptAsync(Rendered(expected, "[]")) == "true", "the pasted " + format + " picture to render");
            return picture;
        }

        // Loads a draft into the running editor and waits until its own pictures are on screen.
        private static async Task Show(BlogPostWebViewEditorControl editor, WebView2 web, IBlogPostEditingContext draft)
        {
            string stale = await web.ExecuteScriptAsync("Array.from(document.querySelectorAll('main img'), i => i.src)");
            int count = draft.ImageDataList.Count;
            editor.SetImageContext(draft.SupportingFileService, draft.ImageDataList);
            editor.LoadHtmlFragment(draft.BlogPost.Title, draft.BlogPost.Contents, "", NewTemplate());
            await WaitFor(async () => await web.ExecuteScriptAsync(Rendered(count, stale)) == "true",
                "the reopened draft pictures to render");
            Assert.AreEqual(draft.BlogPost.Contents, editor.GetEditedHtmlFast(), "Showing a reopened draft must not rewrite it.");
        }

        private static string Rendered(int count, string staleSources)
        {
            return "(() => { const stale = " + staleSources + "; const imgs = Array.from(document.querySelectorAll('main img'));" +
                "return imgs.length === " + count.ToString(CultureInfo.InvariantCulture) +
                " && imgs.every(i => i.complete && i.naturalWidth > 0 && !stale.includes(i.src)); })()";
        }

        private static async Task WaitFor(Func<Task<bool>> condition, string what, int timeoutMs = 20000)
        {
            Stopwatch clock = Stopwatch.StartNew();
            while (!await condition())
            {
                if (clock.ElapsedMilliseconds > timeoutMs)
                    Assert.Fail("Timed out waiting for " + what + ".");
                await Task.Delay(50);
            }
        }

        private static BlogEditingTemplate NewTemplate()
        {
            return new BlogEditingTemplate("<html><body>{post-title}{post-body}</body></html>");
        }

        private static void CloseDialogs()
        {
            EnumThreadWindows(GetCurrentThreadId(), (window, state) =>
            {
                var name = new StringBuilder(32);
                GetClassName(window, name, name.Capacity);
                if (name.ToString() == "#32770")
                    PostMessage(window, 0x0010 /* WM_CLOSE */, IntPtr.Zero, IntPtr.Zero);
                return true;
            }, IntPtr.Zero);
        }

        private delegate bool EnumThreadProc(IntPtr window, IntPtr state);

        [DllImport("user32.dll")]
        private static extern bool EnumThreadWindows(int threadId, EnumThreadProc callback, IntPtr state);

        [DllImport("user32.dll", CharSet = CharSet.Unicode)]
        private static extern int GetClassName(IntPtr window, StringBuilder name, int capacity);

        [DllImport("user32.dll")]
        private static extern bool PostMessage(IntPtr window, int message, IntPtr wParam, IntPtr lParam);

        [DllImport("kernel32.dll")]
        private static extern int GetCurrentThreadId();

        #endregion

        #region Draft files

        private IBlogPostEditingContext NewDraft()
        {
            var storage = new BlogPostSupportingFileStorage();
            _attachmentFolders.Add(storage.StoragePath);
            var post = new BlogPost { Title = Title, Contents = InitialBody };
            return new BlogPostEditingContext(BlogId, post, PostEditorFile.CreateNew(new DirectoryInfo(_root)), null, String.Empty,
                storage, new BlogPostImageDataList(), null, new SupportingFileService(storage));
        }

        private string Save(IBlogPostEditingContext draft, string body)
        {
            string path = Path.Combine(_root, "clipboard.wpost");
            draft.BlogPost.Contents = body;
            draft.LocalFile.SaveContentEditorFile(draft, path, false);
            Assert.IsTrue(PostEditorFile.IsValid(path), "The saved draft is not a readable .wpost file.");
            return path;
        }

        private IBlogPostEditingContext Load(string path)
        {
            // false keeps the shell recent-documents list untouched
            IBlogPostEditingContext loaded = PostEditorFile.GetExisting(new FileInfo(path)).Load(false);
            _attachmentFolders.Add(loaded.SupportingFileStorage.StoragePath);
            return loaded;
        }

        // What is actually on disk: attachment aliases only, no editor address and no temp path.
        private static void AssertStoredContents(string path, int pictures)
        {
            string stored = ReadStoredContents(path);
            StringAssert.DoesNotContain(DisplayHost, stored);
            StringAssert.DoesNotContain("file:", stored);
            Assert.AreEqual(pictures, ImageSources(stored).Count(source => source.StartsWith(StoredReference, StringComparison.Ordinal)),
                "Every picture in the stored body must point at an attachment inside the draft: " + stored);
        }

        private static string ReadStoredContents(string path)
        {
            // The test project does not reference OpenLiveWriter.Interop, where structured storage lives.
            AssemblyName reference = typeof(PostEditorFile).Assembly.GetReferencedAssemblies().First(a => a.Name == "OpenLiveWriter.Interop");
            Assembly interop = Assembly.Load(reference);
            Type storageType = interop.GetType("OpenLiveWriter.Interop.Com.StructuredStorage.Storage", true);
            Type modeType = interop.GetType("OpenLiveWriter.Interop.Com.StructuredStorage.StorageMode", true);
            object open = Enum.Parse(modeType, "Open");
            MethodInfo openStream = storageType.GetMethod("OpenStream", new[] { typeof(string), modeType, typeof(bool) });
            Assert.IsNotNull(openStream, "Storage.OpenStream not found");
            try
            {
                object storage = Activator.CreateInstance(storageType, path, open, false);
                using ((IDisposable)storage)
                using (var reader = new StreamReader((Stream)openStream.Invoke(storage, new object[] { "Contents", open, false }), Encoding.UTF8))
                    return reader.ReadToEnd();
            }
            catch (TargetInvocationException e)
            {
                ExceptionDispatchInfo.Capture(e.InnerException).Throw();
                throw;
            }
        }

        private static void DeleteFolder(string folder, int attempts)
        {
            // Browser processes and GDI+ can hold a file briefly; temp cleanup is best effort.
            for (int i = 0; i < attempts && Directory.Exists(folder); i++)
            {
                try { Directory.Delete(folder, true); }
                catch (IOException) { Thread.Sleep(100); }
                catch (UnauthorizedAccessException) { Thread.Sleep(100); }
            }
        }

        #endregion

        #region Comparisons

        private sealed class Picture
        {
            public int Width, Height;
            public Color Fill;
            public byte[] Bytes;     // null when Writer encodes the picture itself
            public string FileName;  // null when Writer names the picture itself
        }

        private sealed class Attachment
        {
            public string FileName, UniqueToken, LocalPath;
            public bool Embedded;
            public ImageFileRelationship Relationship;
            public int Width, Height;
            public byte[] Bytes;
        }

        private sealed class Stored
        {
            public Attachment Source, Inline;
            public Uri InlineUri;
        }

        private static List<Stored> Capture(IBlogPostEditingContext draft)
        {
            var list = new List<Stored>();
            foreach (BlogPostImageData data in draft.ImageDataList)
                list.Add(new Stored
                {
                    Source = Capture(data.ImageSourceFile, "source"),
                    Inline = Capture(data.InlineImageFile, "inline"),
                    InlineUri = data.InlineImageFile.Uri
                });
            return list;
        }

        private static Attachment Capture(ImageFileData file, string role)
        {
            Assert.IsNotNull(file, "The " + role + " picture is missing.");
            Assert.IsNotNull(file.SupportingFile, "The " + role + " picture has no attachment.");
            Assert.IsTrue(file.Uri.IsFile, "The " + role + " picture is not a local file: " + file.Uri);
            Assert.IsTrue(File.Exists(file.Uri.LocalPath), "The " + role + " picture file is missing: " + file.Uri.LocalPath);
            return new Attachment
            {
                FileName = file.SupportingFile.FileName,
                UniqueToken = file.SupportingFile.FileNameUniqueToken,
                LocalPath = file.Uri.LocalPath,
                Embedded = file.SupportingFile.Embedded,
                Relationship = file.Relationship,
                Width = file.Width,
                Height = file.Height,
                Bytes = File.ReadAllBytes(file.Uri.LocalPath)
            };
        }

        private static void AssertPicture(Stored stored, Picture picture)
        {
            Assert.AreEqual(ImageFileRelationship.Source, stored.Source.Relationship);
            Assert.AreEqual(ImageFileRelationship.Inline, stored.Inline.Relationship);
            Assert.AreNotEqual(stored.Source.LocalPath, stored.Inline.LocalPath, "Source and inline pictures must be separate files.");
            foreach (Attachment attachment in new[] { stored.Source, stored.Inline })
            {
                string role = attachment.Relationship.ToString();
                Assert.IsTrue(attachment.Embedded, role + " picture must be stored inside the draft.");
                Assert.AreEqual(picture.Width, attachment.Width, role + " width");
                Assert.AreEqual(picture.Height, attachment.Height, role + " height");
                if (picture.FileName != null)
                    Assert.AreEqual(picture.FileName, attachment.FileName, role + " file name");
                else
                    StringAssert.IsMatch("^image_[0-9a-f]{32}\\.png$", attachment.FileName, role + " file name");
                if (picture.Bytes != null)
                    CollectionAssert.AreEqual(picture.Bytes, attachment.Bytes, role + " picture bytes changed");
                using (var stream = new MemoryStream(attachment.Bytes))
                using (var bitmap = new Bitmap(stream))
                {
                    Assert.AreEqual(new Size(picture.Width, picture.Height), bitmap.Size, role + " picture size");
                    Assert.AreEqual(Marker.ToArgb(), bitmap.GetPixel(1, 1).ToArgb(), role + " marker pixel");
                    Assert.AreEqual(picture.Fill.ToArgb(), bitmap.GetPixel(picture.Width - 1, picture.Height - 1).ToArgb(), role + " fill pixel");
                }
            }
        }

        // The body must name each inline attachment of the draft exactly once, by its real location.
        private static void AssertBody(string body, IBlogPostEditingContext draft)
        {
            StringAssert.DoesNotContain(DisplayHost, body);
            StringAssert.DoesNotContain(StoredReference, body);
            StringAssert.DoesNotContain("data-writer-", body);
            List<Uri> referenced = ImageSources(body).Select(ToUri).ToList();
            List<Uri> attached = draft.ImageDataList.Cast<BlogPostImageData>().Select(data => data.InlineImageFile.Uri).ToList();
            CollectionAssert.AreEquivalent(attached, referenced, "Body pictures and inline attachments differ: " + body);
            foreach (Uri uri in referenced)
            {
                BlogPostImageData data = BlogPostImageDataList.LookupImageDataByInlineUri(draft.ImageDataList, uri);
                ISupportingFile file = draft.SupportingFileService.GetFileByUri(uri);
                Assert.IsNotNull(file, "The body references a file the draft does not track: " + uri);
                Assert.AreEqual(data.InlineImageFile.SupportingFile.FileId, file.FileId);
                Assert.IsNotNull(data.ImageSourceFile, "The picture lost its source: " + uri);
            }
        }

        private static void AssertReopened(List<Stored> before, string savedBody, IBlogPostEditingContext reopened)
        {
            Assert.AreEqual(BlogId, reopened.BlogId);
            Assert.AreEqual(Title, reopened.BlogPost.Title);
            string body = reopened.BlogPost.Contents;
            AssertBody(body, reopened);
            List<Stored> after = Capture(reopened);
            Assert.AreEqual(before.Count, after.Count, "Pictures were lost or added by saving and reopening.");

            string restored = body;
            for (int i = 0; i < before.Count; i++)
            {
                AssertSameAttachment(before[i].Source, after[i].Source);
                AssertSameAttachment(before[i].Inline, after[i].Inline);
                Assert.AreNotEqual(after[i].Source.LocalPath, after[i].Inline.LocalPath, "Source and inline pictures must stay separate files.");
                restored = restored.Replace(SourceOf(body, after[i].InlineUri), SourceOf(savedBody, before[i].InlineUri));
            }
            Assert.AreEqual(savedBody, restored, "Only the attachment location may differ after reopening.");
        }

        private static void AssertSameAttachment(Attachment before, Attachment after)
        {
            string role = before.Relationship.ToString();
            Assert.AreEqual(before.Relationship, after.Relationship);
            Assert.AreEqual(before.FileName, after.FileName, role + " file name");
            Assert.AreEqual(before.UniqueToken, after.UniqueToken, role + " unique token");
            Assert.AreEqual(before.Embedded, after.Embedded, role + " embedded flag");
            Assert.AreEqual(before.Width, after.Width, role + " width");
            Assert.AreEqual(before.Height, after.Height, role + " height");
            Assert.AreNotEqual(before.LocalPath, after.LocalPath, role + " picture must be read back from the draft, not from the old temp file.");
            StringAssert.AreEqualIgnoringCase(Path.GetExtension(before.LocalPath), Path.GetExtension(after.LocalPath), role + " extension");
            CollectionAssert.AreEqual(before.Bytes, after.Bytes, role + " picture bytes changed");
        }

        private static List<string> ImageSources(string html)
        {
            return ImageSource.Matches(html ?? String.Empty).Cast<Match>().Select(match => match.Groups[2].Value).ToList();
        }

        private static string SourceOf(string html, Uri uri)
        {
            return ImageSources(html).Single(source => ToUri(source).Equals(uri));
        }

        private static Uri ToUri(string source)
        {
            return new Uri(WebUtility.HtmlDecode(source));
        }

        private static byte[] CreatePng(int width, int height, Color fill)
        {
            using (Bitmap bitmap = CreateBitmap(width, height, fill))
            using (var stream = new MemoryStream())
            {
                bitmap.Save(stream, ImageFormat.Png);
                return stream.ToArray();
            }
        }

        private static Bitmap CreateBitmap(int width, int height, Color fill)
        {
            var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb);
            for (int y = 0; y < height; y++)
                for (int x = 0; x < width; x++)
                    bitmap.SetPixel(x, y, x < 8 && y < 8 ? Marker : fill);
            return bitmap;
        }

        #endregion
    }
}
