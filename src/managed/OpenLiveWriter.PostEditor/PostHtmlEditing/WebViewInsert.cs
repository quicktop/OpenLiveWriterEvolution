// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.HtmlEditor;

namespace OpenLiveWriter.PostEditor.PostHtmlEditing
{
    internal sealed partial class BlogPostWebViewEditorControl
    {
        public override void InsertHtml(string content, bool moveSelectionRight)
        {
            InsertHtml(content, moveSelectionRight ? HtmlInsertionOptions.MoveCursorAfter : HtmlInsertionOptions.Default);
        }

        public override void InsertHtml(string content, HtmlInsertionOptions options)
        {
            const HtmlInsertionOptions edges = HtmlInsertionOptions.InsertAtBeginning | HtmlInsertionOptions.InsertAtEnd;
            if ((options & edges) == edges)
                throw new ArgumentException("InsertAtBeginning and InsertAtEnd are mutually exclusive.", nameof(options));

            SendCommand("insert.html", new
            {
                html = content ?? String.Empty,
                atStart = (options & HtmlInsertionOptions.InsertAtBeginning) != 0,
                atEnd = (options & HtmlInsertionOptions.InsertAtEnd) != 0,
                after = (options & HtmlInsertionOptions.MoveCursorAfter) != 0,
                selectControl = (options & HtmlInsertionOptions.SelectFirstControl) != 0
            });
        }

        public override void InsertHorizontalLine(bool plainText)
        {
            InsertHtml(plainText ? "<br />" + BlogPost.PlainTextHorizontalLine : BlogPost.HorizontalLine, true);
        }

        public override void InsertClearBreak()
        {
            InsertHtml(BlogPost.ClearBreak, true);
        }

        public override void InsertExtendedEntryBreak()
        {
            SendCommand("insert.more");
        }

        public override void ChangeSelection(SelectionPosition position)
        {
            if (position != SelectionPosition.BodyStart && position != SelectionPosition.BodyEnd)
                throw new ArgumentOutOfRangeException(nameof(position));

            FocusBody();
            SendCommand("insert.caret", position == SelectionPosition.BodyStart);
        }

        internal void InsertTableHtml(string html)
        {
            SendCommand("insert.html", new { html, firstCell = true });
        }
    }
}
