// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Text;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using OpenLiveWriter.Api;
using OpenLiveWriter.ApplicationFramework;
using OpenLiveWriter.BlogClient.Detection;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.HtmlEditor;
using OpenLiveWriter.HtmlParser.Parser;
using OpenLiveWriter.Localization;

namespace OpenLiveWriter.PostEditor.PostHtmlEditing
{
    internal class BlogPostWebViewPreviewEditorControl : WebViewEditorBase
    {
        private string _lastTitle = String.Empty;
        private string _lastBodyHtml = String.Empty;
        private bool _webViewUnavailable;

        public BlogPostWebViewPreviewEditorControl(CommandManager commandManager) : base(commandManager)
        {
            Name = "BlogPostWebViewPreviewEditorControl";
            AccessibleName = "Web Preview";
        }

        public override void LoadHtmlFragment(string title, string postBodyHtml, string baseUrl, BlogEditingTemplate editingTemplate)
        {
            _lastTitle = title ?? String.Empty;
            _lastBodyHtml = postBodyHtml ?? String.Empty;

            string titleHtml = HtmlUtils.EscapeEntities(_lastTitle);
            string postHtml = editingTemplate.ApplyTemplateToPostHtml(_lastTitle, titleHtml, _lastBodyHtml);
            postHtml = InsertBaseTag(postHtml, baseUrl);

            string documentPath = TempFileManager.Instance.CreateTempFile("preview.htm");
            using (StreamWriter streamWriter = new StreamWriter(documentPath, false, Encoding.UTF8))
                streamWriter.Write(postHtml);

            NavigateToPreviewFile(documentPath);
        }

        private static string InsertBaseTag(string postHtml, string baseUrl)
        {
            if (String.IsNullOrEmpty(baseUrl))
                return postHtml;

            string baseTag = String.Format(CultureInfo.InvariantCulture, "<base href=\"{0}\">", HtmlUtils.EscapeEntities(baseUrl));
            int headClose = postHtml.IndexOf("</head>", StringComparison.OrdinalIgnoreCase);
            if (headClose >= 0)
                return postHtml.Insert(headClose, baseTag);

            return postHtml;
        }

        private async void NavigateToPreviewFile(string documentPath)
        {
            if (_webViewUnavailable)
                return;

            try
            {
                if (_webView.CoreWebView2 == null)
                {
                    string userDataFolder = Path.Combine(ApplicationEnvironment.ApplicationDataDirectory, "WebView2");
                    CoreWebView2Environment environment = await CoreWebView2Environment.CreateAsync(null, userDataFolder);
                    await _webView.EnsureCoreWebView2Async(environment);
                    _webView.CoreWebView2.Settings.AreDevToolsEnabled = false;
                    _webView.CoreWebView2.Settings.AreDefaultContextMenusEnabled = true;
                    _webView.CoreWebView2.Settings.IsStatusBarEnabled = false;
                }

                _webView.CoreWebView2.Navigate(new Uri(documentPath).AbsoluteUri);
            }
            catch (Exception ex)
            {
                _webViewUnavailable = true;
                Trace.WriteLine("WebView2 preview failed; falling back to blank preview. " + ex);
            }
        }

        public override void LoadHtmlFile(string filePath)
        {
            NavigateToPreviewFile(filePath);
        }
    }
}
