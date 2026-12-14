// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Text.RegularExpressions;
using System.Windows.Forms;
using static OpenLiveWriter.PostEditor.ArticleComponentText;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class ArticleComponentTemplateEditor : Form
    {
        private readonly TextBox _name;
        private readonly TextBox _html;
        private readonly Label _error;
        private readonly HashSet<string> _otherNames;
        private readonly string _originalHtml;
        private readonly Action<ArticleComponentTemplate> _saveTemplate;

        internal ArticleComponentTemplateEditor(string name, string html, IEnumerable<string> otherNames,
            Action<ArticleComponentTemplate> saveTemplate)
        {
            _otherNames = new HashSet<string>(otherNames, StringComparer.OrdinalIgnoreCase);
            _originalHtml = html;
            _saveTemplate = saveTemplate;
            Text = Get("Edit component template", "編輯元件範本");
            StartPosition = FormStartPosition.CenterParent;
            ShowInTaskbar = false;
            MinimizeBox = false;
            MaximizeBox = false;
            AutoScaleMode = AutoScaleMode.Font;
            ClientSize = new Size(700, 440);
            MinimumSize = new Size(520, 335);

            string nameLabel = Get("Template name", "範本名稱");
            string htmlLabel = Get("Template HTML", "範本 HTML");
            _name = new TextBox
            {
                Dock = DockStyle.Fill,
                AccessibleName = nameLabel,
                MaxLength = ArticleComponentTemplate.MaxNameLength,
                Text = name
            };
            _html = CreateCodeBox(htmlLabel, false);
            _html.MaxLength = ArticleComponentTemplate.MaxHtmlLength;
            _html.Text = DisplayLines(html);
            _error = new Label { AutoSize = true, Dock = DockStyle.Fill, ForeColor = SystemColors.HotTrack };

            var save = new Button { AutoSize = true, Text = Get("Save", "儲存") };
            save.Click += Save;
            var cancel = new Button { AutoSize = true, Text = Get("Cancel", "取消"), DialogResult = DialogResult.Cancel };
            AcceptButton = save;
            CancelButton = cancel;

            var footer = new FlowLayoutPanel
            {
                AutoSize = true,
                Dock = DockStyle.Fill,
                FlowDirection = FlowDirection.RightToLeft,
                WrapContents = false
            };
            footer.Controls.Add(cancel);
            footer.Controls.Add(save);

            var layout = new TableLayoutPanel { ColumnCount = 1, RowCount = 7, Dock = DockStyle.Fill, Padding = new Padding(12) };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.Controls.Add(new Label { AutoSize = true, Text = nameLabel }, 0, 0);
            layout.Controls.Add(_name, 0, 1);
            layout.Controls.Add(new Label { AutoSize = true, Text = htmlLabel }, 0, 2);
            layout.Controls.Add(_html, 0, 3);
            layout.Controls.Add(new Label
            {
                AutoSize = true,
                Dock = DockStyle.Fill,
                Text = Get("Use {{FieldName}} for an input and {{selectedText}} for selected article text.\n" +
                    "Use a sole placeholder in a quoted href or image src for an HTTP or HTTPS URL.",
                    "以 {{欄位名稱}} 新增輸入欄位，{{selectedText}} 會帶入文章中的選取文字。\n" +
                    "將單一欄位放入 href 或圖片 src 的引號內，即可輸入完整的 HTTP 或 HTTPS 網址。")
            }, 0, 4);
            layout.Controls.Add(_error, 0, 5);
            layout.Controls.Add(footer, 0, 6);
            Controls.Add(layout);
        }

        internal static string DisplayLines(string text)
        {
            return Regex.Replace(text, @"\r\n|\n|\r", Environment.NewLine);
        }

        internal static TextBox CreateCodeBox(string label, bool readOnly)
        {
            var font = new Font(FontFamily.GenericMonospace, SystemFonts.MessageBoxFont.Size);
            var box = new TextBox
            {
                AccessibleName = label,
                AcceptsReturn = true,
                Dock = DockStyle.Fill,
                Font = font,
                Multiline = true,
                ReadOnly = readOnly,
                ScrollBars = ScrollBars.Both,
                WordWrap = false
            };
            box.Disposed += (sender, args) => font.Dispose();
            return box;
        }

        private void Save(object sender, EventArgs e)
        {
            try
            {
                string html = _html.Text == DisplayLines(_originalHtml) ? _originalHtml : _html.Text;
                var template = new ArticleComponentTemplate(_name.Text, html);
                if (_otherNames.Contains(template.Name))
                    throw new ArgumentException(Get("A custom template already uses this name.", "已有同名的自訂範本。"));
                _saveTemplate(template);
                DialogResult = DialogResult.OK;
            }
            catch (Exception error) when (ArticleComponentStore.IsFileError(error))
            {
                _error.Text = error.Message;
            }
        }
    }
}
