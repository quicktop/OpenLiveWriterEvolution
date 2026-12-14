// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using Newtonsoft.Json.Linq;
using NUnit.Framework;
using OpenLiveWriter.Api;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.CoreServices.Progress;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.PostEditor;
using OpenLiveWriter.PostEditor.Configuration;
using OpenLiveWriter.PostEditor.Configuration.Settings;
using OpenLiveWriter.PostEditor.RustUpload;

namespace OpenLiveWriter.Tests.PostEditor
{
    /// <summary>
    /// The optional FTP / FTPS / SFTP picture uploader (olw_upload.dll). Offline only: the engine
    /// is a scripted fake, no socket is opened, no registry or DPAPI is touched and no real
    /// account is used. The Rust side has its own loopback tests (src/rust/upload).
    /// </summary>
    [TestFixture]
    public class RustUploadTests
    {
        private const string Server = "ftp.example.invalid";
        private const string Password = "p\"w\\ 密碼 \u0001 loopback-only";
        private string _folder;
        private string _picture;
        private FieldInfo _productNameField;
        private object _originalProductName;
        private readonly List<KeyValuePair<DefaultTraceListener, bool>> _assertUi = new List<KeyValuePair<DefaultTraceListener, bool>>();

        [OneTimeSetUp]
        public void PrepareIsolatedEnvironment()
        {
            // FormatFileName expands {OpenLiveWriter} from ProductName, null unless
            // ApplicationEnvironment.Initialize ran: set only that field, in memory.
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
            RustBlogFileUploader.ClearCachedCredentials();
            _folder = Path.Combine(Path.GetTempPath(), "olw-rust-upload-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_folder);
            _picture = Path.Combine(_folder, "photo.jpg");
            File.WriteAllBytes(_picture, new byte[] { 0xff, 0xd8, 0xff, 1, 2 });
        }

        [TearDown]
        public void TearDown()
        {
            RustBlogFileUploader.ClearCachedCredentials();
            try { Directory.Delete(_folder, true); } catch (IOException) { }
        }

        [Test]
        public void DefaultSettingsKeepTheWinInetUploader()
        {
            using (BlogFileUploader uploader = Create(Settings(null)))
            {
                Assert.That(uploader, Is.TypeOf<FTPBlogFileUploader>());
                Assert.AreEqual("ftp://writer@ftp.example.invalid/www/images", uploader.DestinationContext);
            }
            using (BlogFileUploader uploader = Create(Settings("wininet")))
                Assert.That(uploader, Is.TypeOf<FTPBlogFileUploader>());
        }

        [TestCase("ftp", "ftp://writer@ftp.example.invalid:21/www/images")]
        [TestCase("ftps", "ftps://writer@ftp.example.invalid:21/www/images")]
        [TestCase("SFTP", "sftp://writer@ftp.example.invalid:22/www/images")]
        [TestCase("ftps-implicit", "unsupported://writer@ftp.example.invalid:0/www/images")]
        public void OptionalProtocolsUseTheRustUploaderWithTheirOwnContext(string protocol, string context)
        {
            using (BlogFileUploader uploader = Create(Settings(protocol)))
            {
                Assert.That(uploader, Is.TypeOf<RustBlogFileUploader>());
                Assert.AreEqual(context, uploader.DestinationContext);
            }
        }

        [Test]
        public void SessionCredentialsAreIsolatedByAccountEvenForTheSameServer()
        {
            var engine = new FakeEngine(r => Ok(r, "pics/photo.jpg"));
            int prompts = 0;
            foreach (string account in new[] { "one", "two" })
            {
                var settings = Settings("ftps");
                using (var uploader = new RustBlogFileUploader(RustUploadSettings.DestinationContext(settings),
                    "post", settings, account, engine))
                {
                    uploader.Prompt = Answer(() => prompts++, CredentialsPromptResult.SaveUsername);
                    uploader.DoUploadWorkBeforePublish(new UploadContext(uploader, _picture, new BlogPostSettingsBag()));
                }
            }
            Assert.AreEqual(2, prompts);
        }

        [Test]
        public void RelativeNumericFolderCannotCollideWithAnotherPort()
        {
            var settings = Settings("ftps");
            var transfer = new RustUploadSettings(settings);
            var ftp = new FtpUploaderSettings(settings);
            transfer.Port = 21;
            ftp.PublishPath = "2/www";
            string first = RustUploadSettings.DestinationContext(settings);
            transfer.Port = 212;
            ftp.PublishPath = "/www";
            Assert.AreNotEqual(first, RustUploadSettings.DestinationContext(settings));
        }

        [Test]
        public void PortComesFromTheSettingOrTheServerName()
        {
            TemporaryFileUploadSettings s = Settings("sftp");
            new RustUploadSettings(s).Port = 2222;
            Assert.AreEqual("sftp://writer@ftp.example.invalid:2222/www/images", RustUploadSettings.DestinationContext(s));
            s = Settings("ftps");
            new FtpUploaderSettings(s).FtpServer = "ftp://ftp.example.invalid:990/";
            Assert.AreEqual("ftps://writer@ftp.example.invalid:990/www/images", RustUploadSettings.DestinationContext(s));
        }

        [Test]
        public void UploadVerifiesTheServerFirstThenWritesOnceAndMapsTheUrl()
        {
            FakeEngine engine = new FakeEngine(r => Ok(r, "pics/photo.jpg"));
            BlogPostSettingsBag bag = new BlogPostSettingsBag();
            TemporaryFileUploadSettings settings = Settings("ftps");
            int prompts = 0;
            Uri uri;
            using (RustBlogFileUploader uploader = Rust(settings, engine))
            {
                uploader.Prompt = Answer(() => prompts++, CredentialsPromptResult.SaveUsername);
                uri = uploader.DoUploadWorkBeforePublish(new UploadContext(uploader, _picture, bag));
            }

            Assert.AreEqual("https://cdn.example.invalid/images/pics/photo.jpg", uri.ToString());
            Assert.AreEqual(1, prompts, "no stored password: asked once");
            Assert.AreEqual(2, engine.Requests.Count);
            JObject probe = engine.Requests[0], put = engine.Requests[1];
            Assert.AreEqual("probe", (string)probe["op"]);
            Assert.AreEqual("ftps", (string)probe["protocol"]);
            Assert.AreEqual(Server, (string)probe["host"]);
            Assert.AreEqual(21, (int)probe["port"]);
            Assert.AreEqual("writer", (string)probe["user"]);
            Assert.AreEqual(Password, (string)probe["password"]);
            Assert.AreEqual("/www/images", (string)probe["root"]);
            Assert.IsNull(probe["file"]);
            Assert.IsNull(probe["host_key"], "host keys are only for SFTP");

            Assert.AreEqual("put", (string)put["op"]);
            Assert.AreEqual("pics/photo.jpg", (string)put["path"]);
            Assert.AreEqual(_picture, (string)put["file"]);
            Assert.IsNull(put["replace_size"], "a new attachment never replaces anything");

            Assert.AreEqual("pics/photo.jpg", bag.GetString(RustBlogFileUploader.UploadPathKey, null));
            Assert.AreEqual("5", bag.GetString(RustBlogFileUploader.UploadSizeKey, null));
            Assert.IsTrue(engine.Buffers.All(b => b.All(x => x == 0)), "request bytes (with the password) are wiped");
            Assert.AreEqual(String.Empty, settings.GetValue("Password"), "\"save user name only\" keeps no password");
        }

        [Test]
        public void ReuploadReplacesOnlyWhatThisAttachmentWroteAndFollowsANewName()
        {
            FakeEngine engine = new FakeEngine(r => Ok(r, "pics/photo_1.jpg"));
            BlogPostSettingsBag bag = new BlogPostSettingsBag();
            bag.SetString(RustBlogFileUploader.UploadPathKey, "pics/photo.jpg");
            bag.SetString(RustBlogFileUploader.UploadSizeKey, "4");
            Uri uri;
            using (RustBlogFileUploader uploader = Rust(Settings("ftp"), engine))
            {
                uploader.Prompt = Answer(null, CredentialsPromptResult.SaveUsername);
                uri = uploader.DoUploadWorkBeforePublish(new UploadContext(uploader, _picture, bag));
            }
            JObject put = engine.Requests.Last();
            Assert.AreEqual("pics/photo.jpg", (string)put["path"]);
            Assert.AreEqual(4, (long)put["replace_size"]);
            Assert.AreEqual("https://cdn.example.invalid/images/pics/photo_1.jpg", uri.ToString());
            Assert.AreEqual("pics/photo_1.jpg", bag.GetString(RustBlogFileUploader.UploadPathKey, null));
        }

        [Test]
        public void FailedWriteIsReportedAndNeverResent()
        {
            FakeEngine engine = new FakeEngine(r => (string)r["op"] == "probe"
                ? "{\"ok\":true}"
                : "{\"ok\":false,\"error\":\"write\",\"written\":true,\"cleaned\":true}");
            using (RustBlogFileUploader uploader = Rust(Settings("sftp"), engine))
            {
                uploader.Prompt = Answer(null, CredentialsPromptResult.SaveUsername);
                BlogClientFileTransferException ex = Assert.Throws<BlogClientFileTransferException>(
                    () => uploader.DoUploadWorkBeforePublish(new UploadContext(uploader, _picture, new BlogPostSettingsBag())));
                Assert.That(ex.Message, Does.Not.Contain(Password));
            }
            Assert.AreEqual(1, engine.Requests.Count(r => (string)r["op"] == "put"));
        }

        [TestCase("tls")]
        [TestCase("host_key_unknown")]
        [TestCase("host_key_mismatch")]
        [TestCase("connect")]
        public void FailedServerChecksStopBeforeAnyWrite(string error)
        {
            FakeEngine engine = new FakeEngine(r => "{\"ok\":false,\"error\":\"" + error + "\",\"host_key\":\"SHA256:presented\"}");
            using (RustBlogFileUploader uploader = Rust(Settings("sftp"), engine))
            {
                uploader.Prompt = Answer(null, CredentialsPromptResult.SaveUsername);
                BlogClientFileTransferException ex = Assert.Throws<BlogClientFileTransferException>(
                    () => uploader.DoUploadWorkBeforePublish(new UploadContext(uploader, _picture, new BlogPostSettingsBag())));
                if (error.StartsWith("host_key", StringComparison.Ordinal))
                    Assert.That(ex.Message, Does.Contain("SHA256:presented"));
            }
            Assert.AreEqual(1, engine.Requests.Count);
            Assert.AreEqual("probe", (string)engine.Requests[0]["op"]);
        }

        [Test]
        public void RefusedCredentialsAreAskedAgainBeforeAnythingIsWritten()
        {
            int probes = 0;
            FakeEngine engine = new FakeEngine(r =>
            {
                if ((string)r["op"] == "probe")
                    return ++probes == 1 ? "{\"ok\":false,\"error\":\"auth\"}" : "{\"ok\":true}";
                return Ok(r, "pics/photo.jpg");
            });
            int prompts = 0;
            using (RustBlogFileUploader uploader = Rust(Settings("ftps"), engine))
            {
                uploader.Prompt = Answer(() => prompts++, CredentialsPromptResult.SaveUsername);
                uploader.DoUploadWorkBeforePublish(new UploadContext(uploader, _picture, new BlogPostSettingsBag()));
                // Later files reuse the verified session credentials without probing again.
                uploader.DoUploadWorkBeforePublish(new UploadContext(uploader, _picture, new BlogPostSettingsBag()));
            }
            Assert.AreEqual(2, prompts);
            Assert.AreEqual(new[] { "probe", "probe", "put", "put" }, engine.Requests.Select(r => (string)r["op"]).ToArray());
        }

        [Test]
        public void CancelledPromptCancelsWithoutContactingTheServer()
        {
            FakeEngine engine = new FakeEngine(r => Ok(r, "x.jpg"));
            using (RustBlogFileUploader uploader = Rust(Settings("ftps"), engine))
            {
                uploader.Prompt = Answer(null, CredentialsPromptResult.Cancel);
                Assert.Throws<OperationCancelledException>(
                    () => uploader.DoUploadWorkBeforePublish(new UploadContext(uploader, _picture, new BlogPostSettingsBag())));
            }
            Assert.AreEqual(0, engine.Requests.Count);
        }

        [Test]
        public void UnknownProtocolOrMissingEngineNeverFallsBack()
        {
            FakeEngine engine = new FakeEngine(r => Ok(r, "x.jpg"));
            using (BlogFileUploader created = Create(Settings("ftps-implicit")))
                Assert.That(created, Is.TypeOf<RustBlogFileUploader>());
            using (RustBlogFileUploader uploader = Rust(Settings("ftps-implicit"), engine))
            {
                BlogClientFileTransferException ex = Assert.Throws<BlogClientFileTransferException>(
                    () => uploader.DoUploadWorkBeforePublish(new UploadContext(uploader, _picture, new BlogPostSettingsBag())));
                Assert.That(ex.Message, Does.Contain("(unsupported)"));
            }
            Assert.AreEqual(0, engine.Requests.Count);

            using (RustBlogFileUploader uploader = Rust(Settings("ftps"), new MissingEngine()))
            {
                uploader.Prompt = Answer(null, CredentialsPromptResult.SaveUsername);
                BlogClientFileTransferException ex = Assert.Throws<BlogClientFileTransferException>(
                    () => uploader.DoUploadWorkBeforePublish(new UploadContext(uploader, _picture, new BlogPostSettingsBag())));
                Assert.That(ex.Message, Does.Contain("(missing)"));
            }
        }

        [Test]
        public void EngineDllLoadsOnlyFromAFullyQualifiedLocalPath()
        {
            string error;
            string folder = Path.GetFullPath(_folder);
            Assert.IsNull(NativeRustUploadEngine.TryLoad(Path.Combine(folder, "olw_upload.dll"), out error));
            Assert.AreEqual("missing", error);
            foreach (string path in new[] { "olw_upload.dll", @"bin\olw_upload.dll", @"C:olw_upload.dll", @"\olw_upload.dll",
                @"\\server\share\olw_upload.dll", @"C:\x\..\olw_upload.dll", Path.Combine(folder, "other.dll"), null })
            {
                Assert.IsNull(NativeRustUploadEngine.TryLoad(path, out error), path);
                Assert.AreEqual("load", error, path);
            }
            Assert.AreEqual(NativeRustUploadEngine.DllName, Path.GetFileName(NativeRustUploadEngine.DefaultPath));
            Assert.IsTrue(Path.IsPathRooted(NativeRustUploadEngine.DefaultPath));
        }

        [Test]
        public void SftpHostKeyIsPinnedPerHostAndPortAndSentWithTheRequest()
        {
            TemporaryFileUploadSettings s = Settings("sftp");
            RustUploadSettings rust = new RustUploadSettings(s);
            rust.PinHostKey("FTP.Example.Invalid", 22, "SHA256:trusted");
            Assert.AreEqual("SHA256:trusted", rust.PinnedHostKey(Server, 22));
            Assert.AreEqual(String.Empty, rust.PinnedHostKey(Server, 2222));
            Assert.AreEqual(String.Empty, rust.PinnedHostKey("other.example.invalid", 22));
            Assert.Throws<ArgumentException>(() => rust.PinHostKey(Server, 22, "two words"));

            FakeEngine engine = new FakeEngine(r => Ok(r, "pics/photo.jpg"));
            using (RustBlogFileUploader uploader = Rust(s, engine))
            {
                uploader.Prompt = Answer(null, CredentialsPromptResult.SaveUsername);
                uploader.DoUploadWorkBeforePublish(new UploadContext(uploader, _picture, new BlogPostSettingsBag()));
            }
            Assert.IsTrue(engine.Requests.All(r => (string)r["host_key"] == "SHA256:trusted"));
            Assert.AreEqual(22, (int)engine.Requests[0]["port"]);

            rust.ClearHostKey();
            Assert.AreEqual(String.Empty, rust.PinnedHostKey(Server, 22));
        }

        [Test]
        public void RequestJsonCarriesAnyCharacterExactly()
        {
            string tricky = "q\"b\\s/ \r\n\t\u0000\u001f 中文 \U0001F600 é";
            byte[] json = new RustUploadRequest
            {
                Op = RustUploadOp.Put,
                Protocol = RustUploadProtocol.Sftp,
                Host = Server,
                Port = 22,
                User = "writer",
                Password = tricky,
                Root = "/www",
                Path = "a/b.jpg",
                File = @"C:\x\b.jpg",
                ReplaceSize = 12,
                HostKey = "SHA256:k"
            }.ToUtf8Json();
            JObject o = JObject.Parse(Encoding.UTF8.GetString(json));
            Assert.AreEqual(tricky, (string)o["password"]);
            Assert.AreEqual(@"C:\x\b.jpg", (string)o["file"]);
            Assert.AreEqual(12, (long)o["replace_size"]);
            Assert.AreEqual(new[] { "op", "protocol", "host", "port", "user", "password", "root", "path", "file", "replace_size", "host_key", "timeout_secs" },
                o.Properties().Select(p => p.Name).ToArray());
        }

        [TestCase("ftp.example.invalid", 0, "ftp.example.invalid", 21)]
        [TestCase("ftp://ftp.example.invalid/", 0, "ftp.example.invalid", 21)]
        [TestCase("ftp.example.invalid:2121", 0, "ftp.example.invalid", 2121)]
        [TestCase("ftp.example.invalid:2121", 33, "ftp.example.invalid", 33)]
        [TestCase("[::1]:2121", 0, "::1", 2121)]
        [TestCase("192.0.2.1", 0, "192.0.2.1", 21)]
        public void ServerFieldIsParsed(string server, int port, string host, int expectedPort)
        {
            string h;
            int p;
            Assert.IsTrue(RustUploadSettings.TryParseServer(server, port, RustUploadProtocol.Ftps, out h, out p));
            Assert.AreEqual(host, h);
            Assert.AreEqual(expectedPort, p);
        }

        [TestCase("")]
        [TestCase("user:pw@ftp.example.invalid")]
        [TestCase("bad host")]
        [TestCase("ftp.example.invalid:99999")]
        [TestCase("[::1")]
        public void BadServerFieldsAreRefused(string server)
        {
            string h;
            int p;
            Assert.IsFalse(RustUploadSettings.TryParseServer(server, 0, RustUploadProtocol.Sftp, out h, out p));
        }

        [Test]
        public void EngineResponsesAreParsedDefensively()
        {
            Assert.AreEqual("response", RustUploadResult.Parse("not json").Error);
            Assert.AreEqual("response", RustUploadResult.Parse("{\"ok\":false}").Error);
            RustUploadResult r = RustUploadResult.Parse("{\"ok\":true,\"path\":\"a/b.jpg\",\"bytes\":7,\"replaced\":true,\"future\":1}");
            Assert.IsTrue(r.Ok && r.Replaced);
            Assert.AreEqual("a/b.jpg", r.Path);
            Assert.AreEqual(7, r.Bytes);
        }

        [Test]
        public void RemotePathDropsUnsafeSegments()
        {
            TemporaryFileUploadSettings s = Settings("ftp");
            new FtpUploaderSettings(s).FileUploadFormat = "a/../b//./ /{FileName}";
            using (RustBlogFileUploader uploader = Rust(s, new FakeEngine(r => Ok(r, "x"))))
                Assert.AreEqual("a/b/photo.jpg", RustBlogFileUploader.RemotePath(new UploadContext(uploader, _picture, new BlogPostSettingsBag())));
        }

        [Test]
        public void TextsAreBilingualAndProtocolSettingIsSafe()
        {
            foreach (string code in new[] { "invalid", "local", "connect", "tls", "host_key_unknown", "host_key_mismatch", "auth",
                "path", "exists", "write", "verify", "missing", "load", "unsupported", "response", "engine" })
            {
                string zh = RustUploadText.Failure(code, "SHA256:k", true);
                string en = RustUploadText.Failure(code, "SHA256:k", false);
                Assert.That(zh, Is.Not.Empty.And.Not.EqualTo(en), code);
                Assert.IsFalse(en.Any(c => c >= 0x4e00 && c <= 0x9fff), code);
            }
            foreach (RustUploadProtocol p in Enum.GetValues(typeof(RustUploadProtocol)))
                Assert.AreNotEqual(RustUploadText.ProtocolLabel(p, true), RustUploadText.ProtocolLabel(p, false));
            Assert.AreNotEqual(ImagesPanel.TransferProtocolButtonText(true), ImagesPanel.TransferProtocolButtonText(false));

            TemporaryFileUploadSettings s = Settings(null);
            RustUploadSettings rust = new RustUploadSettings(s);
            Assert.AreEqual(RustUploadProtocol.WinInet, rust.Protocol);
            rust.Protocol = RustUploadProtocol.Sftp;
            Assert.AreEqual("sftp", s.GetValue(RustUploadSettings.ProtocolKey));
            rust.Protocol = RustUploadProtocol.WinInet;
            Assert.AreEqual(String.Empty, s.GetValue(RustUploadSettings.ProtocolKey));
            Assert.Throws<ArgumentOutOfRangeException>(() => rust.Protocol = RustUploadProtocol.Unsupported);
            Assert.AreEqual(RustUploadProtocol.Unsupported, RustUploadSettings.ParseProtocol("ftps-implicit"));
            Assert.IsTrue(new RustUploadSettings(Settings("ftps-implicit")).UsesRustEngine, "unknown choices never fall back to WinInet");
        }

        // ---- helpers ----

        private static TemporaryFileUploadSettings Settings(string protocol)
        {
            TemporaryFileUploadSettings s = new TemporaryFileUploadSettings();
            FtpUploaderSettings ftp = new FtpUploaderSettings(s);
            ftp.FtpServer = Server;
            ftp.PublishPath = "/www/images";
            ftp.UrlMapping = "https://cdn.example.invalid/images";
            ftp.Username = "writer";
            ftp.FileUploadFormat = "pics/{FileName}";
            // The password is never stored here (no DPAPI); the prompt supplies it.
            if (protocol != null)
                s.SetValue(RustUploadSettings.ProtocolKey, protocol);
            return s;
        }

        private static BlogFileUploader Create(TemporaryFileUploadSettings settings)
        {
            return BlogFileUploader.CreateFileUploader(Guid.NewGuid().ToString(), "1", FileUploadSupport.FTP, settings, "post");
        }

        private static RustBlogFileUploader Rust(TemporaryFileUploadSettings settings, IRustUploadEngine engine)
        {
            return new RustBlogFileUploader(RustUploadSettings.DestinationContext(settings), "post", settings, "olw-rust-test-blog", engine);
        }

        private static RustBlogFileUploader.CredentialsPrompt Answer(Action counted, CredentialsPromptResult result)
        {
            return delegate (ref string username, ref string password, string server)
            {
                if (counted != null)
                    counted();
                Assert.AreEqual(Server, server);
                username = "writer";
                password = Password;
                return result;
            };
        }

        private static string Ok(JObject request, string path)
        {
            return (string)request["op"] == "probe"
                ? "{\"ok\":true,\"encrypted\":true}"
                : "{\"ok\":true,\"path\":\"" + path + "\",\"bytes\":5,\"written\":true}";
        }

        private sealed class FakeEngine : IRustUploadEngine
        {
            private readonly Func<JObject, string> _respond;
            public readonly List<JObject> Requests = new List<JObject>();
            public readonly List<byte[]> Buffers = new List<byte[]>();

            public FakeEngine(Func<JObject, string> respond)
            {
                _respond = respond;
            }

            public string Invoke(byte[] request)
            {
                Buffers.Add(request);
                JObject o = JObject.Parse(Encoding.UTF8.GetString(request));
                Requests.Add(o);
                return _respond(o);
            }
        }

        private sealed class MissingEngine : IRustUploadEngine
        {
            public string Invoke(byte[] request)
            {
                throw new RustUploadEngineException("missing");
            }
        }

        private sealed class UploadContext : IFileUploadContext
        {
            private readonly BlogFileUploader _uploader;
            private readonly string _localPath;
            private readonly IProperties _settings;

            public UploadContext(BlogFileUploader uploader, string localPath, IProperties settings)
            {
                _uploader = uploader;
                _localPath = localPath;
                _settings = settings;
            }

            public string BlogId { get { return _uploader.BlogId; } }
            public string PostId { get { return "olw-rust-test-post"; } }
            public string PreferredFileName { get { return Path.GetFileName(_localPath); } }
            public FileUploadRole Role { get { return FileUploadRole.InlineImage; } }
            public Stream GetContents() { return File.OpenRead(_localPath); }
            public string GetContentsLocalFilePath() { return _localPath; }
            public IProperties Settings { get { return _settings; } }
            public bool ForceDirectImageLink { get { return false; } }

            public string FormatFileName(string filename)
            {
                return _uploader.FormatUploadFileName(filename, null);
            }
        }
    }
}
