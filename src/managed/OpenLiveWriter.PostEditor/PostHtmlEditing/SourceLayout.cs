// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Text;
using OpenLiveWriter.HtmlParser.Parser;

namespace OpenLiveWriter.PostEditor.PostHtmlEditing
{
    // Work on token offsets, never serialize the DOM just to indent the source.
    internal static class SourceLayout
    {
        private static readonly HashSet<string> Containers = new HashSet<string>(
            "div section article aside header footer nav main figure ul ol dl table thead tbody tfoot tr blockquote".Split(' '));
        private static readonly HashSet<string> Blocks = new HashSet<string>(
            "p h1 h2 h3 h4 h5 h6 hr li dt dd td th figcaption pre script style textarea".Split(' '));

        internal static string ForDisplay(string html)
        {
            string text = html.Replace("\r\n", "\n").Replace('\r', '\n').Replace("\n", "\r\n");
            var parser = new SimpleHtmlParser(text);
            var output = new StringBuilder();
            int depth = 0, start = 0, lastEnd = -1;
            int existingBreaks = 0, insertedBreaks = 0;
            string literal = null;
            Element token;
            while ((token = parser.Next()) != null)
            {
                var tag = token as Tag;
                string name = tag?.Name.ToLowerInvariant();
                bool closing = token is EndTag;
                if (literal != null)
                {
                    if (closing && name == literal)
                    {
                        literal = null;
                        lastEnd = token.Offset + token.Length;
                    }
                    continue;
                }
                bool container = Containers.Contains(name);
                bool block = container || Blocks.Contains(name) || token is Comment;
                if (!block) continue;
                if (container && closing) depth = Math.Max(0, depth - 1);

                // Preserve explicit line breaks, indentation, inline spaces and quoted attributes.
                if (lastEnd >= 0 && token.Offset >= lastEnd && (!closing || container))
                {
                    int i = lastEnd;
                    while (i < token.Offset && (text[i] == ' ' || text[i] == '\t')) i++;
                    if (i == token.Offset)
                    {
                        insertedBreaks++;
                        output.Append(text, start, lastEnd - start);
                        output.Append("\r\n").Append(' ', Math.Min(32, depth) * 2);
                        start = token.Offset;
                    }
                    else if (text[i] == '\r' || text[i] == '\n')
                        existingBreaks++;
                }
                if (container && !closing) depth++;
                if (!closing && (name == "pre" || name == "script" || name == "style" || name == "textarea"))
                    literal = name;
                lastEnd = token.Offset + token.Length;
            }
            // Keep hand-formatted documents intact, including compact rows in a multiline table.
            if (existingBreaks > 0 && insertedBreaks <= existingBreaks * 2) return text;
            return output.Append(text, start, text.Length - start).ToString();
        }
    }
}
