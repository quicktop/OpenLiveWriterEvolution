// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class EditorLabDialog : Form
    {
        private readonly string _originalHtml;
        private readonly string _language;
        private readonly WebView2 _webView;
        private readonly Label _status;
        private readonly Timer _startupTimer;
        private bool _sentDocument;
        private bool _loaded;
        private bool _failed;
        private bool _dirty;
        private bool _confirmingDiscard;

        internal EditorLabDialog(string html)
        {
            _originalHtml = html ?? string.Empty;
            _language = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh" ? "zh-Hant" : "en";
            Text = Local("Editor Lab — article copy", "編輯器試驗 — 文章副本");
            StartPosition = FormStartPosition.CenterParent;
            ClientSize = new Size(910, 670);
            MinimumSize = new Size(560, 385);
            ShowInTaskbar = false;
            AutoScaleMode = AutoScaleMode.Font;

            _webView = new WebView2 { Dock = DockStyle.Fill };
            _status = new Label { Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleCenter,
                Text = Local("Loading the editor…", "正在載入編輯器…") };
            var cancel = new Button { AutoSize = true, DialogResult = DialogResult.Cancel, Text = Local("Cancel", "取消") };
            var footer = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true,
                FlowDirection = FlowDirection.RightToLeft, Padding = new Padding(8) };
            footer.Controls.Add(cancel);
            CancelButton = cancel;

            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 2 };
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            var body = new Panel { Dock = DockStyle.Fill };
            body.Controls.Add(_webView);
            body.Controls.Add(_status);
            _status.BringToFront();
            layout.Controls.Add(body, 0, 0);
            layout.Controls.Add(footer, 0, 1);
            Controls.Add(layout);

            _startupTimer = new Timer { Interval = 20000 };
            _startupTimer.Tick += (sender, args) => Fail();
        }

        internal string ResultHtml { get; private set; }

        /// <summary>
        /// Asks whether to discard edits when Esc, Cancel or the close box closes a changed copy. Returns true to close.
        /// Tests replace it so an unattended run never waits on a message box.
        /// </summary>
        internal Func<bool> ConfirmDiscard { get; set; }

        private string Local(string en, string zh) => _language == "zh-Hant" ? zh : en;

        protected override async void OnShown(EventArgs e)
        {
            base.OnShown(e);
            _startupTimer.Start();
            try
            {
                string profile = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "OpenLiveWriter", "EditorLab");
                var environment = await CoreWebView2Environment.CreateAsync(null, profile);
                if (IsDisposed || _failed) return;
                await _webView.EnsureCoreWebView2Async(environment);
                if (IsDisposed || _failed) return;

                var core = _webView.CoreWebView2;
                core.Settings.AreHostObjectsAllowed = false;
                core.Settings.AreDefaultScriptDialogsEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.NewWindowRequested += (sender, args) => args.Handled = true;
                core.PermissionRequested += (sender, args) => args.State = CoreWebView2PermissionState.Deny;
                core.DownloadStarting += (sender, args) => args.Cancel = true;
                core.FrameNavigationStarting += (sender, args) => args.Cancel = true;
                core.ProcessFailed += (sender, args) => Fail();

                bool initialNavigation = true;
                core.NavigationStarting += (sender, args) =>
                {
                    args.Cancel = !initialNavigation || !IsEditorPage(args.Uri);
                    if (!args.Cancel) initialNavigation = false;
                };
                core.NavigationCompleted += (sender, args) =>
                {
                    if (!args.IsSuccess && args.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled) Fail();
                };
                core.WebMessageReceived += ReceiveMessage;
                core.NavigateToString(ReadResource("EditorLab.html")
                    .Replace("__LANGUAGE__", _language)
                    .Replace("__NONCE__", Guid.NewGuid().ToString("N"))
                    .Replace("/*__EDITOR_LAB_BUNDLE__*/", ReadResource("EditorLab.js")));
            }
            catch (Exception exception)
            {
                Trace.WriteLine(exception);
                Fail();
            }
        }

        private static bool IsEditorPage(string source)
        {
            return source == "about:blank" ||
                (source != null && source.StartsWith("data:text/html;", StringComparison.OrdinalIgnoreCase));
        }

        private static string ReadResource(string name)
        {
            using (var resource = typeof(EditorLabDialog).Assembly.GetManifestResourceStream("EditorLab." + name))
            {
                if (resource == null) throw new InvalidOperationException("Missing Editor Lab resource " + name);
                using (var reader = new StreamReader(resource)) return reader.ReadToEnd();
            }
        }

        private void ReceiveMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (IsDisposed || _failed || !IsEditorPage(e.Source)) return;
            try
            {
                JObject message;
                using (var reader = new JsonTextReader(new StringReader(e.WebMessageAsJson)) { DateParseHandling = DateParseHandling.None })
                    message = JObject.Load(reader);
                switch ((string)message["kind"])
                {
                    case "ready" when !_sentDocument:
                        _sentDocument = true;
                        _webView.CoreWebView2.PostWebMessageAsJson(JsonConvert.SerializeObject(
                            new { kind = "load", html = _originalHtml },
                            new JsonSerializerSettings { StringEscapeHandling = StringEscapeHandling.EscapeNonAscii }));
                        break;
                    case "loaded" when _sentDocument:
                        _loaded = true;
                        _startupTimer.Stop();
                        _status.Visible = false;
                        break;
                    case "failed":
                        Fail();
                        break;
                    case "dirty" when _loaded && message["dirty"]?.Type == JTokenType.Boolean:
                        _dirty = (bool)message["dirty"];
                        break;
                    case "cancel" when !_confirmingDiscard:
                        DialogResult = DialogResult.Cancel;
                        Close();
                        break;
                    case "apply" when _loaded && message["html"]?.Type == JTokenType.String:
                        ResultHtml = (string)message["html"];
                        DialogResult = DialogResult.OK;
                        Close();
                        break;
                }
            }
            catch (Exception exception)
            {
                Trace.WriteLine(exception);
                Fail();
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!e.Cancel && DialogResult != DialogResult.OK && _dirty && _loaded && !_failed &&
                (e.CloseReason == CloseReason.UserClosing || e.CloseReason == CloseReason.None))
            {
                if (_confirmingDiscard) e.Cancel = true;
                else
                {
                    Func<bool> confirm = ConfirmDiscard ?? AskToDiscard;
                    _confirmingDiscard = true;
                    try { e.Cancel = !confirm(); }
                    finally { _confirmingDiscard = false; }
                }
            }
            base.OnFormClosing(e);
        }

        private bool AskToDiscard()
        {
            return MessageBox.Show(this,
                Local("Discard the changes to this article copy?", "要捨棄對此文章副本的修改嗎？"),
                Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        }

        private void Fail()
        {
            if (IsDisposed || _failed) return;
            _failed = true;
            _startupTimer.Stop();
            _webView.Visible = false;
            _status.Text = Local("The Editor Lab could not start or the editor stopped. Close this window to return to Writer.",
                "無法啟動編輯器試驗，或編輯器已停止。請關閉此視窗返回 Writer。");
            _status.Visible = true;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) _startupTimer?.Dispose();
            base.Dispose(disposing);
        }
    }
}
