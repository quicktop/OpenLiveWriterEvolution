// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Net;
using System.Text;
using System.Text.RegularExpressions;

namespace OpenLiveWriter.PostEditor
{
    // This reader tracks source offsets. The editor never serializes the author's markup.
    internal sealed class ArticleTocMarkup
    {
        internal const string StartMarker = "<!-- writer-toc:start -->";
        internal const string EndMarker = "<!-- writer-toc:end -->";

        private static readonly HashSet<string> VoidTags = Names("area base br col embed hr img input keygen link meta param source track wbr");
        private static readonly HashSet<string> RawTags = Names("iframe noembed noframes noscript script style textarea title xmp");
        private static readonly HashSet<string> ExcludedTags = Names("canvas code datalist math nav pre select svg template");
        private static readonly HashSet<string> TableTags = Names("table tbody thead tfoot tr colgroup");
        private static readonly HashSet<string> TableContentTags = Names("td th caption");
        private static readonly HashSet<string> OptionalEndTags = Names("p li dt dd rt rp optgroup option colgroup thead tbody tfoot tr td th");
        private static readonly HashSet<string> ParagraphBreaks = Names(
            "address article aside blockquote details dialog div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr main menu nav ol p pre search section table ul");
        private static readonly HashSet<string> HeadingInlineTags = Names(
            "a abbr b bdi bdo br cite code data del dfn em i img ins kbd mark q rp rt ruby s samp small span strong sub sup time u var wbr");
        private static readonly Regex BlockMarker = new Regex(@"^\s*(?<end>/)?wp:(?<name>[a-z0-9_-]+(?:/[a-z0-9_-]+)?)(?=\s|$)", RegexOptions.CultureInvariant);
        private static readonly Regex Spaces = new Regex(@"[\s\u200B\uFEFF]+", RegexOptions.CultureInvariant);
        private static readonly Regex LegacyAttributeReference = new Regex(
            @"&#(?:[xX][0-9a-fA-F]+|[0-9]+);?|&[A-Za-z][A-Za-z0-9]*;|&(?:amp|AMP|lt|LT|gt|GT|quot|QUOT|nbsp|copy|reg)(?![A-Za-z0-9=;])",
            RegexOptions.CultureInvariant);

        internal readonly List<Heading> Headings = new List<Heading>();
        internal readonly List<Attribute> Anchors = new List<Attribute>();
        internal int TocStart = -1;
        internal int TocEnd = -1;
        internal string TocTitle;
        internal string TocLevels;
        internal bool CanAppend => _elements.Count == 0;

        private readonly string _html;
        private readonly List<Tag> _elements = new List<Tag>();
        private readonly Stack<string> _blocks = new Stack<string>();
        private int _outerBlockStart;
        private bool _tocNavSeen;
        private bool _unsafeTocText;
        private PendingHeading _heading;

        private ArticleTocMarkup(string html)
        {
            _html = html;
        }

        internal static ArticleTocMarkup Read(string html)
        {
            var markup = new ArticleTocMarkup(html);
            return markup.Scan() ? markup : null;
        }

        private bool Scan()
        {
            int cursor = 0;
            while (cursor < _html.Length)
            {
                int start = _html.IndexOf('<', cursor);
                if (start < 0)
                {
                    AppendText(cursor, _html.Length);
                    break;
                }

                AppendText(cursor, start);
                if (At(start, "<!--"))
                {
                    int end = _html.IndexOf("--", start + 4, StringComparison.Ordinal);
                    // Alternate comment endings and stray double hyphens make the boundary ambiguous.
                    while (end >= 0 && !At(end, "-->") && !At(end, "--!>"))
                        end = _html.IndexOf("--", end + 1, StringComparison.Ordinal);
                    if (end < 0 || !At(end, "-->") || At(start + 4, ">") || At(start + 4, "->"))
                        return false;
                    cursor = end + 3;
                    if (!ReadComment(start, cursor))
                        return false;
                    continue;
                }

                if (At(start, "<![CDATA[") && InForeignContent())
                {
                    int end = _html.IndexOf("]]>", start + 9, StringComparison.Ordinal);
                    if (end < 0)
                        return false;
                    cursor = end + 3;
                    continue;
                }

                if (start + 1 < _html.Length && (_html[start + 1] == '!' || _html[start + 1] == '?'))
                    return false;

                bool closing = At(start, "</");
                int nameStart = start + (closing ? 2 : 1);
                if (nameStart >= _html.Length || !IsAsciiLetter(_html[nameStart]))
                {
                    if (closing)
                        return false;
                    AppendText(start, start + 1);
                    cursor = start + 1;
                    continue;
                }

                Tag tag = ReadTag(start, nameStart, closing);
                if (tag == null || tag.Name == "html" || tag.Name == "head" || tag.Name == "body" || tag.Name == "plaintext")
                    return false;
                cursor = tag.End;
                if (closing)
                {
                    if (!Close(tag.Name))
                        return false;
                    continue;
                }

                if (!Open(tag))
                    return false;
                if (RawTags.Contains(tag.Name) && !tag.Foreign)
                {
                    int close = FindRawEnd(tag);
                    if (close < 0)
                        return false;
                    cursor = close;
                }
            }

            return !_unsafeTocText && _heading == null && _blocks.Count == 0 &&
                (TocStart < 0 || TocEnd >= 0) &&
                (_elements.Count == 0 || _elements.Count == 1 && _elements[0].Name == "p");
        }

        private bool ReadComment(int start, int end)
        {
            if (end - start == StartMarker.Length && At(start, StartMarker))
            {
                if (TocStart >= 0 || _elements.Count != 0 || _blocks.Count != 0)
                    return false;
                TocStart = start;
                return true;
            }

            if (end - start == EndMarker.Length && At(start, EndMarker))
            {
                if (!InToc || !_tocNavSeen || _elements.Count != 0 || _blocks.Count != 0)
                    return false;
                TocEnd = end;
                return true;
            }

            if (InForeignContent() || _elements.Exists(tag => tag.Name == "template"))
                return true;
            string content = _html.Substring(start + 4, end - start - 7);
            Match block = BlockMarker.Match(content);
            if (!block.Success)
                return !InToc || _elements.Count != 0;

            string name = block.Groups["name"].Value;
            if (block.Groups["end"].Success)
                return _blocks.Count > 0 && _blocks.Pop() == name;
            if (InToc && _elements.Count == 0 && (name != "html" || _blocks.Count != 0 || _tocNavSeen))
                return false;
            if (content.TrimEnd().EndsWith("/", StringComparison.Ordinal))
                return true;
            if (_blocks.Count == 0)
                _outerBlockStart = start;
            _blocks.Push(name);
            return true;
        }

        private bool Open(Tag tag)
        {
            tag.Boundary = _elements.Count == 0 ? tag.Start : _elements[0].Boundary;
            if (_blocks.Count > 0)
                tag.Boundary = Math.Min(tag.Boundary, _outerBlockStart);
            tag.Foreign = InForeignContent() || tag.Name == "svg" || tag.Name == "math";
            if (!tag.Foreign)
                CloseOptionalBefore(tag.Name);

            if (InToc && _elements.Count == 0)
            {
                if (_tocNavSeen || tag.Name != "nav" || AttributeValue(tag, "class") != "writer-toc")
                    return false;
                _tocNavSeen = true;
                TocTitle = AttributeValue(tag, "aria-label");
                TocLevels = AttributeValue(tag, "data-writer-toc-levels");
            }

            foreach (Attribute attribute in tag.Attributes)
            {
                if (attribute.Name == "id" || (tag.Name == "a" && attribute.Name == "name"))
                {
                    if (!ReadAnchor(attribute))
                        return false;
                    if (!InToc)
                        Anchors.Add(attribute);
                }
            }

            if (_heading != null && !HeadingInlineTags.Contains(tag.Name))
                _heading.Valid = false;

            tag.ExcludesText = RawTags.Contains(tag.Name) || tag.Attributes.Exists(attribute => attribute.Name == "hidden" ||
                    (attribute.Name == "aria-hidden" && string.Equals(WebUtility.HtmlDecode(attribute.Value), "true", StringComparison.OrdinalIgnoreCase)));
            tag.ExcludesHeading = ExcludedTags.Contains(tag.Name) || tag.ExcludesText;
            int level = tag.Name == "h2" ? 2 : tag.Name == "h3" ? 3 : 0;
            if (level > 0 && _heading != null)
                return false;
            if (level > 0 && !tag.ExcludesHeading && !tag.Foreign && !InToc && CanReadHeading())
            {
                if (tag.SelfClosing)
                    return false;
                _heading = new PendingHeading { Tag = tag, Level = level, Valid = true };
            }

            if (_heading != null && (tag.Name == "br" || tag.Name == "wbr"))
                _heading.Text.Append(' ');
            if (!(tag.Foreign ? tag.SelfClosing : VoidTags.Contains(tag.Name)))
                _elements.Add(tag);
            return true;
        }

        private bool Close(string name)
        {
            int index = _elements.FindLastIndex(tag => tag.Name == name);
            if (index < 0)
                return false;
            for (int i = _elements.Count - 1; i > index; i--)
            {
                if (_elements[i].Foreign || !OptionalEndTags.Contains(_elements[i].Name))
                    return false;
            }

            Tag closing = _elements[index];
            _elements.RemoveRange(index, _elements.Count - index);
            if (_heading?.Tag != closing)
                return true;

            string text = Spaces.Replace(_heading.Text.ToString(), " ").Trim();
            if (_heading.Valid && text.Length > 0)
            {
                if (closing.Attributes.FindAll(attribute => attribute.Name == "id").Count > 1)
                    return false;
                Headings.Add(new Heading
                {
                    Level = _heading.Level,
                    Before = closing.Boundary,
                    NameEnd = closing.NameEnd,
                    Id = closing.Attributes.Find(attribute => attribute.Name == "id"),
                    Text = text
                });
            }
            _heading = null;
            return true;
        }

        private bool CanReadHeading()
        {
            bool tableContent = false;
            for (int i = _elements.Count - 1; i >= 0; i--)
            {
                Tag tag = _elements[i];
                if (tag.ExcludesHeading || (TableTags.Contains(tag.Name) && !tableContent))
                    return false;
                if (TableContentTags.Contains(tag.Name))
                    tableContent = true;
            }
            return true;
        }

        private void CloseOptionalBefore(string name)
        {
            while (_elements.Count > 0)
            {
                string last = _elements[_elements.Count - 1].Name;
                if (!CanOmitEnd(last, name))
                    return;
                _elements.RemoveAt(_elements.Count - 1);
            }
        }

        private static bool CanOmitEnd(string last, string next)
        {
            switch (last)
            {
                case "p": return ParagraphBreaks.Contains(next) || next == "li" || next == "dd" || next == "dt";
                case "li": return next == "li";
                case "dd":
                case "dt": return next == "dd" || next == "dt";
                case "rt":
                case "rp": return next == "rt" || next == "rp";
                case "option": return next == "option" || next == "optgroup";
                case "optgroup": return next == "optgroup";
                case "colgroup": return next != "col";
                case "thead":
                case "tbody":
                case "tfoot": return next == "thead" || next == "tbody" || next == "tfoot";
                case "tr": return next == "tr" || next == "thead" || next == "tbody" || next == "tfoot";
                case "td":
                case "th": return next == "td" || next == "th" || next == "tr" || next == "thead" || next == "tbody" || next == "tfoot";
                default: return false;
            }
        }

        private Tag ReadTag(int start, int cursor, bool closing)
        {
            int nameStart = cursor;
            while (cursor < _html.Length && !IsHtmlSpace(_html[cursor]) && _html[cursor] != '>' && _html[cursor] != '/')
            {
                if (!IsAttributeNameCharacter(_html[cursor]))
                    return null;
                cursor++;
            }
            var tag = new Tag { Start = start, NameEnd = cursor, Name = _html.Substring(nameStart, cursor - nameStart).ToLowerInvariant() };
            while (cursor < _html.Length)
            {
                SkipSpaces(ref cursor);
                if (cursor >= _html.Length)
                    break;
                if (_html[cursor] == '>' || (!closing && At(cursor, "/>")))
                {
                    tag.SelfClosing = _html[cursor] == '/';
                    tag.End = cursor + (tag.SelfClosing ? 2 : 1);
                    return tag;
                }
                if (closing)
                    return null;
                Attribute attribute = ReadAttribute(ref cursor);
                if (attribute == null)
                    return null;
                tag.Attributes.Add(attribute);
            }
            return null;
        }

        private Attribute ReadAttribute(ref int cursor)
        {
            int start = cursor;
            while (cursor < _html.Length && IsAttributeNameCharacter(_html[cursor]))
                cursor++;
            if (cursor == start)
                return null;

            var attribute = new Attribute { Name = _html.Substring(start, cursor - start).ToLowerInvariant(), NameEnd = cursor };
            SkipSpaces(ref cursor);
            if (cursor >= _html.Length || _html[cursor] != '=')
                return attribute;

            cursor++;
            SkipSpaces(ref cursor);
            if (cursor >= _html.Length)
                return null;
            char quote = _html[cursor] == '\'' || _html[cursor] == '"' ? _html[cursor++] : '\0';
            attribute.ValueStart = cursor;
            if (quote != '\0')
            {
                cursor = _html.IndexOf(quote, cursor);
                if (cursor < 0)
                    return null;
            }
            else
            {
                while (cursor < _html.Length && !IsHtmlSpace(_html[cursor]) && _html[cursor] != '>')
                {
                    if (_html[cursor] == '"' || _html[cursor] == '\'' || _html[cursor] == '<' || _html[cursor] == '=' || _html[cursor] == '`')
                        return null;
                    cursor++;
                }
                if (cursor == attribute.ValueStart)
                    return null;
            }
            attribute.ValueLength = cursor - attribute.ValueStart;
            attribute.Value = _html.Substring(attribute.ValueStart, attribute.ValueLength);
            if (quote != '\0')
                cursor++;
            return attribute;
        }

        private static bool ReadAnchor(Attribute attribute)
        {
            if (attribute.Value == null)
                return true;

            bool unknown = false;
            attribute.Anchor = LegacyAttributeReference.Replace(attribute.Value, match =>
            {
                string reference = match.Value.TrimEnd(';');
                string decoded = WebUtility.HtmlDecode(reference + ";");
                if (decoded == reference + ";")
                {
                    unknown = true;
                    return match.Value;
                }
                return decoded;
            });
            // An HTML5 character reference unknown to .NET could conceal a colliding ID.
            return !unknown;
        }

        private int FindRawEnd(Tag tag)
        {
            string close = "</" + tag.Name;
            int cursor = tag.End;
            while ((cursor = _html.IndexOf(close, cursor, StringComparison.OrdinalIgnoreCase)) >= 0)
            {
                int afterName = cursor + close.Length;
                if (afterName < _html.Length && (IsHtmlSpace(_html[afterName]) || _html[afterName] == '>' || _html[afterName] == '/'))
                {
                    // Legacy script escapes can change which closing tag the browser uses.
                    if (tag.Name == "script" && _html.IndexOf("<!--", tag.End, cursor - tag.End, StringComparison.Ordinal) >= 0)
                        return -1;
                    return cursor;
                }
                cursor = afterName;
            }
            return -1;
        }

        private void AppendText(int start, int end)
        {
            if (InToc && _elements.Count == 0)
            {
                for (int i = start; i < end; i++)
                    _unsafeTocText |= !IsHtmlSpace(_html[i]);
            }
            if (_heading == null || start == end || _elements.Exists(tag => tag.ExcludesText))
                return;
            _heading.Text.Append(WebUtility.HtmlDecode(_html.Substring(start, end - start)));
        }

        private bool InToc => TocStart >= 0 && TocEnd < 0;

        private bool InForeignContent()
        {
            return _elements.Count > 0 && _elements[_elements.Count - 1].Foreign;
        }

        private bool At(int index, string text)
        {
            return index <= _html.Length - text.Length &&
                string.CompareOrdinal(_html, index, text, 0, text.Length) == 0;
        }

        private void SkipSpaces(ref int cursor)
        {
            while (cursor < _html.Length && IsHtmlSpace(_html[cursor]))
                cursor++;
        }

        private static bool IsHtmlSpace(char c)
        {
            return c == ' ' || c == '\t' || c == '\r' || c == '\n' || c == '\f';
        }

        private static bool IsAsciiLetter(char c)
        {
            return (c >= 'A' && c <= 'Z') || (c >= 'a' && c <= 'z');
        }

        private static bool IsAttributeNameCharacter(char c)
        {
            return !IsHtmlSpace(c) && c != '\0' && c != '\'' && c != '"' && c != '<' && c != '>' && c != '/' && c != '=';
        }

        private static HashSet<string> Names(string names)
        {
            return new HashSet<string>(names.Split(' '), StringComparer.Ordinal);
        }

        private static string AttributeValue(Tag tag, string name)
        {
            return WebUtility.HtmlDecode(tag.Attributes.Find(attribute => attribute.Name == name)?.Value);
        }

        internal sealed class Heading
        {
            internal int Level;
            internal int Before;
            internal int NameEnd;
            internal string Text;
            internal Attribute Id;
        }

        internal sealed class Attribute
        {
            internal string Name;
            internal int NameEnd;
            internal string Value;
            internal int ValueStart = -1;
            internal int ValueLength;
            internal string Anchor;
        }

        private sealed class Tag
        {
            internal string Name;
            internal int Start;
            internal int Boundary;
            internal int NameEnd;
            internal int End;
            internal bool SelfClosing;
            internal bool Foreign;
            internal bool ExcludesHeading;
            internal bool ExcludesText;
            internal readonly List<Attribute> Attributes = new List<Attribute>();
        }

        private sealed class PendingHeading
        {
            internal Tag Tag;
            internal int Level;
            internal bool Valid;
            internal readonly StringBuilder Text = new StringBuilder();
        }
    }
}
