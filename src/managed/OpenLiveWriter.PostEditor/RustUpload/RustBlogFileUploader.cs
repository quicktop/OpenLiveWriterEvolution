// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.CoreServices.Progress;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.Localization;

namespace OpenLiveWriter.PostEditor.RustUpload
{
    /// <summary>
    /// FTP-site picture uploads through olw_upload.dll (FTP, explicit FTPS or SFTP), chosen per
    /// account. Same naming and URL mapping as <see cref="FTPBlogFileUploader"/>. If the engine
    /// is missing or a check fails, the upload stops: it never falls back to WinInet / plain FTP.
    /// </summary>
    public class RustBlogFileUploader : BlogFileUploader
    {
        internal const string UploadPathKey = "rust.upload.path";
        internal const string UploadSizeKey = "rust.upload.size";

        /// <summary>Credentials entered at a prompt without saving, for this session only.</summary>
        private static readonly Dictionary<string, KeyValuePair<string, string>> _credentials =
            new Dictionary<string, KeyValuePair<string, string>>(StringComparer.Ordinal);

        internal delegate CredentialsPromptResult CredentialsPrompt(ref string username, ref string password, string server);

        private readonly string _credentialKey;
        private readonly FtpUploaderSettings _ftp;
        private readonly RustUploadSettings _rust;
        private readonly IRustUploadEngine _engine;
        private string _username;
        private string _password;
        private bool _ready;

        public RustBlogFileUploader(string destinationContext, string postContext, IBlogFileUploadSettings settings, string blogId)
            : this(destinationContext, postContext, settings, blogId, null)
        {
        }

        internal RustBlogFileUploader(string destinationContext, string postContext, IBlogFileUploadSettings settings, string blogId, IRustUploadEngine engine)
            : base(destinationContext, postContext, blogId)
        {
            _credentialKey = blogId + "\0" + destinationContext;
            _ftp = new FtpUploaderSettings(settings);
            _rust = new RustUploadSettings(settings);
            _engine = engine;
            Prompt = DefaultPrompt;
        }

        /// <summary>Asks for credentials when none are stored or they were refused.</summary>
        internal CredentialsPrompt Prompt { get; set; }

        /// <summary>Number of engine calls made by this instance (tests: no retries).</summary>
        internal int EngineCalls { get; private set; }

        public static void ClearCachedCredentials()
        {
            lock (_credentials)
                _credentials.Clear();
        }

        private IRustUploadEngine Engine
        {
            get { return _engine ?? NativeRustUploadEngine.Default; }
        }

        public override string FormatUploadFileName(string filename, string conflictToken)
        {
            return FormatFileName(_ftp.FileUploadFormat, filename, conflictToken);
        }

        public override Uri DoUploadWorkBeforePublish(IFileUploadContext uploadContext)
        {
            string localPath = uploadContext.GetContentsLocalFilePath();
            EnsureReady(localPath);

            string previous = uploadContext.Settings.GetString(UploadPathKey, null);
            long? replaceSize = null;
            long size;
            if (previous != null && Int64.TryParse(uploadContext.Settings.GetString(UploadSizeKey, null),
                NumberStyles.None, CultureInfo.InvariantCulture, out size))
            {
                replaceSize = size;
            }

            RustUploadRequest request = NewRequest(RustUploadOp.Put);
            request.Path = previous ?? RemotePath(uploadContext);
            request.File = localPath;
            request.ReplaceSize = replaceSize;
            RustUploadResult result = Run(request);
            if (!result.Ok)
                throw Failure(result, localPath);

            uploadContext.Settings.SetString(UploadPathKey, result.Path);
            uploadContext.Settings.SetString(UploadSizeKey, result.Bytes.ToString(CultureInfo.InvariantCulture));
            string baseUrl = UrlHelper.InsureTrailingSlash(_ftp.UrlMapping);
            return new Uri(UrlHelper.UrlCombine(baseUrl, result.Path));
        }

        /// <summary>The relative remote path, built like the WinInet FTP uploader does.</summary>
        internal static string RemotePath(IFileUploadContext uploadContext)
        {
            string formatted = uploadContext.FormatFileName(uploadContext.PreferredFileName) ?? String.Empty;
            List<string> parts = new List<string>();
            foreach (string part in formatted.Split('/', '\\'))
            {
                // Skip empty, "." and ".." first: GetValidAnsiFileName turns an empty name into a GUID.
                string raw = part.Trim();
                if (raw.Length == 0 || raw == "." || raw == "..")
                    continue;
                string clean = FileHelper.GetValidAnsiFileName(raw);
                if (!String.IsNullOrEmpty(clean) && clean.Trim().Length > 0 && clean != "." && clean != "..")
                    parts.Add(clean);
            }
            if (parts.Count == 0)
                parts.Add(FileHelper.GetValidAnsiFileName(Path.GetFileName(uploadContext.GetContentsLocalFilePath())));
            return String.Join("/", parts.ToArray());
        }

        /// <summary>
        /// Before the first file: verifies TLS / the host key and logs in without writing
        /// (probe), asking again for credentials only when the server refused them.
        /// </summary>
        private void EnsureReady(string localPath)
        {
            if (_ready)
                return;
            if (_rust.Protocol == RustUploadProtocol.Unsupported)
                throw Failure(RustUploadResult.Failed("unsupported"), localPath);

            KeyValuePair<string, string> cached;
            bool haveCached;
            lock (_credentials)
                haveCached = _credentials.TryGetValue(_credentialKey, out cached);
            _username = haveCached ? cached.Key : _ftp.Username;
            _password = haveCached ? cached.Value : _ftp.Password;

            while (true)
            {
                if (String.IsNullOrEmpty(_password))
                    AskForCredentials(localPath);

                RustUploadResult probe = Run(NewRequest(RustUploadOp.Probe));
                if (probe.Ok)
                    break;
                if (probe.Error != "auth")
                    throw Failure(probe, localPath);
                // Refused credentials: nothing was written, so asking again is safe.
                _password = String.Empty;
                lock (_credentials)
                    _credentials.Remove(_credentialKey);
            }
            lock (_credentials)
                _credentials[_credentialKey] = new KeyValuePair<string, string>(_username, _password);
            _ready = true;
        }

        private void AskForCredentials(string localPath)
        {
            string username = _username ?? String.Empty;
            string password = String.Empty;
            CredentialsPromptResult answer = Prompt(ref username, ref password, _ftp.FtpServer);
            if (answer == CredentialsPromptResult.Cancel || answer == CredentialsPromptResult.Abort)
                throw new OperationCancelledException();
            if (answer == CredentialsPromptResult.SaveUsername)
            {
                _ftp.Username = username;
                _ftp.Password = String.Empty;
            }
            else if (answer == CredentialsPromptResult.SaveUsernameAndPassword)
            {
                _ftp.Username = username;
                _ftp.Password = password; // DPAPI-encrypted by FtpUploaderSettings
            }
            _username = username;
            _password = password;
        }

        private static CredentialsPromptResult DefaultPrompt(ref string username, ref string password, string server)
        {
            CredentialsDomain domain = new CredentialsDomain(Res.Get(StringId.FtpLoginDomain), server, null, null);
            return CredentialsHelper.PromptForCredentials(ref username, ref password, domain);
        }

        private RustUploadRequest NewRequest(RustUploadOp op)
        {
            RustUploadProtocol protocol = _rust.Protocol;
            string host;
            int port;
            if (!RustUploadSettings.TryParseServer(_ftp.FtpServer, _rust.Port, protocol, out host, out port))
            {
                host = String.Empty;
                port = 0;
            }
            return new RustUploadRequest
            {
                Op = op,
                Protocol = protocol,
                Host = host,
                Port = port,
                User = _username ?? String.Empty,
                Password = _password ?? String.Empty,
                Root = _ftp.PublishPath ?? String.Empty,
                HostKey = protocol == RustUploadProtocol.Sftp ? _rust.PinnedHostKey(host, port) : String.Empty
            };
        }

        private RustUploadResult Run(RustUploadRequest request)
        {
            EngineCalls++;
            if (String.IsNullOrEmpty(request.Host))
                return RustUploadResult.Failed("invalid");
            return RustUploadClient.Run(Engine, request);
        }

        private static BlogClientFileTransferException Failure(RustUploadResult result, string localPath)
        {
            string message = RustUploadText.Failure(result.Error, result.HostKey, RustUploadText.Chinese);
            string file = String.IsNullOrEmpty(localPath) ? String.Empty : Path.GetFileName(localPath);
            return new BlogClientFileTransferException(
                String.Format(CultureInfo.CurrentCulture, Res.Get(StringId.BCEFileTransferTransferringFile), file),
                result.Error, message);
        }
    }
}
