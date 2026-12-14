// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using Newtonsoft.Json;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class SourceStudioDialog : Form
    {
        private const string EditorUrl = "https://writer-source-studio.invalid/studio.html";
        private const string BundleUrl = "https://writer-source-studio.invalid/studio.bundle.js";
        private const string EditorPolicy = "default-src 'none'; script-src 'self'; style-src 'unsafe-inline'; " +
            "base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

        private readonly string _originalHtml;
        private readonly WebView2 _editor;
        private readonly Label _status;
        private readonly Button _accept;
        private readonly CheckBox _showPreview;
        private readonly SplitContainer _split;
        private readonly SourceStudioPreview _preview;
        private bool _allowInitialNavigation;
        private bool _loaded;
        private bool _accepting;
        private bool _previewOpened;
        private bool _dirty;
        private bool _confirmingDiscard;

        internal SourceStudioDialog(string html, bool enablePreview)
        {
            _originalHtml = html ?? String.Empty;
            Text = SourceStudioBrowser.Text("Edit HTML", "編輯 HTML");
            StartPosition = FormStartPosition.CenterParent;
            ClientSize = new Size(1000, 620);
            MinimumSize = new Size(480, 320);
            ShowInTaskbar = false;

            _editor = new WebView2 { Dock = DockStyle.Fill, Visible = false };
            _status = new Label
            {
                Dock = DockStyle.Fill,
                TextAlign = ContentAlignment.MiddleCenter,
                Text = SourceStudioBrowser.Text("Loading HTML editor…", "正在載入 HTML 編輯器…")
            };
            _split = new SplitContainer { Dock = DockStyle.Fill, Panel2Collapsed = true, TabStop = false };
            _split.Panel1.Controls.Add(_editor);
            _split.Panel1.Controls.Add(_status);

            var buttons = new FlowLayoutPanel
            {
                Dock = DockStyle.Bottom,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                FlowDirection = FlowDirection.RightToLeft,
                Padding = new Padding(6),
                WrapContents = false
            };
            var cancel = new Button
            {
                AutoSize = true,
                Text = SourceStudioBrowser.Text("Cancel", "取消"),
                DialogResult = DialogResult.Cancel
            };
            _accept = new Button
            {
                AutoSize = true,
                Enabled = false,
                Text = SourceStudioBrowser.Text("OK", "確定")
            };
            _accept.Click += AcceptEdits;
            AcceptButton = _accept;
            CancelButton = cancel;
            buttons.Controls.Add(cancel);
            buttons.Controls.Add(_accept);

            if (enablePreview)
            {
                _preview = new SourceStudioPreview { Dock = DockStyle.Fill };
                _split.Panel2.Controls.Add(_preview);
                _showPreview = new CheckBox
                {
                    AutoSize = true,
                    Enabled = false,
                    Margin = new Padding(6, 8, 6, 3),
                    Text = SourceStudioBrowser.Text("Live preview", "即時預覽")
                };
                _showPreview.CheckedChanged += TogglePreview;
                buttons.Controls.Add(_showPreview);
            }

            Controls.Add(_split);
            Controls.Add(buttons);
        }

        internal string ResultHtml { get; private set; }

        /// <summary>
        /// Asks whether to discard edits when Esc, Cancel or the close box closes changed HTML. Returns true to close.
        /// Tests replace it so an unattended run never waits on a message box.
        /// </summary>
        internal Func<bool> ConfirmDiscard { get; set; }

        protected override async void OnShown(EventArgs e)
        {
            base.OnShown(e);
            try
            {
                var environment = await SourceStudioBrowser.CreateEnvironmentAsync();
                if (IsDisposed || Disposing) return;
                await _editor.EnsureCoreWebView2Async(environment);
                if (IsDisposed || Disposing) return;

                var browser = _editor.CoreWebView2;
                SourceStudioBrowser.Restrict(_editor, true);
                browser.NavigationStarting += (sender, args) =>
                {
                    args.Cancel = !_allowInitialNavigation || !SourceStudioBrowser.IsExpectedNavigation(args, EditorUrl);
                    if (!args.Cancel) _allowInitialNavigation = false;
                };
                browser.WebResourceRequested += ServeEditorResource;
                browser.WebMessageReceived += ReceiveEditorMessage;
                browser.NavigationCompleted += (sender, args) =>
                {
                    if (!args.IsSuccess && !_loaded) ShowEditorError();
                };
                browser.ProcessFailed += (sender, args) => ShowEditorError();
                _allowInitialNavigation = true;
                browser.Navigate(EditorUrl);
            }
            catch (Exception ex)
            {
                Trace.WriteLine(ex);
                ShowEditorError();
            }
        }

        private void ServeEditorResource(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            Stream body = null;
            string type = null;
            if (e.Request.Method == "GET" && e.Request.Uri == EditorUrl)
            {
                body = typeof(SourceStudioDialog).Assembly.GetManifestResourceStream("SourceStudio.html");
                type = "text/html; charset=utf-8";
            }
            else if (e.Request.Method == "GET" && e.Request.Uri == BundleUrl)
            {
                body = typeof(SourceStudioDialog).Assembly.GetManifestResourceStream("SourceStudio.bundle.js");
                type = "text/javascript; charset=utf-8";
            }
            if (type != null && body == null) ShowEditorError();
            SourceStudioBrowser.Respond(_editor.CoreWebView2, e, body, type, EditorPolicy);
        }

        private void ReceiveEditorMessage(object sender, CoreWebView2WebMessageReceivedEventArgs e)
        {
            if (!String.Equals(e.Source, EditorUrl, StringComparison.Ordinal)) return;

            string message;
            try
            {
                message = e.TryGetWebMessageAsString();
            }
            catch (ArgumentException)
            {
                return;
            }
            if (message == "ready" && !_loaded)
            {
                Send(new { type = "load", html = _originalHtml, chinese = SourceStudioBrowser.IsChinese });
            }
            else if (message == "loaded" && !_loaded)
            {
                _loaded = true;
                _editor.Visible = true;
                _status.Visible = false;
                _accept.Enabled = true;
                if (_showPreview != null) _showPreview.Enabled = true;
                _editor.Focus();
            }
            else if (_loaded && (message == "dirty" || message == "clean"))
            {
                _dirty = message == "dirty";
            }
            else if (_loaded && message == "cancel" && !_accepting && !_confirmingDiscard)
            {
                DialogResult = DialogResult.Cancel;
                Close();
            }
            else if (_loaded && _accepting && message.StartsWith("accept:", StringComparison.Ordinal))
            {
                ResultHtml = message.Substring("accept:".Length);
                DialogResult = DialogResult.OK;
            }
            else if (_loaded && _showPreview != null && _showPreview.Checked &&
                message.StartsWith("preview:", StringComparison.Ordinal))
            {
                _preview.SetHtml(message.Substring("preview:".Length));
            }
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (!e.Cancel && DialogResult != DialogResult.OK && _dirty && _loaded &&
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
                SourceStudioBrowser.Text("Discard your changes to the HTML?", "要捨棄對 HTML 的修改嗎？"),
                Text, MessageBoxButtons.YesNo, MessageBoxIcon.Warning, MessageBoxDefaultButton.Button2) == DialogResult.Yes;
        }

        private void AcceptEdits(object sender, EventArgs e)
        {
            if (!_loaded || _accepting) return;
            _accepting = true;
            _accept.Enabled = false;
            Send(new { type = "accept" });
        }

        private void TogglePreview(object sender, EventArgs e)
        {
            if (!_showPreview.Checked)
            {
                _split.Panel2Collapsed = true;
            }
            else if (_split.Panel2Collapsed)
            {
                _split.Panel2Collapsed = false;
                if (!_previewOpened)
                {
                    _split.SplitterDistance = _split.Width / 2;
                    _previewOpened = true;
                }
            }
            Send(new { type = "preview", enabled = _showPreview.Checked });
        }

        private void Send(object message)
        {
            try
            {
                _editor.CoreWebView2.PostWebMessageAsJson(JsonConvert.SerializeObject(message));
            }
            catch (Exception ex)
            {
                Trace.WriteLine(ex);
                ShowEditorError();
            }
        }

        private void ShowEditorError()
        {
            if (IsDisposed || Disposing) return;
            _loaded = false;
            _accept.Enabled = false;
            if (_showPreview != null) _showPreview.Enabled = false;
            _editor.Visible = false;
            _status.Text = SourceStudioBrowser.Text(
                "The HTML editor could not start. Check that Microsoft Edge WebView2 Runtime is installed.",
                "無法啟動 HTML 編輯器。請確認已安裝 Microsoft Edge WebView2 執行階段。");
            _status.Visible = true;
        }
    }
}
