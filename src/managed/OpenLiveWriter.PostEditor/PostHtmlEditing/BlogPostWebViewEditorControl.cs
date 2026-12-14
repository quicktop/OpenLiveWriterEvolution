// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Newtonsoft.Json;
using OpenLiveWriter.ApplicationFramework;
using OpenLiveWriter.BlogClient.Detection;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.Localization;

namespace OpenLiveWriter.PostEditor.PostHtmlEditing
{
    // Expose only the input sink to the fixed editor document, never the WinForms control.
    [ComVisible(true), InterfaceType(ComInterfaceType.InterfaceIsIDispatch)]
    public interface IWriterInputSink
    {
        [DispId(1)]
        void UpdateBody(int generation, string html);
    }

    [ComVisible(true), ClassInterface(ClassInterfaceType.None), ComDefaultInterface(typeof(IWriterInputSink))]
    public sealed class WriterInputSink : IWriterInputSink
    {
        private readonly Action<int, string> _update;
        internal WriterInputSink(Action<int, string> update) { _update = update; }
        public void UpdateBody(int generation, string html) { _update(generation, html); }
    }

    internal sealed partial class BlogPostWebViewEditorControl : WebViewEditorBase
    {
        private readonly TextBox _title;
        private readonly Timer _startupTimeout = new Timer { Interval = 30000 };
        private int _generation;
        private bool _started, _ready, _failed, _loadingTitle;
        public event EventHandler Failed;
        internal event Action<string, int> PictureFormatRequested;

        private readonly string _profileFolder;

        public BlogPostWebViewEditorControl(CommandManager commands)
            : this(commands, Path.Combine(ApplicationEnvironment.ApplicationDataDirectory, "WebView2")) { }

        internal BlogPostWebViewEditorControl(CommandManager commands, string profileFolder) : base(commands)
        {
            _profileFolder = profileFolder;
            _startupTimeout.Tick += delegate { Fail(); };
            Name = "BlogPostWebViewEditorControl";
            AccessibleName = "WebView2";
            _title = new TextBox { Dock = DockStyle.Top, Font = new Font(Font.FontFamily, 16),
                AccessibleName = Res.Get(StringId.PostEditorTitleRegion) };
            Controls.Add(_title);
            InitializeToolbar();
            _title.TextChanged += delegate
            {
                if (!_loadingTitle)
                    NotifyEdit(_title.Text, GetEditedHtmlFast(), true);
            };
            _title.Enter += delegate
            {
                ClearPictureState();
                if (_ready && !_failed) _webView.CoreWebView2.PostWebMessageAsString("clearPicture");
                _titleActive = true; NotifyFocus(false);
            };
            _webView.Enter += delegate { _titleActive = false; NotifyFocus(true); };
            _webView.AllowExternalDrop = false;
            _webView.WebMessageReceived += (sender, args) =>
            {
                if (_failed || IsDisposed) return;
                string message = args.TryGetWebMessageAsString();
                if (message == "bodyFocus:" + _generation && Visible && !_title.Focused)
                {
                    _titleActive = false;
                    NotifyFocus(true);
                    return;
                }
                if (ReceivePictureState(message) || ReceivePictureTool(message)) return;
                if (message == "ready" && !_ready)
                {
                    _startupTimeout.Stop();
                    _ready = true;
                    SendDocument();
                    if (_webView.ContainsFocus) NotifyFocus(true);
                }
                else if (message.StartsWith("state:", StringComparison.Ordinal))
                    ReceiveState(message.Substring(6));
                else if (message == "save" && Visible)
                    BeginInvoke(new Action(() => commands.Execute(CommandId.SavePost)));
                else if (message == "pasteImage:" + _generation && Visible)
                {
                    int generation = _generation;
                    BeginInvoke(new Action(() =>
                    {
                        if (generation == _generation && Visible && !_failed) Paste();
                    }));
                }
                else if (message.StartsWith("formatImage:" + _generation + ":", StringComparison.Ordinal) && Visible)
                {
                    string[] parts = message.Split(new[] { ':' }, 4);
                    int occurrence;
                    if (parts.Length != 4 || !int.TryParse(parts[2], out occurrence) || occurrence < 0 || parts[3].Length == 0)
                        return;
                    int generation = _generation;
                    BeginInvoke(new Action(() =>
                    {
                        if (generation == _generation && Visible && !_failed)
                            PictureFormatRequested?.Invoke(parts[3], occurrence);
                    }));
                }
                else if (message == "failed")
                    Fail();
            };
        }

        public override bool ReadOnly { get { return false; } }

        public override void LoadHtmlFragment(string title, string html, string baseUrl, BlogEditingTemplate template)
        {
            _generation++;
            ClearPictureState();
            _formattingState = new Newtonsoft.Json.Linq.JObject();
            SetPostHtmlSnapshot(title, html);
            _loadingTitle = true;
            try
            {
                _title.Visible = template.ContainsTitle;
                _title.Text = GetEditedTitleHtml();
            }
            finally { _loadingTitle = false; }

            if (!_started)
            {
                _started = true;
                StartEditor();
            }
            else if (_ready)
                SendDocument();
        }

        public override void LoadHtmlFile(string filePath)
        {
            // Only the preview surface may navigate to files.
            throw new NotSupportedException();
        }

        private async void StartEditor()
        {
            try
            {
                if (!IsRuntimeAvailable()) { Fail(); return; }
                Directory.CreateDirectory(_profileFolder);
                _startupTimeout.Start();
                var environment = await CoreWebView2Environment.CreateAsync(null, _profileFolder);
                if (IsDisposed || _failed) return;
                await _webView.EnsureCoreWebView2Async(environment);
                if (IsDisposed || _failed) return;
                var core = _webView.CoreWebView2;
                core.Settings.AreDevToolsEnabled = false;
                core.Settings.AreDefaultContextMenusEnabled = false;
                core.Settings.AreBrowserAcceleratorKeysEnabled = false;
                core.Settings.IsStatusBarEnabled = false;
                core.NewWindowRequested += (sender, e) => e.Handled = true;
                core.PermissionRequested += (sender, e) => e.State = CoreWebView2PermissionState.Deny;
                core.ProcessFailed += (sender, e) => Fail();
                bool initial = true;
                core.NavigationStarting += (sender, e) =>
                {
                    e.Cancel = !initial || !e.Uri.StartsWith("data:text/html;", StringComparison.OrdinalIgnoreCase);
                    initial = false;
                };
                core.NavigationCompleted += (sender, e) =>
                {
                    if (!e.IsSuccess && (!_ready || e.WebErrorStatus != CoreWebView2WebErrorStatus.OperationCanceled))
                        Fail();
                };
                RegisterImageHandler(core);
                core.AddHostObjectToScript("writer", new WriterInputSink(ReceiveBody));
                using (var reader = new StreamReader(typeof(BlogPostWebViewEditorControl).Assembly
                    .GetManifestResourceStream("WriterEditor.html")))
                    core.NavigateToString(reader.ReadToEnd().Replace("/*COMMANDS*/", CommandScripts()).Replace("__NONCE__", Guid.NewGuid().ToString("N")));
            }
            catch (Exception ex) { Trace.WriteLine(ex); Fail(); }
        }

        private void SendDocument()
        {
            try
            {
                _webView.CoreWebView2.PostWebMessageAsJson(JsonConvert.SerializeObject(new
                {
                    generation = _generation, html = GetEditedHtmlFast(), focus = _webView.ContainsFocus,
                    images = GetImageUrls(), zh = System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh"
                }));
            }
            catch (Exception ex) { Trace.WriteLine(ex); Fail(); }
        }

        private void ReceiveBody(int generation, string html)
        {
            if (IsDisposed || _failed || !_ready || generation != _generation || !Visible) return;
            if (html != GetEditedHtmlFast()) NotifyEdit(GetEditedTitleHtml(), html, false);
        }

        private void Fail()
        {
            if (IsDisposed || _failed) return;
            _failed = true;
            _startupTimeout.Stop();
            // A missing Runtime can fail before the parent form creates its handle.
            if (!IsHandleCreated)
                HandleCreated += OnFailedHandleCreated;
            else
                QueueFallback();
        }

        private void OnFailedHandleCreated(object sender, EventArgs e)
        {
            HandleCreated -= OnFailedHandleCreated;
            QueueFallback();
        }

        private void QueueFallback()
        {
            BeginInvoke(new Action(() => Failed?.Invoke(this, EventArgs.Empty)));
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing) _startupTimeout.Dispose();
            base.Dispose(disposing);
        }

        public override void FocusTitle()
        {
            if (_title.Visible) _title.Focus();
            else FocusBody();
        }

        public override void FocusBody()
        {
            if (_failed) return;
            _webView.Focus();
            if (_ready)
                _webView.CoreWebView2.PostWebMessageAsString("focus");
        }
    }
}
