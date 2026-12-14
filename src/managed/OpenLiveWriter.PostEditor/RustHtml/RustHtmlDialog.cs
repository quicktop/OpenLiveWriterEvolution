// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Drawing;
using System.Globalization;
using System.Windows.Forms;

namespace OpenLiveWriter.PostEditor.RustHtml
{
    /// <summary>
    /// Shows the post source beside a formatted preview. Nothing changes until the user presses
    /// Apply; uncertain documents can be inspected but never applied.
    /// </summary>
    internal sealed class RustHtmlDialog : Form
    {
        private readonly string _original;
        private readonly IRustHtmlEngine _engine;
        private readonly bool _zh = RustHtmlText.Chinese;
        private readonly Font _code = new Font("Consolas", 9.5f);
        private readonly ComboBox _indent = new ComboBox { DropDownStyle = ComboBoxStyle.DropDownList, Width = 130 };
        private readonly CheckBox _breaks = new CheckBox { AutoSize = true };
        private readonly TextBox _source = CreateView();
        private readonly TextBox _preview = CreateView();
        private readonly Label _summary = new Label { AutoSize = true, Dock = DockStyle.Fill, Padding = new Padding(0, 4, 0, 4) };
        private readonly ListBox _issues = new ListBox { Dock = DockStyle.Fill, IntegralHeight = false, Height = 72 };
        private readonly Label _status = new Label { AutoSize = true, Dock = DockStyle.Fill, MaximumSize = new Size(900, 0) };
        private readonly Button _apply = new Button { AutoSize = true };
        private RustHtmlResult _result;

        /// <summary>The formatted post body, set only when the user applied it.</summary>
        internal string ResultHtml { get; private set; }

        internal RustHtmlDialog(string html, IRustHtmlEngine engine)
        {
            _original = html ?? String.Empty;
            _engine = engine;
            Text = Local("HTML 原始碼整理 (Rust)", "Tidy HTML source (Rust)");
            ClientSize = new Size(940, 620);
            MinimumSize = new Size(640, 420);
            AutoScaleMode = AutoScaleMode.Font;
            StartPosition = FormStartPosition.CenterParent;
            ShowInTaskbar = false;
            MinimizeBox = false;

            _indent.Items.AddRange(new object[] { Local("2 個空白", "2 spaces"), Local("4 個空白", "4 spaces"), "Tab" });
            _indent.SelectedIndex = 0;
            _indent.AccessibleName = Local("縮排", "Indentation");
            _breaks.Text = Local("在相鄰的區塊標籤之間加入換行", "Add line breaks between adjacent block tags");
            _source.Font = _preview.Font = _code;
            _source.Text = ForDisplay(_original);
            _source.AccessibleName = Local("原始內容", "Original source");
            _preview.AccessibleName = Local("格式化預覽", "Formatted preview");
            _issues.AccessibleName = Local("無法確定的結構", "Uncertain structures");

            var options = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, WrapContents = false };
            options.Controls.Add(new Label { Text = _indent.AccessibleName, AutoSize = true, Margin = new Padding(3, 7, 3, 3) });
            options.Controls.Add(_indent);
            options.Controls.Add(_breaks);
            _breaks.Margin = new Padding(16, 5, 3, 3);

            var split = new SplitContainer { Dock = DockStyle.Fill };
            split.Panel1.Controls.Add(Framed(_source, _source.AccessibleName));
            split.Panel2.Controls.Add(Framed(_preview, _preview.AccessibleName));
            split.HandleCreated += delegate { split.SplitterDistance = Math.Max(50, split.Width / 2); };

            var cancel = new Button { Text = Local("取消", "Cancel"), AutoSize = true, DialogResult = DialogResult.Cancel };
            _apply.Text = Local("套用到文章", "Apply to post");
            var buttons = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft };
            buttons.Controls.AddRange(new Control[] { cancel, _apply });
            CancelButton = cancel;

            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 6, Padding = new Padding(10) };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.Absolute, 80));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.Controls.Add(options, 0, 0);
            layout.Controls.Add(_summary, 0, 1);
            layout.Controls.Add(split, 0, 2);
            layout.Controls.Add(_issues, 0, 3);
            layout.Controls.Add(_status, 0, 4);
            layout.Controls.Add(buttons, 0, 5);
            Controls.Add(layout);

            _indent.SelectedIndexChanged += delegate { UpdatePreview(true); };
            _breaks.CheckedChanged += delegate { UpdatePreview(true); };
            _apply.Click += delegate
            {
                if (_result == null || _result.Outcome != RustHtmlOutcome.Formatted)
                    return;
                ResultHtml = _result.Html;
                DialogResult = DialogResult.OK;
            };
            UpdatePreview(false);
        }

        private static TextBox CreateView()
        {
            return new TextBox
            {
                Dock = DockStyle.Fill, Multiline = true, ReadOnly = true, WordWrap = false,
                ScrollBars = ScrollBars.Both, MaxLength = 0, HideSelection = false
            };
        }

        // The Win32 edit control only breaks lines at CRLF. Display only: results are never read back from it.
        private static string ForDisplay(string html)
        {
            return (html ?? String.Empty).Replace("\r\n", "\n").Replace('\r', '\n').Replace("\n", "\r\n");
        }

        private static Control Framed(Control content, string title)
        {
            var group = new GroupBox { Text = title, Dock = DockStyle.Fill, Padding = new Padding(6) };
            group.Controls.Add(content);
            return group;
        }

        private string Local(string zh, string en)
        {
            return _zh ? zh : en;
        }

        private void UpdatePreview(bool keepScroll)
        {
            var options = new RustHtmlOptions
            {
                Indent = (RustHtmlIndent)Math.Max(0, _indent.SelectedIndex),
                InsertBreaks = _breaks.Checked
            };
            Cursor previous = Cursor.Current;
            Cursor.Current = Cursors.WaitCursor;
            try
            {
                _result = RustHtmlFormatter.Format(_engine, _original, options);
            }
            finally
            {
                Cursor.Current = previous;
            }

            int line = keepScroll ? _preview.GetLineFromCharIndex(_preview.GetCharIndexFromPosition(new Point(1, 1))) : 0;
            _preview.Text = ForDisplay(_result.Html);
            if (keepScroll && line > 0 && line < _preview.Lines.Length)
            {
                _preview.SelectionStart = _preview.GetFirstCharIndexFromLine(line);
                _preview.SelectionLength = 0;
                _preview.ScrollToCaret();
            }

            _summary.Text = Summary(_result.Report);
            _issues.BeginUpdate();
            try
            {
                _issues.Items.Clear();
                if (_result.Report != null)
                {
                    foreach (RustHtmlIssue issue in _result.Report.Issues)
                        _issues.Items.Add(String.Format(CultureInfo.CurrentCulture, Local("第 {0} 行：{1}", "Line {0}: {1}"),
                            issue.Line, RustHtmlText.Issue(issue.Code, _zh)));
                    int hidden = _result.Report.Count("issues") - _result.Report.Issues.Count;
                    if (hidden > 0)
                        _issues.Items.Add(String.Format(CultureInfo.CurrentCulture, Local("……另有 {0} 項", "…and {0} more"), hidden));
                }
            }
            finally
            {
                _issues.EndUpdate();
            }
            _status.Text = StatusText(_result);
            _apply.Enabled = _result.Outcome == RustHtmlOutcome.Formatted;
            AcceptButton = _apply.Enabled ? _apply : null;
        }

        private string Summary(RustHtmlReport report)
        {
            if (report == null)
                return String.Empty;
            return String.Format(CultureInfo.CurrentCulture,
                Local("元素 {0}・註解 {1}・Gutenberg 區塊 {2}・more {3}・nextpage {4}・script {5}・style {6}・預先格式化 {7}・SVG/MathML {8}・最深層級 {9}",
                      "Elements {0} · comments {1} · Gutenberg blocks {2} · more {3} · nextpage {4} · scripts {5} · styles {6} · preformatted {7} · SVG/MathML {8} · depth {9}"),
                report.Count("elements"), report.Count("comments"), report.Count("blocks"), report.Count("more"),
                report.Count("nextpage"), report.Count("scripts"), report.Count("styles"), report.Count("preformatted"),
                report.Count("foreign"), report.Count("depth"));
        }

        private string StatusText(RustHtmlResult result)
        {
            switch (result.Outcome)
            {
                case RustHtmlOutcome.Formatted:
                    return String.Format(CultureInfo.CurrentCulture,
                        Local("可整理 {0} 處區塊之間的空白。標籤、屬性、註解、行內空白、pre、script 與 style 都保持原樣。按「套用到文章」才會寫入。",
                              "{0} whitespace gaps between blocks can be tidied. Tags, attributes, comments, inline spacing, pre, script and style stay exactly as written. Nothing changes until you choose Apply to post."),
                        result.Report.Count("changed"));
                case RustHtmlOutcome.Unchanged:
                    return _breaks.Checked
                        ? Local("沒有可以安全整理的空白。", "There is no whitespace that can be tidied safely.")
                        : Local("沒有可以安全整理的空白。若區塊標籤緊鄰，可勾選「加入換行」再預覽；主題若把區塊設為 inline-block，可能多出間距。",
                                "There is no whitespace that can be tidied safely. If block tags touch each other, turn on line breaks and preview again; themes that style blocks as inline-block may show extra gaps.");
                case RustHtmlOutcome.Refused:
                    return Local("偵測到無法確定的結構，為避免破壞原文，不提供格式化。上方列出位置，可在原始碼模式手動修正。",
                                 "Uncertain structure found, so formatting is disabled to protect the original. The locations are listed above; fix them in source mode if needed.");
                case RustHtmlOutcome.Unavailable:
                    return Local("找不到 olw_html.dll，此工具無法使用；其他功能不受影響。", "olw_html.dll was not found, so this tool is unavailable. Everything else keeps working.");
                default:
                    return Local("Rust 元件回應異常，沒有做任何變更。", "The Rust component returned an unusable answer. Nothing was changed.");
            }
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
                _code.Dispose();
            base.Dispose(disposing);
        }
    }
}
