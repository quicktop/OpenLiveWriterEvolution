// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Globalization;

namespace OpenLiveWriter.PostEditor.RustUpload
{
    /// <summary>Traditional Chinese / English strings of the optional upload engine.</summary>
    internal static class RustUploadText
    {
        internal static bool Chinese
        {
            get { return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh"; }
        }

        internal static string T(bool chinese, string zh, string en)
        {
            return chinese ? zh : en;
        }

        internal static string T(string zh, string en)
        {
            return T(Chinese, zh, en);
        }

        internal static string ProtocolLabel(RustUploadProtocol protocol, bool chinese)
        {
            switch (protocol)
            {
                case RustUploadProtocol.WinInet:
                    return T(chinese, "內建 FTP（WinInet，預設）", "Built-in FTP (WinInet, default)");
                case RustUploadProtocol.Ftp:
                    return T(chinese, "FTP（Rust 引擎，未加密）", "FTP (Rust engine, not encrypted)");
                case RustUploadProtocol.Ftps:
                    return T(chinese, "FTPS（明確 TLS，AUTH TLS）", "FTPS (explicit TLS, AUTH TLS)");
                case RustUploadProtocol.Sftp:
                    return T(chinese, "SFTP（SSH，固定主機金鑰）", "SFTP (SSH, pinned host key)");
                default:
                    return T(chinese, "不支援的傳輸方式", "Unsupported transfer method");
            }
        }

        internal static string Summary(RustUploadSettings settings, bool chinese)
        {
            RustUploadProtocol protocol = settings.Protocol;
            string text = T(chinese, "圖片傳輸：", "Picture transfer: ") + ProtocolLabel(protocol, chinese);
            if (protocol != RustUploadProtocol.WinInet && protocol != RustUploadProtocol.Unsupported && settings.Port > 0)
                text += T(chinese, "，連接埠 ", ", port ") + settings.Port.ToString(CultureInfo.InvariantCulture);
            return text;
        }

        /// <summary>The message for an engine failure code. Never contains credentials.</summary>
        internal static string Failure(string code, string hostKey, bool chinese)
        {
            switch (code)
            {
                case "invalid":
                    return T(chinese, "傳輸設定、伺服器名稱或檔案路徑無效，未連線。",
                        "The transfer settings, server name or file path are not valid. Nothing was sent.");
                case "local":
                    return T(chinese, "無法讀取本機檔案（或檔案超過 256 MB）。",
                        "The local file cannot be read (or is larger than 256 MB).");
                case "connect":
                    return T(chinese, "無法連線到伺服器，或連線逾時、中斷。",
                        "Cannot connect to the server, or the connection timed out or dropped.");
                case "tls":
                    return T(chinese, "無法建立 TLS 加密連線：伺服器不支援 AUTH TLS、憑證不受信任或名稱不符。已停止，不會改用未加密的 FTP，帳號密碼也未送出。",
                        "Could not set up the TLS connection: the server refused AUTH TLS, or its certificate is not trusted or does not match. Stopped without falling back to plain FTP; no credentials were sent.");
                case "host_key_unknown":
                    return T(chinese, "尚未信任這台 SFTP 伺服器的主機金鑰（" + hostKey + "）。請到「帳號設定 > 圖片 > 傳輸協定…」按「測試連線」核對後再發佈。帳號密碼未送出。",
                        "The host key of this SFTP server (" + hostKey + ") is not trusted yet. Open Account settings > Pictures > Transfer protocol… and use Test connection to check it, then publish again. No credentials were sent.");
                case "host_key_mismatch":
                    return T(chinese, "警告：SFTP 伺服器的主機金鑰（" + hostKey + "）與先前信任的不同，連線可能遭到攔截。已停止上傳，帳號密碼未送出。",
                        "Warning: the SFTP server's host key (" + hostKey + ") differs from the trusted one; the connection may be intercepted. Upload stopped and no credentials were sent.");
                case "auth":
                    return T(chinese, "伺服器拒絕了帳號或密碼。", "The server refused the user name or password.");
                case "path":
                    return T(chinese, "遠端資料夾不存在、無法建立，或沒有寫入權限。",
                        "The remote folder does not exist, cannot be created, or is not writable.");
                case "exists":
                    return T(chinese, "找不到未被使用的檔名，為避免覆蓋其他檔案已停止。",
                        "No unused file name was found; stopped so no other file is overwritten.");
                case "write":
                    return T(chinese, "上傳中斷。為避免重複寫入，不會自動重送；請確認網路後再發佈一次。",
                        "The upload failed. It is not re-sent automatically, to avoid writing twice; check the connection and publish again.");
                case "verify":
                    return T(chinese, "上傳完成但伺服器上的檔案大小不符。",
                        "The upload finished but the file size on the server does not match.");
                case "missing":
                case "load":
                    return T(chinese, "找不到或無法載入 Writer 資料夾中的 olw_upload.dll。已停止，不會改用其他傳輸方式。",
                        "olw_upload.dll in Writer's folder is missing or cannot be loaded. Stopped without switching to another transfer method.");
                case "unsupported":
                    return T(chinese, "這個帳號設定了此版本不支援的傳輸方式。已停止，不會改用其他傳輸方式。",
                        "This account uses a transfer method this version does not support. Stopped without switching to another method.");
                default:
                    return T(chinese, "上傳引擎回報了非預期的錯誤。", "The upload engine reported an unexpected error.");
            }
        }
    }
}
