// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class SourceStudioPreview : UserControl
    {
        internal const string Policy = "sandbox; default-src 'none'; style-src 'unsafe-inline'; " +
            "img-src data:; font-src data:; base-uri 'none'; form-action 'none'; frame-ancestors 'none'";

        private const string PreviewOrigin = "https://writer-source-preview.invalid/";
        private static readonly Regex LinkStart = new Regex(@"<link(?=[\t\n\f\r />]|$)",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        private readonly WebView2 _webView;
        private readonly Label _status;
        private bool _initializing;
        private bool _ready;
        private string _html;
        private string _documentUrl;
        private string _pendingNavigation;
        private ulong _navigationId;

        internal SourceStudioPreview()
        {
            _webView = new WebView2 { Dock = DockStyle.Fill, Visible = false, TabStop = false };
            _status = new Label
            {
                Dock = DockStyle.Fill,
                TextAlign = ContentAlignment.MiddleCenter,
                Text = SourceStudioBrowser.Text("Loading preview…", "正在載入預覽…")
            };
            Controls.Add(_webView);
            Controls.Add(_status);
        }

        internal void SetHtml(string html)
        {
            html = html ?? String.Empty;
            if (String.Equals(html, _html, StringComparison.Ordinal)) return;
            _html = html;
            if (_ready) Navigate();
            else if (!_initializing) Initialize();
        }

        internal static string PreviewMarkup(string html)
        {
            // Chromium can process connection hints before a resource request is visible
            // to the host. Neutralize link elements before the markup reaches the browser.
            return LinkStart.Replace(html, "<writer-preview-link");
        }

        private async void Initialize()
        {
            _initializing = true;
            try
            {
                var environment = await SourceStudioBrowser.CreateEnvironmentAsync();
                if (IsDisposed || Disposing) return;
                await _webView.EnsureCoreWebView2Async(environment);
                if (IsDisposed || Disposing) return;

                var browser = _webView.CoreWebView2;
                SourceStudioBrowser.Restrict(_webView, false);
                browser.NavigationStarting += (sender, args) =>
                {
                    args.Cancel = !SourceStudioBrowser.IsExpectedNavigation(args, _pendingNavigation);
                    if (args.Cancel) return;
                    _pendingNavigation = null;
                    _navigationId = args.NavigationId;
                };
                browser.WebResourceRequested += ServePreview;
                browser.NavigationCompleted += (sender, args) =>
                {
                    if (_pendingNavigation != null || args.NavigationId != _navigationId) return;
                    if (args.IsSuccess)
                    {
                        _webView.Visible = true;
                        _status.Visible = false;
                    }
                    else ShowError();
                };
                browser.ProcessFailed += (sender, args) =>
                {
                    _ready = false;
                    ShowError();
                };
                _ready = true;
                Navigate();
            }
            catch (Exception ex)
            {
                Trace.WriteLine(ex);
                ShowError();
            }
        }

        private void Navigate()
        {
            _documentUrl = PreviewOrigin + Guid.NewGuid().ToString("N") + ".html";
            _pendingNavigation = _documentUrl;
            try
            {
                _webView.CoreWebView2.Navigate(_documentUrl);
            }
            catch (Exception ex)
            {
                Trace.WriteLine(ex);
                ShowError();
            }
        }

        private void ServePreview(object sender, CoreWebView2WebResourceRequestedEventArgs e)
        {
            Stream body = null;
            if (e.ResourceContext == CoreWebView2WebResourceContext.Document &&
                e.Request.Method == "GET" && String.Equals(e.Request.Uri, _documentUrl, StringComparison.Ordinal))
            {
                string markup = PreviewMarkup(_html);
                body = new MemoryStream(Encoding.UTF8.GetBytes(markup));
            }
            SourceStudioBrowser.Respond(_webView.CoreWebView2, e, body, "text/html; charset=utf-8", Policy);
        }

        private void ShowError()
        {
            if (IsDisposed || Disposing) return;
            _webView.Visible = false;
            _status.Text = SourceStudioBrowser.Text(
                "Preview unavailable. Check that Microsoft Edge WebView2 Runtime is installed.",
                "無法顯示預覽。請確認已安裝 Microsoft Edge WebView2 執行階段。");
            _status.Visible = true;
        }
    }
}
