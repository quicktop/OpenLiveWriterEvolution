// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net;
using System.Text.RegularExpressions;
using OpenLiveWriter.HtmlParser.Parser;
using HtmlText = OpenLiveWriter.HtmlParser.Parser.Text;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class ArticleComponentTemplate
    {
        internal const string SelectionField = "selectedText";
        internal const int MaxNameLength = 100;
        internal const int MaxHtmlLength = 48 * 1024;

        private static readonly Regex Placeholder = new Regex(@"\{\{\s*(?<name>[\p{L}_][\p{L}\p{Nd}_-]{0,39})\s*\}\}|\{\{");
        private static readonly Regex Attribute = new Regex(
            @"\G[ \t\r\n\f]+(?<name>[a-zA-Z_:][a-zA-Z0-9_.:-]*)(?:[ \t\r\n\f]*=[ \t\r\n\f]*(?:""(?<quoted>[^""]*)""|'(?<quoted>[^']*)'|[^ \t\r\n\f""'=<>]+))?");

        internal ArticleComponentTemplate(string name, string html)
        {
            Name = (name ?? string.Empty).Trim();
            if (Name.Length == 0 || Name.Length > MaxNameLength || Name.Any(char.IsControl))
                throw new ArgumentException(ArticleComponentText.Get(
                    "Enter a template name of 1–100 characters on one line.", "請輸入 1 至 100 個字元的單行範本名稱。"));
            if (string.IsNullOrWhiteSpace(html) || html.Length > MaxHtmlLength)
                throw new ArgumentException(ArticleComponentText.Get(
                    "Enter between 1 and 49,152 characters of template HTML.", "請輸入 1 至 49,152 個字元的範本 HTML。"));

            Html = html;
            Fields = ReadFields(html).AsReadOnly();
        }

        internal string Name { get; }
        internal string Html { get; }
        internal IReadOnlyList<ArticleComponentField> Fields { get; }

        internal string Render(IReadOnlyDictionary<string, string> values, string selectedText)
        {
            var encoded = new Dictionary<string, string>(StringComparer.Ordinal);
            foreach (ArticleComponentField field in Fields)
            {
                string value;
                if (!values.TryGetValue(field.Name, out value))
                    value = field.Name == SelectionField ? selectedText : string.Empty;
                if (field.IsUrl)
                    value = RequireWebUrl(value, field.Name);
                encoded.Add(field.Name, WebUtility.HtmlEncode(value ?? string.Empty));
            }

            return Placeholder.Replace(Html, match => encoded[match.Groups["name"].Value]);
        }

        private static List<ArticleComponentField> ReadFields(string html)
        {
            var names = new List<string>();
            var urlFields = new HashSet<string>(StringComparer.Ordinal);
            var parser = new SimpleHtmlParser(html);
            Match token = Placeholder.Match(html);
            for (Element element = parser.Next(); token.Success && element != null; element = parser.Next())
            {
                int end = element.Offset + element.Length;
                while (token.Success && token.Index < end)
                {
                    Group name = token.Groups["name"];
                    if (!name.Success)
                        throw new ArgumentException(ArticleComponentText.Get(
                            "Use {{FieldName}} with a name up to 40 characters. Start with a letter or underscore, then use letters, digits, hyphens or underscores.",
                            "請使用 {{欄位名稱}}，名稱最多 40 個字元。開頭請用字母、中文字或底線，其餘可加數字或連字號。"));

                    if (token.Index < element.Offset || token.Index + token.Length > end)
                        throw InvalidPosition(name.Value);
                    if (!(element is HtmlText) || !IsTextPosition(html, element.Offset, token.Index))
                    {
                        if (!(element is BeginTag tag) || !IsAttributePosition(tag, token, out bool url))
                            throw InvalidPosition(name.Value);
                        if (url)
                            urlFields.Add(name.Value);
                    }

                    if (!names.Contains(name.Value))
                        names.Add(name.Value);
                    if (names.Count > 32)
                        throw new ArgumentException(ArticleComponentText.Get(
                            "Each template can have up to 32 fields.", "每個範本最多可有 32 個欄位。"));
                    token = token.NextMatch();
                }
            }

            if (token.Success)
                throw InvalidPosition(token.Value);
            return names.Select(name => new ArticleComponentField(name, urlFields.Contains(name))).ToList();
        }

        private static bool IsTextPosition(string html, int start, int index)
        {
            // An apparent text token immediately after a bare '<' could become a tag name.
            for (int i = index - 1; i >= start; i--)
            {
                if (html[i] == '<')
                    return false;
                if (html[i] == '>')
                    break;
            }
            return true;
        }

        private static bool IsAttributePosition(BeginTag tag, Match token, out bool url)
        {
            url = false;
            if (tag.HasResidue || tag.Unterminated)
                return false;

            int start = token.Index - tag.Offset;
            for (Match match = Attribute.Match(tag.RawText, tag.Name.Length + 1); match.Success; match = match.NextMatch())
            {
                Group value = match.Groups["quoted"];
                if (!value.Success || start < value.Index || start + token.Length > value.Index + value.Length)
                    continue;

                string name = match.Groups["name"].Value.ToLowerInvariant();
                url = (tag.NameEquals("a") && name == "href") || (tag.NameEquals("img") && name == "src");
                return url ? start == value.Index && token.Length == value.Length : name == "alt" || name == "title";
            }
            return false;
        }

        private static ArgumentException InvalidPosition(string name)
        {
            return new ArgumentException(string.Format(CultureInfo.CurrentCulture, ArticleComponentText.Get(
                "Field {0} must be in text, a quoted alt or title attribute, or the entire quoted link or image URL.",
                "欄位 {0} 必須位於文字、加引號的 alt 或 title 屬性，或作為加引號的完整連結或圖片網址。"), name));
        }

        private static string RequireWebUrl(string value, string field)
        {
            string url = (value ?? string.Empty).Trim(' ');
            if ((url.StartsWith("https://", StringComparison.OrdinalIgnoreCase) ||
                 url.StartsWith("http://", StringComparison.OrdinalIgnoreCase)) &&
                !url.Any(ch => char.IsWhiteSpace(ch) || char.IsControl(ch) || ch == '\\') &&
                Uri.TryCreate(url, UriKind.Absolute, out Uri parsed) &&
                parsed.Host.Length > 0 && parsed.UserInfo.Length == 0 && parsed.IsWellFormedOriginalString())
            {
                return url;
            }

            throw new ArgumentException(string.Format(CultureInfo.CurrentCulture, ArticleComponentText.Get(
                "Enter a valid HTTP or HTTPS address for {0}.", "請為 {0} 輸入有效的 HTTP 或 HTTPS 網址。"), field));
        }
    }

    internal sealed class ArticleComponentField
    {
        internal ArticleComponentField(string name, bool isUrl)
        {
            Name = name;
            IsUrl = isUrl;
        }

        internal string Name { get; }
        internal bool IsUrl { get; }
    }

    internal static class ArticleComponentText
    {
        internal static string Get(string english, string chinese)
        {
            return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh" ? chinese : english;
        }
    }
}
