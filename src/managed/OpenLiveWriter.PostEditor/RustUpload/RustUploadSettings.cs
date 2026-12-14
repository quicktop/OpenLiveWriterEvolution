// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Globalization;
using OpenLiveWriter.BlogClient;

namespace OpenLiveWriter.PostEditor.RustUpload
{
    /// <summary>How FTP-site pictures are transferred.</summary>
    public enum RustUploadProtocol
    {
        /// <summary>The original WinInet FTP uploader. The default; nothing changes for it.</summary>
        WinInet = 0,
        /// <summary>Plain FTP through olw_upload.dll (unencrypted, chosen explicitly).</summary>
        Ftp,
        /// <summary>Explicit FTPS (AUTH TLS, PROT P); never falls back to plain FTP.</summary>
        Ftps,
        /// <summary>SFTP over SSH with a pinned host key.</summary>
        Sftp,
        /// <summary>A stored value this version does not know. Uploads stop instead of guessing.</summary>
        Unsupported
    }

    /// <summary>
    /// Extra values kept beside the FTP settings of an account (same registry key). Only the
    /// protocol, port and the SFTP host key fingerprint are stored here; none of them is secret.
    /// The password stays where it was, DPAPI-encrypted by <see cref="FtpUploaderSettings"/>.
    /// </summary>
    public class RustUploadSettings
    {
        internal const string ProtocolKey = "TransferProtocol";
        internal const string PortKey = "TransferPort";
        internal const string HostKeyKey = "SftpHostKey";

        private readonly IBlogFileUploadSettings _settings;

        public RustUploadSettings(IBlogFileUploadSettings settings)
        {
            if (settings == null)
                throw new ArgumentNullException("settings");
            _settings = settings;
        }

        public RustUploadProtocol Protocol
        {
            get { return ParseProtocol(_settings.GetValue(ProtocolKey)); }
            set
            {
                if (value == RustUploadProtocol.Unsupported)
                    throw new ArgumentOutOfRangeException("value");
                _settings.SetValue(ProtocolKey, value == RustUploadProtocol.WinInet ? String.Empty : ProtocolName(value));
            }
        }

        /// <summary>True for every choice except the default WinInet uploader, unknown values included.</summary>
        public bool UsesRustEngine
        {
            get { return Protocol != RustUploadProtocol.WinInet; }
        }

        /// <summary>0 = the protocol default (or a port written in the server name).</summary>
        public int Port
        {
            get
            {
                int port;
                string raw = _settings.GetValue(PortKey);
                return Int32.TryParse(raw, NumberStyles.None, CultureInfo.InvariantCulture, out port) && port > 0 && port <= 65535 ? port : 0;
            }
            set
            {
                _settings.SetValue(PortKey, value > 0 && value <= 65535 ? value.ToString(CultureInfo.InvariantCulture) : String.Empty);
            }
        }

        /// <summary>The fingerprint trusted for exactly this host and port, or "".</summary>
        public string PinnedHostKey(string host, int port)
        {
            string stored = _settings.GetValue(HostKeyKey) ?? String.Empty;
            int space = stored.IndexOf(' ');
            if (space <= 0)
                return String.Empty;
            return String.Equals(stored.Substring(0, space), Endpoint(host, port), StringComparison.OrdinalIgnoreCase)
                ? stored.Substring(space + 1).Trim()
                : String.Empty;
        }

        public void PinHostKey(string host, int port, string fingerprint)
        {
            if (String.IsNullOrEmpty(fingerprint) || fingerprint.IndexOf(' ') >= 0)
                throw new ArgumentException("fingerprint");
            _settings.SetValue(HostKeyKey, Endpoint(host, port) + " " + fingerprint);
        }

        public void ClearHostKey()
        {
            _settings.SetValue(HostKeyKey, String.Empty);
        }

        internal string RawHostKey
        {
            get { return _settings.GetValue(HostKeyKey) ?? String.Empty; }
        }

        internal static string Endpoint(string host, int port)
        {
            return (host ?? String.Empty).Trim().ToLowerInvariant() + ":" + port.ToString(CultureInfo.InvariantCulture);
        }

        public static RustUploadProtocol ParseProtocol(string value)
        {
            switch ((value ?? String.Empty).Trim().ToLowerInvariant())
            {
                case "":
                case "wininet":
                    return RustUploadProtocol.WinInet;
                case "ftp":
                    return RustUploadProtocol.Ftp;
                case "ftps":
                    return RustUploadProtocol.Ftps;
                case "sftp":
                    return RustUploadProtocol.Sftp;
                default:
                    return RustUploadProtocol.Unsupported;
            }
        }

        /// <summary>The engine's protocol name ("ftp", "ftps", "sftp").</summary>
        public static string ProtocolName(RustUploadProtocol protocol)
        {
            switch (protocol)
            {
                case RustUploadProtocol.Ftp: return "ftp";
                case RustUploadProtocol.Ftps: return "ftps";
                case RustUploadProtocol.Sftp: return "sftp";
                default: throw new ArgumentOutOfRangeException("protocol");
            }
        }

        public static int DefaultPort(RustUploadProtocol protocol)
        {
            return protocol == RustUploadProtocol.Sftp ? 22 : 21;
        }

        /// <summary>
        /// Splits the FTP settings' server field ("host", "host:2121", "ftp://host/", "[::1]:21")
        /// and applies the explicit port, falling back to the protocol default.
        /// </summary>
        public static bool TryParseServer(string server, int explicitPort, RustUploadProtocol protocol, out string host, out int port)
        {
            host = null;
            port = 0;
            string s = (server ?? String.Empty).Trim();
            int scheme = s.IndexOf("://", StringComparison.Ordinal);
            if (scheme >= 0)
                s = s.Substring(scheme + 3);
            int slash = s.IndexOf('/');
            if (slash >= 0)
                s = s.Substring(0, slash);
            if (s.IndexOf('@') >= 0)
                return false; // never take credentials from the server field

            int namedPort = 0;
            if (s.StartsWith("[", StringComparison.Ordinal))
            {
                int close = s.IndexOf(']');
                if (close < 0)
                    return false;
                string rest = s.Substring(close + 1);
                s = s.Substring(1, close - 1);
                if (rest.Length > 0 && !(rest[0] == ':' && TryPort(rest.Substring(1), out namedPort)))
                    return false;
            }
            else
            {
                int colon = s.LastIndexOf(':');
                if (colon >= 0 && s.IndexOf(':') == colon)
                {
                    if (!TryPort(s.Substring(colon + 1), out namedPort))
                        return false;
                    s = s.Substring(0, colon);
                }
            }
            if (s.Length == 0)
                return false;
            foreach (char c in s)
            {
                if (!(c < 128 && (Char.IsLetterOrDigit(c) || c == '.' || c == '-' || c == ':' || c == '_')))
                    return false;
            }
            host = s;
            port = explicitPort > 0 ? explicitPort : namedPort > 0 ? namedPort : DefaultPort(protocol);
            return true;
        }

        private static bool TryPort(string text, out int port)
        {
            return Int32.TryParse(text, NumberStyles.None, CultureInfo.InvariantCulture, out port) && port > 0 && port <= 65535;
        }

        /// <summary>
        /// Upload bookkeeping key. Differs from the WinInet one ("ftp://user@host/path"), so a
        /// change of protocol, host or port uploads pictures again instead of trusting old links.
        /// </summary>
        public static string DestinationContext(IBlogFileUploadSettings settings)
        {
            FtpUploaderSettings ftp = new FtpUploaderSettings(settings);
            RustUploadSettings rust = new RustUploadSettings(settings);
            RustUploadProtocol protocol = rust.Protocol;
            string scheme = protocol == RustUploadProtocol.Unsupported ? "unsupported" : ProtocolName(protocol);
            string host;
            int port;
            if (protocol == RustUploadProtocol.Unsupported || !TryParseServer(ftp.FtpServer, rust.Port, protocol, out host, out port))
            {
                host = ftp.FtpServer;
                port = rust.Port;
            }
            string path = ftp.PublishPath ?? String.Empty;
            if (host != null && host.Contains(":"))
                host = "[" + host + "]";
            return String.Format(CultureInfo.InvariantCulture, "{0}://{1}@{2}:{3}{4}", scheme,
                Uri.EscapeDataString(ftp.Username ?? String.Empty), host, port,
                path.StartsWith("/", StringComparison.Ordinal) ? path : "/./" + path);
        }
    }
}
