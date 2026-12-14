// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Drawing;
using System.Threading;
using System.Windows.Forms;
using OpenLiveWriter.BlogClient;

namespace OpenLiveWriter.PostEditor.RustUpload
{
    /// <summary>
    /// Transfer protocol of an account's FTP picture uploads: the built-in WinInet FTP (default),
    /// or FTP / explicit FTPS / SFTP through olw_upload.dll. Server, folder, URL and credentials
    /// stay in the existing "Configure FTP" dialog. Test connection logs in and writes nothing;
    /// for SFTP it is where a host key is checked and trusted.
    /// </summary>
    internal class RustUploadSettingsDialog : Form
    {
        private static readonly RustUploadProtocol[] Choices =
        {
            RustUploadProtocol.WinInet, RustUploadProtocol.Ftp, RustUploadProtocol.Ftps, RustUploadProtocol.Sftp
        };

        private readonly IBlogFileUploadSettings _settings;
        private readonly IRustUploadEngine _engine;
        private readonly bool _zh = RustUploadText.Chinese;
        private readonly ComboBox _protocol = new ComboBox();
        private readonly NumericUpDown _port = new NumericUpDown();
        private readonly TextBox _hostKey = new TextBox();
        private readonly Button _clearKey = new Button();
        private readonly Button _test = new Button();
        private readonly Label _status = new Label();
        private readonly Label _note = new Label();
        private readonly Button _ok = new Button();
        private readonly Button _cancel = new Button();
        private string _pinnedEndpoint;
        private string _pinnedKey;

        internal RustUploadSettingsDialog(IBlogFileUploadSettings settings)
            : this(settings, null)
        {
        }

        internal RustUploadSettingsDialog(IBlogFileUploadSettings settings, IRustUploadEngine engine)
        {
            _settings = settings;
            _engine = engine;
            RustUploadSettings current = new RustUploadSettings(settings);

            Text = T("圖片傳輸協定", "Picture transfer protocol");
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = MinimizeBox = false;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.CenterParent;
            AutoScaleMode = AutoScaleMode.Font;
            AutoSize = true;
            AutoSizeMode = AutoSizeMode.GrowAndShrink;
            Padding = new Padding(12);

            TableLayoutPanel grid = new TableLayoutPanel { ColumnCount = 3, AutoSize = true, Dock = DockStyle.Fill };
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 300));
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));

            _protocol.DropDownStyle = ComboBoxStyle.DropDownList;
            _protocol.Dock = DockStyle.Fill;
            foreach (RustUploadProtocol p in Choices)
                _protocol.Items.Add(RustUploadText.ProtocolLabel(p, _zh));
            int index = Array.IndexOf(Choices, current.Protocol);
            _protocol.SelectedIndex = index < 0 ? 0 : index;
            _protocol.SelectedIndexChanged += delegate { UpdateControls(); };

            _port.Minimum = 0;
            _port.Maximum = 65535;
            _port.Width = 90;
            _port.Value = current.Port;

            _hostKey.ReadOnly = true;
            _hostKey.Dock = DockStyle.Fill;
            string raw = current.RawHostKey;
            int space = raw.IndexOf(' ');
            if (space > 0)
            {
                _pinnedEndpoint = raw.Substring(0, space);
                _pinnedKey = raw.Substring(space + 1).Trim();
            }
            _clearKey.Text = T("清除(&L)", "C&lear");
            _clearKey.AutoSize = true;
            _clearKey.Click += delegate
            {
                _pinnedEndpoint = _pinnedKey = null;
                UpdateControls();
            };

            _test.Text = T("測試連線(&T)", "&Test connection");
            _test.AutoSize = true;
            _test.Click += delegate { TestConnection(); };

            _status.AutoSize = true;
            _status.MaximumSize = new Size(520, 0);
            _note.AutoSize = true;
            _note.MaximumSize = new Size(520, 0);
            _note.ForeColor = SystemColors.GrayText;

            grid.Controls.Add(Caption(T("傳輸協定(&P)：", "&Protocol:")), 0, 0);
            grid.Controls.Add(_protocol, 1, 0);
            grid.Controls.Add(Caption(T("連接埠(&O)：", "P&ort:")), 0, 1);
            FlowLayoutPanel portRow = new FlowLayoutPanel { AutoSize = true, WrapContents = false, Margin = Padding.Empty };
            portRow.Controls.Add(_port);
            portRow.Controls.Add(new Label { AutoSize = true, Text = T("0 = 預設（FTP/FTPS 21，SFTP 22）", "0 = default (FTP/FTPS 21, SFTP 22)"), Padding = new Padding(0, 6, 0, 0) });
            grid.Controls.Add(portRow, 1, 1);
            grid.SetColumnSpan(portRow, 2);
            grid.Controls.Add(Caption(T("SFTP 主機金鑰：", "SFTP host key:")), 0, 2);
            grid.Controls.Add(_hostKey, 1, 2);
            grid.Controls.Add(_clearKey, 2, 2);
            grid.Controls.Add(_test, 1, 3);
            grid.Controls.Add(_status, 0, 4);
            grid.SetColumnSpan(_status, 3);
            grid.Controls.Add(_note, 0, 5);
            grid.SetColumnSpan(_note, 3);

            FlowLayoutPanel buttons = new FlowLayoutPanel { FlowDirection = FlowDirection.RightToLeft, AutoSize = true, Dock = DockStyle.Fill };
            _cancel.Text = T("取消", "Cancel");
            _cancel.DialogResult = DialogResult.Cancel;
            _ok.Text = T("確定", "OK");
            _ok.Click += delegate { Save(); };
            buttons.Controls.Add(_cancel);
            buttons.Controls.Add(_ok);
            grid.Controls.Add(buttons, 0, 6);
            grid.SetColumnSpan(buttons, 3);

            Controls.Add(grid);
            AcceptButton = _ok;
            CancelButton = _cancel;
            UpdateControls();
        }

        private string T(string zh, string en)
        {
            return RustUploadText.T(_zh, zh, en);
        }

        private static Label Caption(string text)
        {
            return new Label { Text = text, AutoSize = true, Anchor = AnchorStyles.Left, Padding = new Padding(0, 4, 0, 0) };
        }

        private RustUploadProtocol Selected
        {
            get { return Choices[Math.Max(0, _protocol.SelectedIndex)]; }
        }

        private void UpdateControls()
        {
            RustUploadProtocol p = Selected;
            bool rust = p != RustUploadProtocol.WinInet;
            _port.Enabled = rust;
            _test.Enabled = rust;
            _hostKey.Enabled = _clearKey.Enabled = p == RustUploadProtocol.Sftp;
            _hostKey.Text = String.IsNullOrEmpty(_pinnedKey)
                ? T("（尚未信任，請按「測試連線」）", "(not trusted yet: use Test connection)")
                : _pinnedKey + "  [" + _pinnedEndpoint + "]";
            switch (p)
            {
                case RustUploadProtocol.WinInet:
                    _note.Text = T("使用 Writer 原本的 FTP 上傳方式，行為不變。",
                        "Uses Writer's original FTP upload; nothing changes.");
                    break;
                case RustUploadProtocol.Ftp:
                    _note.Text = T("未加密：帳號、密碼與圖片都以明文傳送。可改用 FTPS 或 SFTP。",
                        "Not encrypted: user name, password and pictures travel in plain text. Prefer FTPS or SFTP.");
                    break;
                case RustUploadProtocol.Ftps:
                    _note.Text = T("先以 AUTH TLS 加密（TLS 1.2 以上），並以 Windows 信任的憑證驗證伺服器名稱；任何一步失敗就停止，不會改用明文 FTP。資料通道同樣加密（PROT P）。",
                        "Encrypts first with AUTH TLS (TLS 1.2 or later) and checks the server name against a certificate Windows trusts; if any step fails it stops and never falls back to plain FTP. The data channel is encrypted too (PROT P).");
                    break;
                case RustUploadProtocol.Sftp:
                    _note.Text = T("只有在伺服器的主機金鑰與這裡信任的 SHA-256 指紋相符時才送出帳號密碼。第一次使用請按「測試連線」，並向主機商核對指紋。",
                        "The user name and password are sent only when the server's host key matches the SHA-256 fingerprint trusted here. Use Test connection the first time and check the fingerprint with your host.");
                    break;
            }
            _note.Text += Environment.NewLine + T("重新上傳會比對上次記錄的檔案大小。失敗時不會自動重送。",
                "Replacements use the last recorded file size. Failed uploads are never retried automatically.");
        }

        private void Save()
        {
            RustUploadSettings settings = new RustUploadSettings(_settings);
            settings.Protocol = Selected;
            settings.Port = (int)_port.Value;
            if (String.IsNullOrEmpty(_pinnedKey))
                settings.ClearHostKey();
            else
                _settings.SetValue(RustUploadSettings.HostKeyKey, _pinnedEndpoint + " " + _pinnedKey);
            RustBlogFileUploader.ClearCachedCredentials();
            DialogResult = DialogResult.OK;
        }

        private void TestConnection()
        {
            RustUploadProtocol protocol = Selected;
            FtpUploaderSettings ftp = new FtpUploaderSettings(_settings);
            string host;
            int port;
            if (!RustUploadSettings.TryParseServer(ftp.FtpServer, (int)_port.Value, protocol, out host, out port))
            {
                _status.Text = T("請先按「設定 FTP」填入伺服器名稱。", "Enter the server name with Configure FTP first.");
                return;
            }
            RustUploadRequest request = new RustUploadRequest
            {
                Op = RustUploadOp.Probe,
                Protocol = protocol,
                Host = host,
                Port = port,
                User = ftp.Username ?? String.Empty,
                Password = ftp.Password ?? String.Empty,
                Root = ftp.PublishPath ?? String.Empty,
                HostKey = String.Equals(_pinnedEndpoint, RustUploadSettings.Endpoint(host, port), StringComparison.OrdinalIgnoreCase)
                    ? _pinnedKey : String.Empty
            };
            if (String.IsNullOrEmpty(request.User))
            {
                _status.Text = T("請先按「設定 FTP」填入使用者名稱。", "Enter the user name with Configure FTP first.");
                return;
            }

            IRustUploadEngine engine = _engine ?? NativeRustUploadEngine.Default;
            _port.Enabled = _test.Enabled = _ok.Enabled = _protocol.Enabled = false;
            _status.Text = T("連線中…", "Connecting…");
            UseWaitCursor = true;
            ThreadPool.QueueUserWorkItem(delegate
            {
                RustUploadResult result = RustUploadClient.Run(engine, request);
                request.Password = null;
                try
                {
                    BeginInvoke(new MethodInvoker(delegate { ShowResult(result, host, port); }));
                }
                catch (InvalidOperationException)
                {
                    // dialog closed meanwhile
                }
            });
        }

        private void ShowResult(RustUploadResult result, string host, int port)
        {
            UseWaitCursor = false;
            _port.Enabled = _test.Enabled = _ok.Enabled = _protocol.Enabled = true;
            string endpoint = RustUploadSettings.Endpoint(host, port);

            if (result.Error == "host_key_unknown" || result.Error == "host_key_mismatch")
            {
                bool mismatch = result.Error == "host_key_mismatch";
                string question = mismatch
                    ? T("警告：" + endpoint + " 的主機金鑰已變更！\r\n\r\n先前信任：" + _pinnedKey + "\r\n現在提供：" + result.HostKey +
                        "\r\n\r\n除非主機商確認更換過金鑰，否則可能有人攔截連線。仍要改為信任新的金鑰嗎？",
                        "Warning: the host key of " + endpoint + " has changed!\r\n\r\nTrusted: " + _pinnedKey + "\r\nPresented: " + result.HostKey +
                        "\r\n\r\nUnless your host confirms the key was replaced, the connection may be intercepted. Trust the new key anyway?")
                    : T("第一次連線到 " + endpoint + "。\r\n\r\n伺服器主機金鑰指紋：\r\n" + result.HostKey +
                        "\r\n\r\n請向主機商核對此指紋。要信任這個金鑰嗎？",
                        "First connection to " + endpoint + ".\r\n\r\nServer host key fingerprint:\r\n" + result.HostKey +
                        "\r\n\r\nCheck this fingerprint with your host. Trust this key?");
                DialogResult answer = MessageBox.Show(this, question, Text, MessageBoxButtons.YesNo,
                    mismatch ? MessageBoxIcon.Warning : MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
                if (answer == DialogResult.Yes && !String.IsNullOrEmpty(result.HostKey))
                {
                    _pinnedEndpoint = endpoint;
                    _pinnedKey = result.HostKey;
                    UpdateControls();
                    TestConnection();
                }
                else
                {
                    _status.Text = RustUploadText.Failure(result.Error, result.HostKey, _zh);
                }
                return;
            }

            _status.Text = result.Ok
                ? T("連線成功：已驗證" + (result.Encrypted ? "加密連線、" : "") + "登入與資料夾，未寫入任何檔案。",
                    "Connected: " + (result.Encrypted ? "encryption, " : "") + "login and folder verified; nothing was written.")
                : RustUploadText.Failure(result.Error, result.HostKey, _zh);
        }
    }
}
