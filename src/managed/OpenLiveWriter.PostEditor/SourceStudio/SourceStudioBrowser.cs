// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Globalization;
using System.IO;
using System.Threading.Tasks;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;

namespace OpenLiveWriter.PostEditor
{
    internal static class SourceStudioBrowser
    {
        internal static bool IsChinese
        {
            get { return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh"; }
        }

        internal static string Text(string english, string chinese)
        {
            return IsChinese ? chinese : english;
        }

        // The default user data folder sits next to the executable, which is read-only in Program Files.
        internal static Task<CoreWebView2Environment> CreateEnvironmentAsync()
        {
            string folder = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                "OpenLiveWriter", "SourceStudio");
            return CoreWebView2Environment.CreateAsync(null, folder);
        }

        // API navigations report IsUserInitiated, so the host recognizes its own navigation by its exact URL.
        // Redirects and every other address stay blocked.
        internal static bool IsExpectedNavigation(CoreWebView2NavigationStartingEventArgs args, string expectedUrl)
        {
            return expectedUrl != null && !args.IsRedirected && String.Equals(args.Uri, expectedUrl, StringComparison.Ordinal);
        }

        internal static void Restrict(WebView2 view, bool trustedEditor)
        {
            view.AllowExternalDrop = false;
            var browser = view.CoreWebView2;
            var settings = browser.Settings;
            settings.AreHostObjectsAllowed = false;
            settings.IsScriptEnabled = trustedEditor;
            settings.IsWebMessageEnabled = trustedEditor;
            settings.AreDevToolsEnabled = false;
            settings.AreDefaultContextMenusEnabled = false;
            settings.AreBrowserAcceleratorKeysEnabled = false;
            settings.IsStatusBarEnabled = false;
            settings.AreDefaultScriptDialogsEnabled = false;

            browser.FrameNavigationStarting += (sender, args) => args.Cancel = true;
            browser.NewWindowRequested += (sender, args) => args.Handled = true;
            browser.LaunchingExternalUriScheme += (sender, args) => args.Cancel = true;
            browser.PermissionRequested += (sender, args) => args.State = CoreWebView2PermissionState.Deny;
            browser.DownloadStarting += (sender, args) =>
            {
                args.Cancel = true;
                args.Handled = true;
            };
            browser.AddWebResourceRequestedFilter("*", CoreWebView2WebResourceContext.All,
                CoreWebView2WebResourceRequestSourceKinds.All);
        }

        internal static void Respond(CoreWebView2 browser, CoreWebView2WebResourceRequestedEventArgs args,
            Stream body, string contentType, string contentSecurityPolicy)
        {
            const string commonHeaders = "Cache-Control: no-store\r\n" +
                "Referrer-Policy: no-referrer\r\nX-Content-Type-Options: nosniff\r\nX-DNS-Prefetch-Control: off\r\n";
            args.Response = body == null
                ? browser.Environment.CreateWebResourceResponse(null, 403, "Forbidden", commonHeaders)
                : browser.Environment.CreateWebResourceResponse(body, 200, "OK", commonHeaders +
                    "Content-Type: " + contentType + "\r\nContent-Security-Policy: " + contentSecurityPolicy);
        }
    }
}
