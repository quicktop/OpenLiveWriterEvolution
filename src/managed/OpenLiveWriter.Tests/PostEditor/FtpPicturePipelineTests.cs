// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using NUnit.Framework;
using OpenLiveWriter.Api;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.CoreServices.HTML;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.Extensibility.ImageEditing;
using OpenLiveWriter.HtmlParser.Parser;
using OpenLiveWriter.PostEditor;
using OpenLiveWriter.PostEditor.PostHtmlEditing.ImageEditing.Decorators;

namespace OpenLiveWriter.Tests.PostEditor
{
    /// <summary>
    /// Drives Writer's own picture publishing code against an ephemeral FTP receiver bound to
    /// 127.0.0.1: WatermarkDecorator stamps a synthetic PNG, FTPBlogFileUploader (WinInet)
    /// uploads it, and HtmlReferenceFixer swaps the local file reference for the mapped URL,
    /// exactly as UpdateWeblogAsyncOperation's LocalFileTransformer does.
    /// Nothing reads stored blog settings, credential prompts, the clipboard or the network
    /// beyond loopback; the FTP account below exists only inside this fixture.
    /// </summary>
    [TestFixture]
    public class FtpPicturePipelineTests
    {
        private const string FtpUser = "olw-loopback";
        private const string FtpPassword = "loopback-only-not-a-real-secret";
        private const string PublishPath = "/pub";
        private const string UrlMapping = "http://olw-ftp-test.invalid/media";
        private const string UploadPathKey = "upload.path"; // FTPBlogFileUploader.UPLOAD_PATH
        private static readonly Color BaseColor = Color.FromArgb(255, 20, 90, 200);

        private string _root;
        private string _postContext;
        private string _destinationContext;
        private LoopbackFtpServer _server;

        private FieldInfo _productNameField;
        private object _originalProductName;
        private readonly List<KeyValuePair<DefaultTraceListener, bool>> _assertUi = new List<KeyValuePair<DefaultTraceListener, bool>>();

        [OneTimeSetUp]
        public void PrepareIsolatedEnvironment()
        {
            // BlogFileUploader.FormatFileName always expands {OpenLiveWriter} from ProductName,
            // which stays null unless ApplicationEnvironment.Initialize ran. Set only that field,
            // in memory, so no UserData folder, registry root or log file is created.
            _productNameField = typeof(ApplicationEnvironment).GetField("_productName", BindingFlags.NonPublic | BindingFlags.Static);
            Assert.That(_productNameField, Is.Not.Null, "ApplicationEnvironment._productName not found");
            _originalProductName = _productNameField.GetValue(null);
            if (_originalProductName == null)
                _productNameField.SetValue(null, "OpenLiveWriterTest");

            // A Debug.Fail on an unexpected path must fail the test, never open a modal dialog.
            foreach (TraceListener listener in Trace.Listeners)
            {
                DefaultTraceListener defaultListener = listener as DefaultTraceListener;
                if (defaultListener != null)
                {
                    _assertUi.Add(new KeyValuePair<DefaultTraceListener, bool>(defaultListener, defaultListener.AssertUiEnabled));
                    defaultListener.AssertUiEnabled = false;
                }
            }
        }

        [OneTimeTearDown]
        public void RestoreEnvironment()
        {
            if (_productNameField != null)
                _productNameField.SetValue(null, _originalProductName);
            foreach (KeyValuePair<DefaultTraceListener, bool> entry in _assertUi)
                entry.Key.AssertUiEnabled = entry.Value;
            _assertUi.Clear();
        }

        [SetUp]
        public void SetUp()
        {
            _root = Path.Combine(Path.GetTempPath(), "WriterFtpPipeline-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_root);
            _server = new LoopbackFtpServer(FtpUser, FtpPassword, PublishPath);
            _postContext = "olwftp_" + Guid.NewGuid().ToString("N").Substring(0, 10);
            _destinationContext = string.Format(CultureInfo.InvariantCulture, "ftp://{0}@127.0.0.1:{1}{2}", FtpUser, _server.Port, PublishPath);
        }

        [TearDown]
        public void TearDown()
        {
            ForgetCachedCredentials(_destinationContext);
            if (_server != null)
            {
                _server.Dispose();
                _server = null;
            }
            try
            {
                if (Directory.Exists(_root))
                    Directory.Delete(_root, true);
            }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException)
            {
                // GDI+ can hold a file handle briefly; temp cleanup is best effort
            }
        }

        #region Watermark only

        [Test]
        public void WatermarkStampsSyntheticPngWithoutResizing()
        {
            string source = WriteSyntheticPng("source.png", 64, 48);
            string stamped = Path.Combine(_root, "stamped.png");
            ApplyWatermark(source, stamped, "OLW");

            using (Bitmap before = new Bitmap(source))
            using (Bitmap after = new Bitmap(stamped))
            {
                Assert.That(after.Size, Is.EqualTo(before.Size));
                Assert.That(CountChangedPixels(before, BaseColor), Is.EqualTo(0), "synthetic source must be a solid fill");
                Assert.That(CountChangedPixels(after, BaseColor), Is.GreaterThan(10), "watermark text left no visible pixels");
                Assert.That(CountChangedPixels(after, BaseColor, new Rectangle(32, 30, 32, 18)), Is.EqualTo(0),
                    "a top-left watermark must not reach the bottom-right corner");
            }
        }

        [Test]
        public void WatermarkWithEmptyTextLeavesImageUntouched()
        {
            using (Bitmap image = new Bitmap(16, 16, PixelFormat.Format32bppArgb))
            {
                DecoratorContext context = new DecoratorContext(image, WatermarkSettings(string.Empty));
                new WatermarkDecorator().Decorate(context);
                Assert.That(context.Image, Is.SameAs(image));
            }
        }

        #endregion

        #region Watermark + FTP + URL replacement

        [Test]
        public void PublishUploadsWatermarkedPngAndRewritesReference()
        {
            string photo = StampedPhoto("photo.png", "OLW");
            byte[] localBytes = File.ReadAllBytes(photo);
            string html = PostHtml(photo);
            Dictionary<string, IProperties> uploadSettings = NewSettingsMap();

            string published = Publish(html, uploadSettings);

            string remotePath = PublishPath + "/" + _postContext + "/photo.png";
            string expectedUrl = UrlMapping + "/" + _postContext + "/photo.png";

            byte[] received;
            Assert.That(_server.TryGetFile(remotePath, out received), Is.True, "no STOR reached " + remotePath + Environment.NewLine + _server.Transcript);
            Assert.That(received, Is.EqualTo(localBytes), "uploaded bytes differ from the watermarked local file");
            Assert.That(received.Take(8).ToArray(), Is.EqualTo(new byte[] { 0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A }), "not a PNG");
            using (MemoryStream stream = new MemoryStream(received))
            using (Bitmap remote = new Bitmap(stream))
            {
                Assert.That(remote.Size, Is.EqualTo(new Size(64, 48)));
                Assert.That(CountChangedPixels(remote, BaseColor), Is.GreaterThan(10), "watermark missing from uploaded PNG");
            }

            Assert.That(published, Does.Contain(expectedUrl));
            Assert.That(published, Does.Not.Contain("file:"), "a local file reference survived publishing");
            Assert.That(published, Does.Contain("https://example.invalid/keep"), "a non-file link was rewritten");
            Assert.That(uploadSettings[photo].GetString(UploadPathKey, null), Is.EqualTo(_postContext + "/photo.png"));
            Assert.That(_server.FileNamesIn(PublishPath + "/" + _postContext), Is.EquivalentTo(new[] { "photo.png" }));
            Assert.That(_server.Transcript, Does.Not.Contain(FtpPassword), "transcript must mask PASS");
        }

        [Test]
        public void RepublishOverwritesTheSameRemoteFileAndUrl()
        {
            string photo = StampedPhoto("photo.png", "V1");
            string html = PostHtml(photo);
            Dictionary<string, IProperties> uploadSettings = NewSettingsMap();

            string first = Publish(html, uploadSettings);

            // edit the picture (new watermark) and publish again with the persisted upload info
            ApplyWatermark(WriteSyntheticPng("photo-source-v2.png", 64, 48), photo, "VERSION 2");
            byte[] secondBytes = File.ReadAllBytes(photo);
            string second = Publish(html, uploadSettings);

            string remotePath = PublishPath + "/" + _postContext + "/photo.png";
            string expectedUrl = UrlMapping + "/" + _postContext + "/photo.png";
            byte[] received;
            Assert.That(_server.TryGetFile(remotePath, out received), Is.True, _server.Transcript);
            Assert.That(received, Is.EqualTo(secondBytes), "republish did not replace the remote picture");
            Assert.That(_server.StoreCount(remotePath), Is.EqualTo(2), _server.Transcript);
            Assert.That(_server.FileNamesIn(PublishPath + "/" + _postContext), Is.EquivalentTo(new[] { "photo.png" }), "republish created a duplicate");
            Assert.That(first, Does.Contain(expectedUrl));
            Assert.That(second, Does.Contain(expectedUrl));
        }

        [Test]
        public void ExistingRemoteFileIsKeptAndUploadGetsUniqueName()
        {
            byte[] foreign = Encoding.ASCII.GetBytes("someone else's picture");
            string folder = PublishPath + "/" + _postContext;
            _server.Seed(folder + "/photo.png", foreign);

            string photo = StampedPhoto("photo.png", "OLW");
            byte[] localBytes = File.ReadAllBytes(photo);
            Dictionary<string, IProperties> uploadSettings = NewSettingsMap();

            string published = Publish(PostHtml(photo), uploadSettings);

            byte[] kept;
            byte[] received;
            Assert.That(_server.TryGetFile(folder + "/photo.png", out kept), Is.True);
            Assert.That(kept, Is.EqualTo(foreign), "an existing remote file was overwritten");
            Assert.That(_server.TryGetFile(folder + "/photo_1.png", out received), Is.True,
                "expected a _1 suffix after LIST; transcript:" + Environment.NewLine + _server.Transcript);
            Assert.That(received, Is.EqualTo(localBytes));
            Assert.That(published, Does.Contain(UrlMapping + "/" + _postContext + "/photo_1.png"));
            Assert.That(uploadSettings[photo].GetString(UploadPathKey, null), Is.EqualTo(_postContext + "/photo_1.png"));
        }

        #endregion

        #region Pipeline helpers

        private string Publish(string html, Dictionary<string, IProperties> uploadSettings)
        {
            using (FTPBlogFileUploader uploader = CreateUploader())
            {
                uploader.Connect();
                // Mirrors BlogPostReferenceFixer.LocalFileTransformer: each local reference is
                // uploaded and replaced with UrlHelper.SafeToAbsoluteUri(uploadUri).
                return HtmlReferenceFixer.FixLocalFileReferences(html, delegate (BeginTag tag, string reference)
                {
                    string localPath = new Uri(reference).LocalPath;
                    IProperties settings;
                    if (!uploadSettings.TryGetValue(localPath, out settings))
                    {
                        settings = new BlogPostSettingsBag();
                        uploadSettings[localPath] = settings;
                    }
                    Uri uploadUri = uploader.DoUploadWorkBeforePublish(new TestUploadContext(uploader, localPath, settings));
                    return UrlHelper.SafeToAbsoluteUri(uploadUri);
                });
            }
        }

        private FTPBlogFileUploader CreateUploader()
        {
            FtpUploaderSettings ftp = new FtpUploaderSettings(new MemoryUploadSettings());
            ftp.FtpServer = "127.0.0.1:" + _server.Port.ToString(CultureInfo.InvariantCulture);
            ftp.PublishPath = PublishPath;
            ftp.UrlMapping = UrlMapping;
            ftp.Username = FtpUser;
            // FtpUploaderSettings.Password goes through CryptHelper, which needs an initialized
            // ApplicationEnvironment; a failure there leaves the password empty and would open the
            // credential prompt. Instead seed the uploader's in-process cache of validated
            // credentials, which ConnectForUpload consults first (same path as a second publish).
            CredentialCache()[_destinationContext] = Activator.CreateInstance(
                typeof(FTPBlogFileUploader).GetNestedType("FtpCredentials", BindingFlags.NonPublic),
                BindingFlags.Instance | BindingFlags.Public | BindingFlags.NonPublic, null,
                new object[] { _destinationContext, FtpUser, FtpPassword }, CultureInfo.InvariantCulture);
            return new FTPBlogFileUploader(_destinationContext, _postContext, ftp, "olw-ftp-test-blog");
        }

        private static Hashtable CredentialCache()
        {
            FieldInfo field = typeof(FTPBlogFileUploader).GetField("_credentials", BindingFlags.NonPublic | BindingFlags.Static);
            Hashtable cache = field == null ? null : field.GetValue(null) as Hashtable;
            Assert.That(cache, Is.Not.Null, "FTPBlogFileUploader._credentials not found");
            return cache;
        }

        private static void ForgetCachedCredentials(string destinationContext)
        {
            // FTPBlogFileUploader.ClearCachedCredentials goes through BlogSettings (registry), so
            // drop this fixture's entry from the process-wide cache directly.
            if (destinationContext != null)
                CredentialCache().Remove(destinationContext);
        }

        private static Dictionary<string, IProperties> NewSettingsMap()
        {
            return new Dictionary<string, IProperties>(StringComparer.OrdinalIgnoreCase);
        }

        private static string PostHtml(string localPicture)
        {
            return "<p><img src=\"" + UrlHelper.CreateUrlFromPath(localPicture) + "\" alt=\"pic\" width=\"64\" height=\"48\"></p>"
                + "<p><a href=\"https://example.invalid/keep\">keep</a></p>";
        }

        private string StampedPhoto(string fileName, string text)
        {
            string source = WriteSyntheticPng(Path.GetFileNameWithoutExtension(fileName) + "-source.png", 64, 48);
            string target = Path.Combine(_root, fileName);
            ApplyWatermark(source, target, text);
            return target;
        }

        private string WriteSyntheticPng(string fileName, int width, int height)
        {
            string path = Path.Combine(_root, fileName);
            using (Bitmap bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(bitmap))
                    g.Clear(BaseColor);
                bitmap.Save(path, ImageFormat.Png);
            }
            return path;
        }

        private static void ApplyWatermark(string sourcePath, string targetPath, string text)
        {
            Bitmap working;
            using (Bitmap loaded = new Bitmap(sourcePath))
                working = new Bitmap(loaded); // detach from the source file handle

            DecoratorContext context = new DecoratorContext(working, WatermarkSettings(text));
            new WatermarkDecorator().Decorate(context);
            try
            {
                context.Image.Save(targetPath, ImageFormat.Png);
            }
            finally
            {
                if (!ReferenceEquals(context.Image, working))
                    context.Image.Dispose();
                working.Dispose();
            }
        }

        private static IProperties WatermarkSettings(string text)
        {
            // keys of WatermarkDecorator.WatermarkDecoratorSettings; FontFamily is explicit so the
            // localized default (Res) is not consulted
            BlogPostSettingsBag settings = new BlogPostSettingsBag();
            settings.SetString("Text", text);
            settings.SetInt("Position", 0); // TopLeft
            settings.SetString("FontFamily", "Arial");
            settings.SetInt("FontSize", 14);
            return settings;
        }

        private static int CountChangedPixels(Bitmap bitmap, Color expected)
        {
            return CountChangedPixels(bitmap, expected, new Rectangle(0, 0, bitmap.Width, bitmap.Height));
        }

        private static int CountChangedPixels(Bitmap bitmap, Color expected, Rectangle region)
        {
            int changed = 0;
            for (int y = region.Top; y < region.Bottom && y < bitmap.Height; y++)
            {
                for (int x = region.Left; x < region.Right && x < bitmap.Width; x++)
                {
                    Color c = bitmap.GetPixel(x, y);
                    if (Math.Abs(c.R - expected.R) + Math.Abs(c.G - expected.G) + Math.Abs(c.B - expected.B) > 24)
                        changed++;
                }
            }
            return changed;
        }

        #endregion

        #region Test doubles

        private sealed class MemoryUploadSettings : IBlogFileUploadSettings
        {
            private readonly Dictionary<string, string> _values = new Dictionary<string, string>(StringComparer.Ordinal);

            public string GetValue(string name)
            {
                string value;
                return _values.TryGetValue(name, out value) ? value : null;
            }

            public void SetValue(string name, string value)
            {
                _values[name] = value;
            }

            public string[] Names
            {
                get { return _values.Keys.ToArray(); }
            }
        }

        /// <summary>Same contract as UpdateWeblogAsyncOperation's FileUploadContext for a first-version file.</summary>
        private sealed class TestUploadContext : IFileUploadContext
        {
            private readonly BlogFileUploader _uploader;
            private readonly string _localPath;
            private readonly IProperties _settings;

            public TestUploadContext(BlogFileUploader uploader, string localPath, IProperties settings)
            {
                _uploader = uploader;
                _localPath = localPath;
                _settings = settings;
            }

            public string BlogId { get { return _uploader.BlogId; } }
            public string PostId { get { return "olw-ftp-test-post"; } }
            public string PreferredFileName { get { return Path.GetFileName(_localPath); } }
            public FileUploadRole Role { get { return FileUploadRole.InlineImage; } }
            public Stream GetContents() { return File.OpenRead(_localPath); }
            public string GetContentsLocalFilePath() { return _localPath; }
            public IProperties Settings { get { return _settings; } }
            public bool ForceDirectImageLink { get { return false; } }

            public string FormatFileName(string filename)
            {
                // FileNameUniqueToken "0" (first version) maps to a null conflict token
                return _uploader.FormatUploadFileName(filename, null);
            }
        }

        private sealed class DecoratorContext : ImageDecoratorContext
        {
            public DecoratorContext(Bitmap image, IProperties settings)
            {
                Image = image;
                Settings = settings;
            }

            public Bitmap Image { get; set; }
            public ImageBorderMargin BorderMargin { get; set; }
            public IProperties Settings { get; private set; }
            public IEditorOptions EditorOptions { get { return null; } }
            public ImageEmbedType ImageEmbedType { get { return ImageEmbedType.Embedded; } }
            public mshtml.IHTMLElement ImgElement { get { return null; } }
            public ImageDecoratorInvocationSource InvocationSource { get { return ImageDecoratorInvocationSource.InitialInsert; } }
            public RotateFlipType ImageRotation { get { return RotateFlipType.RotateNoneFlipNone; } }
            public Uri SourceImageUri { get { return null; } }
            public float? EnforcedAspectRatio { get { return null; } }
        }

        /// <summary>
        /// Minimal in-memory FTP receiver on 127.0.0.1 (random port). Supports what WinInet's
        /// FTP client issues for Writer's uploads: USER/PASS, PWD, CWD, MKD, TYPE, PASV/EPSV,
        /// PORT/EPRT (loopback only), STOR, LIST/NLST, plus a few harmless extras.
        /// </summary>
        private sealed class LoopbackFtpServer : IDisposable
        {
            private readonly string _user;
            private readonly string _password;
            private readonly TcpListener _listener;
            private readonly Thread _acceptThread;
            private readonly object _sync = new object();
            private readonly HashSet<string> _directories = new HashSet<string>(StringComparer.Ordinal) { "/" };
            private readonly Dictionary<string, byte[]> _files = new Dictionary<string, byte[]>(StringComparer.Ordinal);
            private readonly Dictionary<string, int> _stores = new Dictionary<string, int>(StringComparer.Ordinal);
            private readonly StringBuilder _transcript = new StringBuilder();
            private readonly List<TcpClient> _sessions = new List<TcpClient>();
            private readonly List<Thread> _sessionThreads = new List<Thread>();
            private volatile bool _stopping;

            public LoopbackFtpServer(string user, string password, params string[] directories)
            {
                _user = user;
                _password = password;
                foreach (string directory in directories)
                    AddDirectoryWithParents(Normalize(directory));

                _listener = new TcpListener(IPAddress.Loopback, 0);
                _listener.Start();
                Port = ((IPEndPoint)_listener.LocalEndpoint).Port;
                _acceptThread = new Thread(AcceptLoop) { IsBackground = true, Name = "LoopbackFtpServer.Accept" };
                _acceptThread.Start();
            }

            public int Port { get; private set; }

            public string Transcript
            {
                get { lock (_sync) return _transcript.ToString(); }
            }

            public bool TryGetFile(string path, out byte[] contents)
            {
                lock (_sync)
                    return _files.TryGetValue(Normalize(path), out contents);
            }

            public int StoreCount(string path)
            {
                int count;
                lock (_sync)
                    return _stores.TryGetValue(Normalize(path), out count) ? count : 0;
            }

            public string[] FileNamesIn(string directory)
            {
                string dir = Normalize(directory);
                lock (_sync)
                    return _files.Keys.Where(f => Parent(f) == dir).Select(Leaf).ToArray();
            }

            public void Seed(string path, byte[] contents)
            {
                string target = Normalize(path);
                lock (_sync)
                {
                    AddDirectoryWithParents(Parent(target));
                    _files[target] = contents;
                }
            }

            public void Dispose()
            {
                _stopping = true;
                try { _listener.Stop(); } catch (SocketException) { }
                lock (_sync)
                {
                    foreach (TcpClient session in _sessions)
                    {
                        try { session.Close(); } catch (Exception) { }
                    }
                }
                _acceptThread.Join(2000);
                Thread[] threads;
                lock (_sync) threads = _sessionThreads.ToArray();
                foreach (Thread thread in threads)
                    thread.Join(2000);
            }

            private void AcceptLoop()
            {
                while (!_stopping)
                {
                    TcpClient client;
                    try
                    {
                        client = _listener.AcceptTcpClient();
                    }
                    catch (SocketException) { return; }
                    catch (ObjectDisposedException) { return; }
                    catch (InvalidOperationException) { return; }

                    Thread thread = new Thread(() => Serve(client)) { IsBackground = true, Name = "LoopbackFtpServer.Session" };
                    lock (_sync)
                    {
                        _sessions.Add(client);
                        _sessionThreads.Add(thread);
                    }
                    thread.Start();
                }
            }

            private void Serve(TcpClient client)
            {
                Session session = new Session();
                try
                {
                    using (client)
                    {
                        client.ReceiveTimeout = 30000;
                        client.SendTimeout = 30000;
                        NetworkStream stream = client.GetStream();
                        StreamReader reader = new StreamReader(stream, new UTF8Encoding(false));
                        Reply(stream, "220 OLW loopback FTP ready");

                        string line;
                        while (!_stopping && (line = reader.ReadLine()) != null)
                        {
                            int space = line.IndexOf(' ');
                            string verb = (space < 0 ? line : line.Substring(0, space)).ToUpperInvariant();
                            string argument = space < 0 ? string.Empty : line.Substring(space + 1).Trim();
                            Log("> " + (verb == "PASS" ? "PASS ****" : line));
                            if (!Handle(stream, session, verb, argument))
                                break;
                        }
                    }
                }
                catch (IOException) { }
                catch (SocketException) { }
                catch (ObjectDisposedException) { }
                finally
                {
                    session.ClosePassive();
                }
            }

            private bool Handle(NetworkStream control, Session session, string verb, string argument)
            {
                switch (verb)
                {
                    case "USER":
                        session.User = argument;
                        session.LoggedIn = false;
                        Reply(control, "331 Password required");
                        return true;
                    case "PASS":
                        session.LoggedIn = session.User == _user && argument == _password;
                        Reply(control, session.LoggedIn ? "230 Logged in" : "530 Login incorrect");
                        return true;
                    case "QUIT":
                        Reply(control, "221 Bye");
                        return false;
                    case "NOOP":
                    case "OPTS":
                    case "MODE":
                    case "STRU":
                    case "ALLO":
                        Reply(control, "200 OK");
                        return true;
                    case "SYST":
                        Reply(control, "215 UNIX Type: L8");
                        return true;
                    case "FEAT":
                        Reply(control, "211 No features");
                        return true;
                }

                if (!session.LoggedIn)
                {
                    Reply(control, "530 Not logged in");
                    return true;
                }

                switch (verb)
                {
                    case "PWD":
                    case "XPWD":
                        Reply(control, "257 \"" + session.Cwd + "\" is the current directory");
                        break;
                    case "CWD":
                    case "XCWD":
                        {
                            string target = Resolve(session.Cwd, argument);
                            if (DirectoryExists(target))
                            {
                                session.Cwd = target;
                                Reply(control, "250 Directory changed");
                            }
                            else
                            {
                                Reply(control, "550 No such directory");
                            }
                            break;
                        }
                    case "CDUP":
                    case "XCUP":
                        session.Cwd = Parent(session.Cwd);
                        Reply(control, "250 Directory changed");
                        break;
                    case "MKD":
                    case "XMKD":
                        {
                            string target = Resolve(session.Cwd, argument);
                            bool created = false;
                            lock (_sync)
                            {
                                if (!_directories.Contains(target) && !_files.ContainsKey(target) && _directories.Contains(Parent(target)))
                                {
                                    _directories.Add(target);
                                    created = true;
                                }
                            }
                            Reply(control, created ? "257 \"" + target + "\" created" : "550 Cannot create directory");
                            break;
                        }
                    case "TYPE":
                        Reply(control, "200 Type set to " + argument);
                        break;
                    case "PASV":
                        {
                            int port = session.OpenPassive();
                            Reply(control, string.Format(CultureInfo.InvariantCulture, "227 Entering Passive Mode (127,0,0,1,{0},{1})", port / 256, port % 256));
                            break;
                        }
                    case "EPSV":
                        Reply(control, string.Format(CultureInfo.InvariantCulture, "229 Entering Extended Passive Mode (|||{0}|)", session.OpenPassive()));
                        break;
                    case "PORT":
                        Reply(control, session.SetActive(ParsePort(argument)) ? "200 PORT command successful" : "501 Only loopback data connections are allowed");
                        break;
                    case "EPRT":
                        Reply(control, session.SetActive(ParseEprt(argument)) ? "200 EPRT command successful" : "501 Only loopback data connections are allowed");
                        break;
                    case "STOR":
                        Store(control, session, Resolve(session.Cwd, argument));
                        break;
                    case "RETR":
                        Retrieve(control, session, Resolve(session.Cwd, argument));
                        break;
                    case "LIST":
                    case "NLST":
                        SendListing(control, session, argument, verb == "NLST");
                        break;
                    case "SIZE":
                        {
                            byte[] contents;
                            if (TryGetFile(Resolve(session.Cwd, argument), out contents))
                                Reply(control, "213 " + contents.Length.ToString(CultureInfo.InvariantCulture));
                            else
                                Reply(control, "550 No such file");
                            break;
                        }
                    case "ABOR":
                        Reply(control, "226 Nothing to abort");
                        break;
                    default:
                        Reply(control, "502 Command not implemented");
                        break;
                }
                return true;
            }

            private void Store(NetworkStream control, Session session, string target)
            {
                if (!DirectoryExists(Parent(target)) || DirectoryExists(target))
                {
                    Reply(control, "553 Invalid target");
                    return;
                }
                Reply(control, "150 Opening data connection");
                using (TcpClient data = session.OpenData())
                {
                    if (data == null)
                    {
                        Reply(control, "425 Cannot open data connection");
                        return;
                    }
                    MemoryStream buffer = new MemoryStream();
                    data.GetStream().CopyTo(buffer);
                    lock (_sync)
                    {
                        _files[target] = buffer.ToArray();
                        int count;
                        _stores[target] = (_stores.TryGetValue(target, out count) ? count : 0) + 1;
                    }
                    Log("  stored " + target + " (" + buffer.Length.ToString(CultureInfo.InvariantCulture) + " bytes)");
                }
                Reply(control, "226 Transfer complete");
            }

            private void Retrieve(NetworkStream control, Session session, string target)
            {
                byte[] contents;
                if (!TryGetFile(target, out contents))
                {
                    Reply(control, "550 No such file");
                    return;
                }
                Reply(control, "150 Opening data connection");
                using (TcpClient data = session.OpenData())
                {
                    if (data == null)
                    {
                        Reply(control, "425 Cannot open data connection");
                        return;
                    }
                    data.GetStream().Write(contents, 0, contents.Length);
                }
                Reply(control, "226 Transfer complete");
            }

            private void SendListing(NetworkStream control, Session session, string argument, bool namesOnly)
            {
                string pattern = string.Join(" ", argument.Split(' ').Where(t => t.Length > 0 && !t.StartsWith("-", StringComparison.Ordinal)));
                string directory = session.Cwd;
                string mask = null;
                if (pattern.Length > 0)
                {
                    string target = Resolve(session.Cwd, pattern);
                    if (DirectoryExists(target))
                    {
                        directory = target;
                    }
                    else
                    {
                        directory = Parent(target);
                        mask = Leaf(target);
                    }
                }
                Regex filter = mask == null || mask == "*" || mask == "*.*"
                    ? null
                    : new Regex("^" + Regex.Escape(mask).Replace("\\*", ".*").Replace("\\?", ".") + "$", RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

                StringBuilder listing = new StringBuilder();
                lock (_sync)
                {
                    foreach (string dir in _directories.Where(d => d != "/" && d != directory && Parent(d) == directory).OrderBy(d => d, StringComparer.Ordinal))
                        AppendEntry(listing, Leaf(dir), true, 0, filter, namesOnly);
                    foreach (KeyValuePair<string, byte[]> file in _files.Where(f => Parent(f.Key) == directory).OrderBy(f => f.Key, StringComparer.Ordinal))
                        AppendEntry(listing, Leaf(file.Key), false, file.Value.Length, filter, namesOnly);
                }

                Reply(control, "150 Opening data connection for listing");
                using (TcpClient data = session.OpenData())
                {
                    if (data == null)
                    {
                        Reply(control, "425 Cannot open data connection");
                        return;
                    }
                    byte[] bytes = Encoding.ASCII.GetBytes(listing.ToString());
                    data.GetStream().Write(bytes, 0, bytes.Length);
                }
                Log("  listed " + directory + (mask == null ? string.Empty : " [" + mask + "]") + ": " + listing.ToString().Replace("\r\n", " | "));
                Reply(control, "226 Transfer complete");
            }

            private static void AppendEntry(StringBuilder listing, string name, bool isDirectory, long size, Regex filter, bool namesOnly)
            {
                if (filter != null && !filter.IsMatch(name))
                    return;
                if (namesOnly)
                    listing.Append(name).Append("\r\n");
                else
                    listing.AppendFormat(CultureInfo.InvariantCulture, "{0} 1 owner group {1,12} Jan 01  2026 {2}\r\n",
                        isDirectory ? "drwxr-xr-x" : "-rw-r--r--", size, name);
            }

            private bool DirectoryExists(string path)
            {
                lock (_sync)
                    return _directories.Contains(path);
            }

            private void AddDirectoryWithParents(string path)
            {
                lock (_sync)
                {
                    for (string current = path; current != "/"; current = Parent(current))
                        _directories.Add(current);
                }
            }

            private void Reply(NetworkStream control, string text)
            {
                Log("< " + text);
                byte[] bytes = Encoding.ASCII.GetBytes(text + "\r\n");
                control.Write(bytes, 0, bytes.Length);
                control.Flush();
            }

            private void Log(string text)
            {
                lock (_sync)
                    _transcript.AppendLine(text);
            }

            private static IPEndPoint ParsePort(string argument)
            {
                string[] parts = argument.Split(',');
                if (parts.Length != 6)
                    return null;
                byte[] values = new byte[6];
                for (int i = 0; i < 6; i++)
                {
                    if (!byte.TryParse(parts[i].Trim(), NumberStyles.Integer, CultureInfo.InvariantCulture, out values[i]))
                        return null;
                }
                return new IPEndPoint(new IPAddress(new[] { values[0], values[1], values[2], values[3] }), values[4] * 256 + values[5]);
            }

            private static IPEndPoint ParseEprt(string argument)
            {
                if (argument.Length < 2)
                    return null;
                string[] parts = argument.Split(argument[0]);
                IPAddress address;
                int port;
                if (parts.Length < 4 || !IPAddress.TryParse(parts[2], out address) || !int.TryParse(parts[3], NumberStyles.Integer, CultureInfo.InvariantCulture, out port))
                    return null;
                return new IPEndPoint(address, port);
            }

            private static string Resolve(string cwd, string argument)
            {
                if (string.IsNullOrEmpty(argument))
                    return cwd;
                string combined = argument.StartsWith("/", StringComparison.Ordinal) ? argument : cwd.TrimEnd('/') + "/" + argument;
                return Normalize(combined);
            }

            private static string Normalize(string path)
            {
                List<string> segments = new List<string>();
                foreach (string segment in path.Replace('\\', '/').Split('/'))
                {
                    if (segment.Length == 0 || segment == ".")
                        continue;
                    if (segment == "..")
                    {
                        if (segments.Count > 0)
                            segments.RemoveAt(segments.Count - 1);
                        continue;
                    }
                    segments.Add(segment);
                }
                return "/" + string.Join("/", segments);
            }

            private static string Parent(string path)
            {
                int index = path.LastIndexOf('/');
                return index <= 0 ? "/" : path.Substring(0, index);
            }

            private static string Leaf(string path)
            {
                return path.Substring(path.LastIndexOf('/') + 1);
            }

            private sealed class Session
            {
                private TcpListener _passive;
                private IPEndPoint _active;

                public string User;
                public bool LoggedIn;
                public string Cwd = "/";

                public int OpenPassive()
                {
                    ClosePassive();
                    _active = null;
                    _passive = new TcpListener(IPAddress.Loopback, 0);
                    _passive.Start();
                    return ((IPEndPoint)_passive.LocalEndpoint).Port;
                }

                public bool SetActive(IPEndPoint endpoint)
                {
                    if (endpoint == null || !IPAddress.IsLoopback(endpoint.Address))
                        return false;
                    ClosePassive();
                    _active = endpoint;
                    return true;
                }

                public TcpClient OpenData()
                {
                    TcpClient data = null;
                    if (_passive != null)
                    {
                        if (_passive.Server.Poll(15 * 1000 * 1000, SelectMode.SelectRead))
                            data = _passive.AcceptTcpClient();
                        ClosePassive();
                    }
                    else if (_active != null)
                    {
                        data = new TcpClient(AddressFamily.InterNetwork);
                        data.Connect(_active);
                        _active = null;
                    }
                    if (data != null)
                    {
                        data.ReceiveTimeout = 30000;
                        data.SendTimeout = 30000;
                    }
                    return data;
                }

                public void ClosePassive()
                {
                    if (_passive != null)
                    {
                        try { _passive.Stop(); } catch (SocketException) { }
                        _passive = null;
                    }
                }
            }
        }

        #endregion
    }
}
