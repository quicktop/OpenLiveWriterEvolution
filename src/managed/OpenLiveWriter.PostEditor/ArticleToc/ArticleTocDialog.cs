// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System.Drawing;
using System.Globalization;
using System.Windows.Forms;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class ArticleTocDialog : Form
    {
        private readonly ArticleToc _toc;
        private readonly bool _zh = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";
        private readonly TextBox _title = new TextBox { Dock = DockStyle.Fill };
        private readonly CheckBox _h2 = new CheckBox { Text = "H2", AutoSize = true, Checked = true };
        private readonly CheckBox _h3 = new CheckBox { Text = "H3", AutoSize = true, Checked = true };
        private readonly ComboBox _position = new ComboBox { Dock = DockStyle.Fill, DropDownStyle = ComboBoxStyle.DropDownList };
        private readonly TreeView _preview = new TreeView { Dock = DockStyle.Fill };
        private readonly Label _status = new Label { AutoSize = true, Dock = DockStyle.Fill };
        private readonly Button _confirm = new Button { AutoSize = true };
        private ArticleToc.Result _result;

        internal string ResultHtml { get; private set; }

        internal ArticleTocDialog(string html)
        {
            _toc = new ArticleToc(html);
            Text = Local("文章目錄", "Table of contents");
            ClientSize = new Size(500, 405);
            MinimumSize = new Size(420, 350);
            AutoScaleMode = AutoScaleMode.Font;
            StartPosition = FormStartPosition.CenterParent;
            ShowInTaskbar = false;
            MinimizeBox = false;
            MaximizeBox = false;

            _title.Text = string.IsNullOrWhiteSpace(_toc.ExistingTitle) ? Local("文章目錄", "Table of contents") : _toc.ExistingTitle;
            _title.AccessibleName = Local("目錄標題", "Contents title");
            if (_toc.ExistingLevels == "2" || _toc.ExistingLevels == "3")
            {
                _h2.Checked = _toc.ExistingLevels == "2";
                _h3.Checked = _toc.ExistingLevels == "3";
            }

            _position.AccessibleName = Local("插入位置", "Position");
            if (_toc.HasToc)
                _position.Items.Add(Local("更新原來位置的目錄", "Update the existing contents in place"));
            _position.Items.Add(Local("文章開頭", "Start of the article"));
            _position.Items.Add(Local("首個符合條件的標題區塊之前", "Before the block with the first matching heading"));
            _position.Items.Add(Local("文章結尾", "End of the article"));
            _position.SelectedIndex = _toc.HasToc ? 0 : 1;
            _preview.AccessibleName = Local("目錄預覽", "Contents preview");

            var levels = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill };
            levels.Controls.AddRange(new Control[] { _h2, _h3 });
            var cancel = new Button { Text = Local("取消", "Cancel"), AutoSize = true, DialogResult = DialogResult.Cancel };
            _confirm.Text = _toc.HasToc ? Local("更新", "Update") : Local("插入", "Insert");
            var buttons = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, FlowDirection = FlowDirection.RightToLeft };
            buttons.Controls.AddRange(new Control[] { cancel, _confirm });
            CancelButton = cancel;
            AcceptButton = _confirm;

            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 7, Padding = new Padding(12) };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            for (int i = 0; i < layout.RowCount; i++)
                layout.RowStyles.Add(new RowStyle(i == 4 ? SizeType.Percent : SizeType.AutoSize, i == 4 ? 100 : 0));
            AddOption(layout, 0, _title.AccessibleName, _title);
            AddOption(layout, 1, Local("標題層級", "Heading levels"), levels);
            AddOption(layout, 2, _position.AccessibleName, _position);
            layout.Controls.Add(new Label { Text = Local("預覽", "Preview"), AutoSize = true, Margin = new Padding(3, 9, 3, 2) }, 0, 3);
            AddFullRow(layout, _preview, 4);
            AddFullRow(layout, _status, 5);
            AddFullRow(layout, buttons, 6);
            Controls.Add(layout);

            _title.TextChanged += delegate { RefreshPreview(); };
            _h2.CheckedChanged += delegate { RefreshPreview(); };
            _h3.CheckedChanged += delegate { RefreshPreview(); };
            _position.SelectedIndexChanged += delegate { RefreshPreview(); };
            _confirm.Click += delegate
            {
                if (_result == null)
                    return;
                ResultHtml = _result.Html;
                DialogResult = DialogResult.OK;
            };
            RefreshPreview();
        }

        private void RefreshPreview()
        {
            var position = (ArticleTocPosition)(_position.SelectedIndex + (_toc.HasToc ? 0 : 1));
            ArticleTocError error = _toc.TryBuild(_title.Text, _h2.Checked, _h3.Checked, position, out _result);
            _confirm.Enabled = error == ArticleTocError.None;
            _status.Text = StatusText(error);
            _preview.BeginUpdate();
            try
            {
                _preview.Nodes.Clear();
                if (_result == null)
                    return;
                TreeNode root = _preview.Nodes.Add(_title.Text.Trim());
                foreach (ArticleToc.Entry entry in _result.Entries)
                {
                    TreeNode node = root.Nodes.Add(entry.Text);
                    foreach (ArticleToc.Entry child in entry.Children)
                        node.Nodes.Add(child.Text);
                }
                _preview.ExpandAll();
            }
            finally
            {
                _preview.EndUpdate();
            }
        }

        private string StatusText(ArticleTocError error)
        {
            switch (error)
            {
                case ArticleTocError.UnsafeMarkup:
                    return Local("無法安全編輯這篇文章的 HTML。", "The article HTML could not be edited safely.");
                case ArticleTocError.UnsafePosition:
                    return Local("無法在這個位置安全地插入目錄，請選擇其他位置。", "Choose another position for the table of contents.");
                case ArticleTocError.NoHeadings:
                    return Local("文章中沒有符合所選層級的標題。", "The article has no headings at the selected levels.");
                case ArticleTocError.NoLevels:
                    return Local("請選擇至少一個標題層級。", "Select at least one heading level.");
                case ArticleTocError.NoTitle:
                    return Local("請輸入目錄標題。", "Enter a title for the table of contents.");
                default:
                    return string.Empty;
            }
        }

        private string Local(string zh, string en) => _zh ? zh : en;

        private static void AddOption(TableLayoutPanel layout, int row, string caption, Control option)
        {
            layout.Controls.Add(new Label { Text = caption, Anchor = AnchorStyles.Left, AutoSize = true }, 0, row);
            layout.Controls.Add(option, 1, row);
        }

        private static void AddFullRow(TableLayoutPanel layout, Control control, int row)
        {
            layout.Controls.Add(control, 0, row);
            layout.SetColumnSpan(control, 2);
        }
    }
}
