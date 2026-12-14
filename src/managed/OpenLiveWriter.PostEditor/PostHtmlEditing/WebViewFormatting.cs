// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using OpenLiveWriter.Localization;
using System.Globalization;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.ApplicationFramework;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.HtmlEditor;

namespace OpenLiveWriter.PostEditor.PostHtmlEditing
{
    internal sealed partial class BlogPostWebViewEditorControl
    {
        private JObject _formattingState = new JObject();

        private void UpdateFormatting(JObject state)
        {
            _formattingState = state;
        }

        private bool FormattingFlag(string name)
        {
            return BodyActive && (_formattingState.Value<bool?>(name) ?? false);
        }

        private string FormattingText(string name)
        {
            return BodyActive ? _formattingState.Value<string>(name) : null;
        }

        private void FormatSelection(string name, object value = null)
        {
            if (BodyActive) SendCommand(name, value);
        }

        public override bool CanApplyFormatting(CommandId? commandId)
        {
            return FormattingFlag("canFormat");
        }

        public override void ClearFormatting() { FormatSelection("clearFormatting"); }

        public override string SelectionFontFamily { get { return FormattingText("fontFamily") ?? String.Empty; } }
        public override float SelectionFontSize { get { return BodyActive ? _formattingState.Value<float?>("fontSize") ?? 0 : 0; } }
        public override int SelectionForeColor { get { return BodyActive ? _formattingState.Value<int?>("foreColor") ?? 0 : 0; } }
        public override int SelectionBackColor { get { return BodyActive ? _formattingState.Value<int?>("backColor") ?? 0 : 0; } }
        public override string SelectionStyleName { get { return FormattingText("styleName"); } }

        public override void ApplyFontFamily(string fontFamily)
        {
            if (!String.IsNullOrWhiteSpace(fontFamily)) FormatSelection("fontName", fontFamily);
        }

        public override void ApplyFontSize(float fontSize)
        {
            if (fontSize > 0 && !Single.IsInfinity(fontSize))
                FormatSelection("fontSize", Math.Max(1, HTMLElementHelper.PointFontSizeToHtmlFontSize(fontSize)));
        }

        private static string FormattingColor(int color)
        {
            return "#" + (color & 0xFFFFFF).ToString("X6", CultureInfo.InvariantCulture);
        }

        public override void ApplyFontForeColor(int color) { FormatSelection("foreColor", FormattingColor(color)); }
        public override void ApplyFontBackColor(int? color)
        {
            FormatSelection("backColor", color.HasValue ? FormattingColor(color.Value) : null);
        }

        public override void ApplyHtmlFormattingStyle(IHtmlFormattingStyle style)
        {
            if (style != null) FormatSelection("htmlStyle", style.ElementName);
        }

        public override bool SelectionBold { get { return FormattingFlag("bold"); } }
        public override bool SelectionItalic { get { return FormattingFlag("italic"); } }
        public override bool SelectionUnderlined { get { return FormattingFlag("underline"); } }
        public override bool SelectionStrikethrough { get { return FormattingFlag("strikeThrough"); } }
        public override bool SelectionSuperscript { get { return FormattingFlag("superscript"); } }
        public override bool SelectionSubscript { get { return FormattingFlag("subscript"); } }

        public override void ApplyBold() { FormatSelection("bold"); }
        public override void ApplyItalic() { FormatSelection("italic"); }
        public override void ApplyUnderline() { FormatSelection("underline"); }
        public override void ApplyStrikethrough() { FormatSelection("strikeThrough"); }
        public override void ApplySuperscript() { FormatSelection("superscript"); }
        public override void ApplySubscript() { FormatSelection("subscript"); }

        public override bool SelectionIsLTR { get { return FormattingText("direction") == "ltr"; } }
        public override bool SelectionIsRTL { get { return FormattingText("direction") == "rtl"; } }
        public override void InsertLTRTextBlock() { FormatSelection("direction", "ltr"); }
        public override void InsertRTLTextBlock() { FormatSelection("direction", "rtl"); }

        public override EditorTextAlignment GetSelectionAlignment()
        {
            switch (FormattingText("alignment"))
            {
                case "left": return EditorTextAlignment.Left;
                case "center": return EditorTextAlignment.Center;
                case "right": return EditorTextAlignment.Right;
                case "justify": return EditorTextAlignment.Justify;
                default: return EditorTextAlignment.None;
            }
        }

        public override void ApplyAlignment(EditorTextAlignment alignment)
        {
            FormatSelection("alignment", alignment.ToString().ToLowerInvariant());
        }

        public override bool SelectionBulleted { get { return FormattingFlag("bulleted"); } }
        public override bool SelectionNumbered { get { return FormattingFlag("numbered"); } }
        public override bool CanIndent { get { return FormattingFlag("canIndent"); } }
        public override bool CanOutdent { get { return FormattingFlag("canOutdent"); } }
        public override bool SelectionBlockquoted { get { return FormattingFlag("blockquoted"); } }

        public override void ApplyBullets() { FormatSelection("insertUnorderedList"); }
        public override void ApplyNumbers() { FormatSelection("insertOrderedList"); }
        public override void ApplyIndent() { FormatSelection("indent"); }
        public override void ApplyOutdent() { FormatSelection("outdent"); }
        public override void ApplyBlockquote() { FormatSelection("blockquote"); }
    }
}
