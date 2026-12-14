// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;

namespace OpenLiveWriter.PostEditor.RustHtml
{
    internal enum RustHtmlOutcome
    {
        /// <summary>olw_html.dll is not installed or could not be loaded.</summary>
        Unavailable,
        /// <summary>The engine failed or answered something unusable; nothing may be applied.</summary>
        Failed,
        /// <summary>The structure is uncertain; the original is kept as written.</summary>
        Refused,
        /// <summary>Nothing to change.</summary>
        Unchanged,
        /// <summary>Html holds a result that differs from the original in whitespace only.</summary>
        Formatted
    }

    internal sealed class RustHtmlResult
    {
        internal RustHtmlResult(RustHtmlOutcome outcome, RustHtmlReport report, string html)
        {
            Outcome = outcome;
            Report = report;
            Html = html;
        }

        internal RustHtmlOutcome Outcome { get; private set; }

        /// <summary>The engine's analysis, or null when unavailable or failed.</summary>
        internal RustHtmlReport Report { get; private set; }

        /// <summary>The formatted document when Formatted; otherwise the original, unchanged.</summary>
        internal string Html { get; private set; }
    }

    /// <summary>
    /// Host-side rules around the Rust engine. The engine already refuses uncertain documents and
    /// checks itself; this class independently rejects any result whose non-whitespace characters
    /// differ from the original, so a faulty DLL can never change post content.
    /// </summary>
    internal static class RustHtmlFormatter
    {
        internal static RustHtmlResult Analyze(IRustHtmlEngine engine, string html)
        {
            return Execute(engine, "analyze", null, html);
        }

        internal static RustHtmlResult Format(IRustHtmlEngine engine, string html, RustHtmlOptions options)
        {
            return Execute(engine, "format", options ?? new RustHtmlOptions(), html);
        }

        private static RustHtmlResult Execute(IRustHtmlEngine engine, string operation, RustHtmlOptions options, string html)
        {
            html = html ?? String.Empty;
            if (engine == null)
                return new RustHtmlResult(RustHtmlOutcome.Unavailable, null, html);
            if (HasLoneSurrogate(html))
                return new RustHtmlResult(RustHtmlOutcome.Failed, null, html);

            RustHtmlReport report;
            try
            {
                report = RustHtmlReport.Parse(engine.Run(RustHtmlReport.BuildRequest(operation, options, html)));
            }
            catch (Exception ex)
            {
                System.Diagnostics.Trace.WriteLine("Rust HTML engine failed: " + ex);
                report = null;
            }
            if (report == null)
                return new RustHtmlResult(RustHtmlOutcome.Failed, null, html);

            switch (report.Status)
            {
                case "ok":
                case "unchanged":
                    return new RustHtmlResult(RustHtmlOutcome.Unchanged, report, html);
                case "uncertain":
                case "refused":
                    return new RustHtmlResult(RustHtmlOutcome.Refused, report, html);
                case "formatted":
                    if (report.Body == null || report.Body == html)
                        return new RustHtmlResult(RustHtmlOutcome.Unchanged, report, html);
                    if (!OnlyWhitespaceDiffers(html, report.Body))
                        return new RustHtmlResult(RustHtmlOutcome.Failed, report, html);
                    return new RustHtmlResult(RustHtmlOutcome.Formatted, report, report.Body);
                default:
                    return new RustHtmlResult(RustHtmlOutcome.Failed, report, html);
            }
        }

        /// <summary>HTML whitespace: space, tab, LF, CR and form feed. NBSP is content.</summary>
        internal static bool IsHtmlSpace(char c)
        {
            return c == ' ' || c == '\t' || c == '\n' || c == '\r' || c == '\f';
        }

        /// <summary>True when both strings hold the same characters once HTML whitespace is ignored.</summary>
        internal static bool OnlyWhitespaceDiffers(string original, string result)
        {
            if (original == null || result == null)
                return false;
            int i = 0, j = 0;
            while (true)
            {
                while (i < original.Length && IsHtmlSpace(original[i]))
                    i++;
                while (j < result.Length && IsHtmlSpace(result[j]))
                    j++;
                if (i == original.Length || j == result.Length)
                    return i == original.Length && j == result.Length;
                if (original[i] != result[j])
                    return false;
                i++;
                j++;
            }
        }

        internal static bool HasLoneSurrogate(string text)
        {
            for (int i = 0; i < text.Length; i++)
            {
                if (Char.IsHighSurrogate(text[i]))
                {
                    if (i + 1 >= text.Length || !Char.IsLowSurrogate(text[i + 1]))
                        return true;
                    i++;
                }
                else if (Char.IsLowSurrogate(text[i]))
                    return true;
            }
            return false;
        }
    }
}
