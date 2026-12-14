// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Text;

namespace OpenLiveWriter.PostEditor.RustHtml
{
    internal enum RustHtmlIndent
    {
        TwoSpaces,
        FourSpaces,
        Tab
    }

    internal sealed class RustHtmlOptions
    {
        internal RustHtmlIndent Indent = RustHtmlIndent.TwoSpaces;

        /// <summary>Also break between adjacent block tags that had no whitespace. Off by default.</summary>
        internal bool InsertBreaks;
    }

    internal struct RustHtmlIssue
    {
        internal RustHtmlIssue(string code, int line)
        {
            Code = code;
            Line = line;
        }

        internal readonly string Code;
        internal readonly int Line;
    }

    /// <summary>Parsed response envelope from olw_html.dll (see src/rust/html/src/envelope.rs).</summary>
    internal sealed class RustHtmlReport
    {
        internal const string Magic = "OLWHTML/1";

        private readonly Dictionary<string, int> _counts = new Dictionary<string, int>(StringComparer.Ordinal);

        internal string Status { get; private set; }
        internal List<RustHtmlIssue> Issues { get; private set; }

        /// <summary>The formatted document, present only when Status is "formatted".</summary>
        internal string Body { get; private set; }

        internal int Count(string key)
        {
            int value;
            return _counts.TryGetValue(key, out value) ? value : 0;
        }

        internal static string BuildRequest(string operation, RustHtmlOptions options, string html)
        {
            var request = new StringBuilder(Magic.Length + 40 + (html == null ? 0 : html.Length));
            request.Append(Magic).Append('\n');
            request.Append("op=").Append(operation).Append('\n');
            if (options != null)
            {
                string indent = options.Indent == RustHtmlIndent.Tab ? "tab" : options.Indent == RustHtmlIndent.FourSpaces ? "4" : "2";
                request.Append("indent=").Append(indent).Append('\n');
                request.Append("breaks=").Append(options.InsertBreaks ? '1' : '0').Append('\n');
            }
            request.Append('\n').Append(html);
            return request.ToString();
        }

        /// <summary>Parses a response, or returns null when it is not a well-formed envelope.</summary>
        internal static RustHtmlReport Parse(string response)
        {
            if (response == null || !response.StartsWith(Magic + "\n", StringComparison.Ordinal))
                return null;
            int headerStart = Magic.Length + 1;
            int end = response.IndexOf("\n\n", headerStart - 1, StringComparison.Ordinal);
            if (end < 0)
                return null;
            var report = new RustHtmlReport { Issues = new List<RustHtmlIssue>() };
            string header = end < headerStart ? String.Empty : response.Substring(headerStart, end - headerStart);
            foreach (string line in header.Split(new[] { '\n' }, StringSplitOptions.RemoveEmptyEntries))
            {
                int eq = line.IndexOf('=');
                if (eq <= 0)
                    return null;
                string key = line.Substring(0, eq), value = line.Substring(eq + 1);
                int number;
                if (key == "status")
                    report.Status = value;
                else if (key == "issue")
                {
                    int space = value.LastIndexOf(' ');
                    int issueLine;
                    if (space <= 0 || !Int32.TryParse(value.Substring(space + 1), NumberStyles.None, CultureInfo.InvariantCulture, out issueLine))
                        return null;
                    report.Issues.Add(new RustHtmlIssue(value.Substring(0, space), issueLine));
                }
                else if (Int32.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out number))
                    report._counts[key] = number;
            }
            if (String.IsNullOrEmpty(report.Status))
                return null;
            string body = response.Substring(end + 2);
            report.Body = report.Status == "formatted" ? body : null;
            return report;
        }
    }

    /// <summary>Bilingual strings for the tool, following the editor's UI culture.</summary>
    internal static class RustHtmlText
    {
        /// <summary>Every issue code the Rust engine can report.</summary>
        internal static readonly string[] IssueCodes =
        {
            "unterminated-tag", "unterminated-comment", "unterminated-raw-text", "bogus-markup", "plaintext",
            "foreign-content", "document-frame", "unexpected-end-tag", "mismatched-end-tag", "unclosed-element",
            "self-closing-non-void", "implicit-close", "table-content", "malformed-block-comment",
            "unbalanced-block", "unclosed-block", "self-check"
        };

        internal static bool Chinese
        {
            get { return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh"; }
        }

        internal static string Local(string zh, string en)
        {
            return Chinese ? zh : en;
        }

        internal static string Issue(string code, bool zh)
        {
            switch (code)
            {
                case "unterminated-tag": return zh ? "標籤沒有結束（缺少 > 或引號）" : "A tag is not terminated (missing > or quote)";
                case "unterminated-comment": return zh ? "註解沒有結束（缺少 -->）" : "A comment is not terminated (missing -->)";
                case "unterminated-raw-text": return zh ? "script、style 或 textarea 沒有結束標籤" : "A script, style or textarea has no end tag";
                case "bogus-markup": return zh ? "瀏覽器會捨棄或改寫的標記（如 <? ?>、</>、異常註解）" : "Markup a browser drops or rewrites (such as <? ?>, </> or malformed comments)";
                case "plaintext": return zh ? "含有 <plaintext>" : "Contains <plaintext>";
                case "foreign-content": return zh ? "SVG／MathML 內含 HTML 元素" : "HTML elements inside SVG or MathML";
                case "document-frame": return zh ? "含有 html、head、body 或 doctype" : "Contains html, head, body or a doctype";
                case "unexpected-end-tag": return zh ? "多出沒有對應開頭的結束標籤" : "An end tag has no matching start tag";
                case "mismatched-end-tag": return zh ? "結束標籤順序不相符" : "End tags are out of order";
                case "unclosed-element": return zh ? "元素沒有結束標籤" : "An element has no end tag";
                case "self-closing-non-void": return zh ? "非空元素使用了 /> 自我結束" : "A non-void element uses />";
                case "implicit-close": return zh ? "瀏覽器會自動關閉元素（如 <p> 內放區塊、<li> 未結束）" : "The browser closes an element implicitly (such as a block inside <p> or an unclosed <li>)";
                case "table-content": return zh ? "表格結構會被瀏覽器搬移" : "The browser would move content out of the table structure";
                case "malformed-block-comment": return zh ? "Gutenberg 區塊註解格式錯誤" : "A Gutenberg block comment is malformed";
                case "unbalanced-block": return zh ? "Gutenberg 區塊開始與結束不對稱" : "Gutenberg block delimiters do not match";
                case "unclosed-block": return zh ? "Gutenberg 區塊沒有結束註解" : "A Gutenberg block has no closing comment";
                case "self-check": return zh ? "格式化結果未通過自我驗證" : "The formatted result failed its self-check";
                default: return zh ? "無法確認的結構：" + code : "Uncertain structure: " + code;
            }
        }
    }
}
