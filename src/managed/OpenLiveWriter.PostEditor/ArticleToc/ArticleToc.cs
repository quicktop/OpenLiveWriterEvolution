// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Net;
using System.Text;

namespace OpenLiveWriter.PostEditor
{
    internal enum ArticleTocPosition { Current, Start, BeforeFirstHeading, End }
    internal enum ArticleTocError { None, UnsafeMarkup, NoHeadings, NoLevels, NoTitle, UnsafePosition }

    internal sealed class ArticleToc
    {
        private readonly string _html;
        private readonly ArticleTocMarkup _markup;
        private readonly string _lineBreak;

        internal ArticleToc(string html)
        {
            _html = html ?? string.Empty;
            _markup = ArticleTocMarkup.Read(_html);
            int firstBreak = _html.IndexOfAny(new[] { '\r', '\n' });
            _lineBreak = firstBreak < 0 ? Environment.NewLine
                : _html[firstBreak] == '\r' && firstBreak + 1 < _html.Length && _html[firstBreak + 1] == '\n'
                    ? "\r\n" : _html.Substring(firstBreak, 1);
        }

        internal bool HasToc => _markup != null && _markup.TocStart >= 0;
        internal string ExistingTitle => _markup?.TocTitle;
        internal string ExistingLevels => _markup?.TocLevels;

        internal ArticleTocError TryBuild(string title, bool h2, bool h3, ArticleTocPosition position, out Result result)
        {
            result = null;
            if (_markup == null)
                return ArticleTocError.UnsafeMarkup;
            if (!h2 && !h3)
                return ArticleTocError.NoLevels;
            if (string.IsNullOrWhiteSpace(title))
                return ArticleTocError.NoTitle;

            var headings = _markup.Headings.Where(heading => heading.Level == 2 ? h2 : h3).ToList();
            if (headings.Count == 0)
                return ArticleTocError.NoHeadings;
            if ((position == ArticleTocPosition.Current && !HasToc) ||
                (position == ArticleTocPosition.End && !_markup.CanAppend))
                return ArticleTocError.UnsafePosition;

            var edits = new List<Edit>();
            var entries = CreateEntries(headings, edits);
            string block = Render(title.Trim(), (h2 ? "2" : "") + (h3 ? "3" : ""), entries);
            int start = GetInsertOffset(position, headings[0].Before);
            int replacedLength = 0;

            if (HasToc && (position == ArticleTocPosition.Current || (start >= _markup.TocStart && start <= _markup.TocEnd)))
            {
                start = _markup.TocStart;
                replacedLength = _markup.TocEnd - start;
            }
            else
            {
                if (HasToc)
                    edits.Add(new Edit(_markup.TocStart, _markup.TocEnd - _markup.TocStart, string.Empty));
                if (start > InitialOffset && !IsLineBreak(_html[start - 1]))
                    block = _lineBreak + block;
                if (start < _html.Length || !string.IsNullOrEmpty(_html) && IsLineBreak(_html[_html.Length - 1]))
                    block += _lineBreak;
            }

            edits.Add(new Edit(start, replacedLength, block));
            result = new Result { Html = Apply(edits), Entries = entries };
            return ArticleTocError.None;
        }

        private List<Entry> CreateEntries(List<ArticleTocMarkup.Heading> headings, List<Edit> edits)
        {
            var selectedIds = new HashSet<ArticleTocMarkup.Attribute>(headings.Select(heading => heading.Id));
            var occupied = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var keep = new Dictionary<string, ArticleTocMarkup.Attribute>(StringComparer.OrdinalIgnoreCase);
            foreach (var attribute in _markup.Anchors)
            {
                if (!IsUsableId(attribute.Anchor))
                    continue;
                occupied.Add(attribute.Anchor);
                ArticleTocMarkup.Attribute owner;
                if (!keep.TryGetValue(attribute.Anchor, out owner) || !selectedIds.Contains(attribute))
                    keep[attribute.Anchor] = attribute;
            }

            var roots = new List<Entry>();
            Entry parent = null;
            foreach (var heading in headings)
            {
                string id = heading.Id?.Anchor;
                if (!IsUsableId(id) || keep[id] != heading.Id)
                {
                    id = ReserveId(heading.Text, occupied);
                    var original = heading.Id;
                    if (original == null)
                        edits.Add(new Edit(heading.NameEnd, 0, " id=\"" + id + "\""));
                    else if (original.ValueStart < 0)
                        edits.Add(new Edit(original.NameEnd, 0, "=\"" + id + "\""));
                    else
                        edits.Add(new Edit(original.ValueStart, original.ValueLength, id));
                }

                var entry = new Entry { Text = heading.Text, Id = id };
                if (heading.Level == 2)
                    parent = entry;
                if (heading.Level == 3 && parent != null)
                    parent.Children.Add(entry);
                else
                    roots.Add(entry);
            }
            return roots;
        }

        private static bool IsUsableId(string value)
        {
            return !string.IsNullOrEmpty(value) && !value.Any(c => char.IsWhiteSpace(c) || char.IsControl(c));
        }

        private static string ReserveId(string text, HashSet<string> occupied)
        {
            string normalized;
            try { normalized = text.Normalize().ToLowerInvariant(); }
            catch (ArgumentException) { normalized = text.ToLowerInvariant(); }

            var slug = new StringBuilder();
            var characters = StringInfo.GetTextElementEnumerator(normalized);
            bool separator = false;
            while (slug.Length < 72 && characters.MoveNext())
            {
                string character = characters.GetTextElement();
                UnicodeCategory category = CharUnicodeInfo.GetUnicodeCategory(character, 0);
                if (category <= UnicodeCategory.OtherLetter || category == UnicodeCategory.DecimalDigitNumber ||
                    category == UnicodeCategory.LetterNumber || category == UnicodeCategory.OtherNumber)
                {
                    if (separator && slug.Length > 0)
                        slug.Append('-');
                    slug.Append(character);
                    separator = false;
                }
                else
                {
                    separator = true;
                }
            }
            string basis = slug.Length > 0 ? slug.ToString() : "section";
            string candidate = basis;
            for (int suffix = 2; !occupied.Add(candidate); suffix++)
                candidate = basis + "-" + suffix.ToString(CultureInfo.InvariantCulture);
            return candidate;
        }

        private string Render(string title, string levels, List<Entry> entries)
        {
            var html = new StringBuilder();
            string label = WebUtility.HtmlEncode(title);
            html.Append(ArticleTocMarkup.StartMarker).Append(_lineBreak)
                .Append("<!-- wp:html -->").Append(_lineBreak)
                .Append("<nav class=\"writer-toc\" aria-label=\"").Append(label)
                .Append("\" data-writer-toc-levels=\"").Append(levels).Append("\">").Append(_lineBreak)
                .Append("  <p><strong>").Append(label).Append("</strong></p>").Append(_lineBreak);
            RenderList(html, entries, "  ");
            html.Append("</nav>").Append(_lineBreak).Append("<!-- /wp:html -->").Append(_lineBreak)
                .Append(ArticleTocMarkup.EndMarker);
            return html.ToString();
        }

        private void RenderList(StringBuilder html, List<Entry> entries, string indent)
        {
            html.Append(indent).Append("<ul>").Append(_lineBreak);
            foreach (Entry entry in entries)
            {
                html.Append(indent).Append("  <li><a href=\"#").Append(EncodeFragment(entry.Id)).Append("\">")
                    .Append(WebUtility.HtmlEncode(entry.Text)).Append("</a>");
                if (entry.Children.Count > 0)
                {
                    html.Append(_lineBreak);
                    RenderList(html, entry.Children, indent + "    ");
                    html.Append(indent).Append("  ");
                }
                html.Append("</li>").Append(_lineBreak);
            }
            html.Append(indent).Append("</ul>").Append(_lineBreak);
        }

        private static string EncodeFragment(string id)
        {
            var fragment = new StringBuilder();
            foreach (byte value in Encoding.UTF8.GetBytes(id))
            {
                char c = (char)value;
                if ((c >= 'a' && c <= 'z') || (c >= 'A' && c <= 'Z') || (c >= '0' && c <= '9') ||
                    c == '-' || c == '.' || c == '_' || c == '~')
                    fragment.Append(c);
                else
                    fragment.Append('%').Append(value.ToString("X2", CultureInfo.InvariantCulture));
            }
            return fragment.ToString();
        }

        private int GetInsertOffset(ArticleTocPosition position, int firstHeading)
        {
            switch (position)
            {
                case ArticleTocPosition.Current: return _markup.TocStart;
                case ArticleTocPosition.Start: return InitialOffset;
                case ArticleTocPosition.End: return _html.Length;
                default:
                    int start = firstHeading;
                    while (start > InitialOffset && (_html[start - 1] == ' ' || _html[start - 1] == '\t'))
                        start--;
                    return start == InitialOffset || IsLineBreak(_html[start - 1]) ? start : firstHeading;
            }
        }

        private int InitialOffset => _html.Length > 0 && _html[0] == '\uFEFF' ? 1 : 0;

        private static bool IsLineBreak(char c) => c == '\r' || c == '\n';

        private string Apply(List<Edit> edits)
        {
            var output = new StringBuilder(_html.Length);
            int cursor = 0;
            foreach (Edit edit in edits.OrderBy(item => item.Start))
            {
                output.Append(_html, cursor, edit.Start - cursor).Append(edit.Text);
                cursor = edit.Start + edit.Length;
            }
            return output.Append(_html, cursor, _html.Length - cursor).ToString();
        }

        private sealed class Edit
        {
            internal readonly int Start;
            internal readonly int Length;
            internal readonly string Text;

            internal Edit(int start, int length, string text)
            {
                Start = start;
                Length = length;
                Text = text;
            }
        }

        internal sealed class Result
        {
            internal string Html;
            internal List<Entry> Entries;
        }

        internal sealed class Entry
        {
            internal string Text;
            internal string Id;
            internal readonly List<Entry> Children = new List<Entry>();
        }
    }
}
