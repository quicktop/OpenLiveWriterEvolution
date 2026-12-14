// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Drawing;
using System.IO;
using System.Linq;
using System.Windows.Forms;
using OpenLiveWriter.CoreServices;
using static OpenLiveWriter.PostEditor.ArticleComponentText;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class ArticleComponentDialog : Form
    {
        private readonly string _selectedText;
        private readonly string _path;
        private readonly IReadOnlyList<ArticleComponentTemplate> _builtIns;
        private readonly Dictionary<ArticleComponentTemplate, Dictionary<string, string>> _values =
            new Dictionary<ArticleComponentTemplate, Dictionary<string, string>>();

        private readonly ListBox _list;
        private readonly Panel _fieldPanel;
        private readonly TextBox _preview;
        private readonly Label _status;
        private readonly Button _new;
        private readonly Button _edit;
        private readonly Button _delete;
        private readonly Button _import;
        private readonly Button _export;
        private readonly Button _insert;
        private List<ArticleComponentTemplate> _custom;
        private bool _canSave;
        private string _rendered;

        internal ArticleComponentDialog(string selectedText)
            : this(selectedText, Path.Combine(ApplicationEnvironment.LocalApplicationDataDirectory, "ArticleComponents.json"))
        {
        }

        internal ArticleComponentDialog(string selectedText, string path)
        {
            _selectedText = selectedText ?? string.Empty;
            _path = path;
            _builtIns = ArticleComponentCatalog.CreateBuiltIns();
            _custom = new List<ArticleComponentTemplate>();

            Text = Get("Article components", "文章元件庫");
            StartPosition = FormStartPosition.CenterParent;
            ShowInTaskbar = false;
            MinimizeBox = false;
            AutoScaleMode = AutoScaleMode.Font;
            ClientSize = new Size(850, 640);
            MinimumSize = new Size(670, 520);

            string templatesLabel = Get("Templates", "範本");
            string previewLabel = Get("HTML source preview", "HTML 原始碼預覽");
            _list = new ListBox { AccessibleName = templatesLabel, Dock = DockStyle.Fill, IntegralHeight = false };
            _fieldPanel = new Panel { Dock = DockStyle.Fill, AutoScroll = true, Margin = new Padding(0) };
            _preview = ArticleComponentTemplateEditor.CreateCodeBox(previewLabel, true);
            _status = new Label { AutoSize = true, Dock = DockStyle.Fill, ForeColor = SystemColors.HotTrack };

            _new = ActionButton(Get("New", "新增"), () => EditTemplate(null, false));
            _edit = ActionButton(Get("Edit", "編輯"), () => EditTemplate(Selection.Template, Selection.BuiltIn));
            _delete = ActionButton(Get("Delete", "刪除"), DeleteTemplate);
            _import = ActionButton(Get("Import JSON…", "匯入 JSON…"), ImportTemplates);
            _export = ActionButton(Get("Export JSON…", "匯出 JSON…"), ExportTemplates);
            _insert = ActionButton(Get("Insert", "插入"), InsertTemplate);
            var cancel = new Button { AutoSize = true, Text = Get("Cancel", "取消"), DialogResult = DialogResult.Cancel };
            AcceptButton = _insert;
            CancelButton = cancel;

            var library = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 4 };
            library.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            library.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            library.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            library.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            library.Controls.Add(new Label { Text = templatesLabel, AutoSize = true }, 0, 0);
            library.Controls.Add(_list, 0, 1);
            library.Controls.Add(ButtonRow(false, _new, _edit, _delete), 0, 2);
            library.Controls.Add(ButtonRow(false, _import, _export), 0, 3);

            var component = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, RowCount = 5 };
            component.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            component.RowStyles.Add(new RowStyle(SizeType.Percent, 55));
            component.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            component.RowStyles.Add(new RowStyle(SizeType.Percent, 45));
            component.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            component.Controls.Add(new Label { Text = Get("Fields", "欄位"), AutoSize = true }, 0, 0);
            component.Controls.Add(_fieldPanel, 0, 1);
            component.Controls.Add(new Label { Text = previewLabel, AutoSize = true }, 0, 2);
            component.Controls.Add(_preview, 0, 3);
            component.Controls.Add(_status, 0, 4);

            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 2, Padding = new Padding(10) };
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 248));
            layout.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.Controls.Add(library, 0, 0);
            layout.Controls.Add(component, 1, 0);
            FlowLayoutPanel footer = ButtonRow(true, cancel, _insert);
            layout.Controls.Add(footer, 0, 1);
            layout.SetColumnSpan(footer, 2);
            Controls.Add(layout);

            try
            {
                _custom = ArticleComponentStore.Load(_path);
                _canSave = true;
            }
            catch (Exception error) when (ArticleComponentStore.IsFileError(error))
            {
                Shown += (sender, args) => ShowError(Get("Could not load custom templates.", "無法讀取自訂範本。"), error);
            }
            _new.Enabled = _import.Enabled = _canSave;
            _list.SelectedIndexChanged += (sender, args) => ShowSelection();
            RefreshList(null);
        }

        internal string ResultHtml { get; private set; }

        private ComponentItem Selection => (ComponentItem)_list.SelectedItem;

        private void RefreshList(ArticleComponentTemplate select)
        {
            _list.BeginUpdate();
            try
            {
                _list.Items.Clear();
                foreach (ArticleComponentTemplate item in _builtIns)
                    _list.Items.Add(new ComponentItem(item, true));
                foreach (ArticleComponentTemplate item in _custom)
                    _list.Items.Add(new ComponentItem(item, false));

                int index = _list.Items.Cast<ComponentItem>().ToList().FindIndex(item => item.Template == select);
                _list.SelectedIndex = Math.Max(0, index);
            }
            finally
            {
                _list.EndUpdate();
            }
            _export.Enabled = _custom.Count != 0;
        }

        private void ShowSelection()
        {
            ComponentItem item = Selection;
            _edit.Text = item?.BuiltIn == true ? Get("Customize", "自訂") : Get("Edit", "編輯");
            _edit.Enabled = _canSave && item != null;
            _delete.Enabled = _edit.Enabled && !item.BuiltIn;
            _fieldPanel.SuspendLayout();
            try
            {
                while (_fieldPanel.Controls.Count > 0)
                    _fieldPanel.Controls[0].Dispose();
                _fieldPanel.AutoScrollPosition = Point.Empty;
                if (item != null)
                    _fieldPanel.Controls.Add(CreateFieldInputs(item));
            }
            finally
            {
                _fieldPanel.ResumeLayout();
            }
            UpdatePreview();
        }

        private Control CreateFieldInputs(ComponentItem item)
        {
            ArticleComponentTemplate template = item.Template;
            if (template.Fields.Count == 0)
                return new Label { Text = Get("This template has no fields.", "這個範本沒有輸入欄位。"), AutoSize = true };

            if (!_values.TryGetValue(template, out Dictionary<string, string> values))
            {
                values = new Dictionary<string, string>(StringComparer.Ordinal);
                foreach (ArticleComponentField field in template.Fields)
                {
                    values.Add(field.Name, field.Name == ArticleComponentTemplate.SelectionField ? _selectedText :
                        item.BuiltIn ? ArticleComponentCatalog.DefaultValue(field.Name) : string.Empty);
                }
                _values.Add(template, values);
            }

            var fields = new TableLayoutPanel
            {
                Dock = DockStyle.Top,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                ColumnCount = 2
            };
            fields.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 34));
            fields.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 66));

            foreach (ArticleComponentField field in template.Fields)
            {
                string label = item.BuiltIn || field.Name == ArticleComponentTemplate.SelectionField
                    ? ArticleComponentCatalog.FieldLabel(field.Name)
                    : field.Name;
                var input = new TextBox
                {
                    AccessibleName = label,
                    Anchor = AnchorStyles.Left | AnchorStyles.Right,
                    Multiline = !field.IsUrl,
                    AcceptsReturn = !field.IsUrl,
                    ScrollBars = field.IsUrl ? ScrollBars.None : ScrollBars.Vertical,
                    Height = field.IsUrl ? 24 : 42,
                    Text = field.IsUrl ? values[field.Name] : ArticleComponentTemplateEditor.DisplayLines(values[field.Name])
                };
                input.TextChanged += (sender, args) =>
                {
                    values[field.Name] = input.Text;
                    UpdatePreview();
                };
                int row = fields.RowCount++;
                fields.RowStyles.Add(new RowStyle(SizeType.AutoSize));
                fields.Controls.Add(new Label { Text = label, AutoEllipsis = true, Dock = DockStyle.Fill, TextAlign = ContentAlignment.MiddleLeft }, 0, row);
                fields.Controls.Add(input, 1, row);
            }
            return fields;
        }

        private void UpdatePreview()
        {
            _rendered = null;
            _status.Text = string.Empty;
            ComponentItem item = Selection;
            if (item != null)
            {
                try
                {
                    if (!_values.TryGetValue(item.Template, out Dictionary<string, string> values))
                        values = new Dictionary<string, string>();
                    _rendered = item.Template.Render(values, _selectedText);
                }
                catch (ArgumentException error)
                {
                    _status.Text = error.Message;
                }
            }
            _preview.Text = ArticleComponentTemplateEditor.DisplayLines(_rendered ?? string.Empty);
            _insert.Enabled = !string.IsNullOrWhiteSpace(_rendered);
        }

        private void InsertTemplate()
        {
            if (string.IsNullOrWhiteSpace(_rendered))
                return;
            ResultHtml = _rendered;
            DialogResult = DialogResult.OK;
        }

        private void EditTemplate(ArticleComponentTemplate source, bool builtIn)
        {
            string name = source?.Name ?? string.Empty;
            if (builtIn)
            {
                string suffix = Get(" (custom)", "（自訂）");
                name = name.Substring(0, Math.Min(name.Length, ArticleComponentTemplate.MaxNameLength - suffix.Length)) + suffix;
            }
            var otherNames = _custom.Where(item => item != source).Select(item => item.Name);
            using (var editor = new ArticleComponentTemplateEditor(name, source?.Html ?? string.Empty, otherNames, template =>
            {
                var next = new List<ArticleComponentTemplate>(_custom);
                int index = next.IndexOf(source);
                if (index >= 0)
                    next[index] = template;
                else
                    next.Add(template);
                SaveLibrary(next, template);
            }))
            {
                editor.ShowDialog(this);
            }
        }

        private void DeleteTemplate()
        {
            ArticleComponentTemplate template = Selection.Template;
            if (MessageBox.Show(this, Get("Delete this custom template?", "要刪除這個自訂範本嗎？") + "\n\n" + template.Name,
                Text, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2) != DialogResult.Yes)
                return;
            try
            {
                SaveLibrary(_custom.Where(item => item != template).ToList(), null);
            }
            catch (Exception error) when (ArticleComponentStore.IsFileError(error))
            {
                ShowError(Get("Could not delete the template.", "無法刪除範本。"), error);
            }
        }

        private void ImportTemplates()
        {
            using (var picker = new OpenFileDialog { Filter = JsonFilter, Title = Get("Import component templates", "匯入元件範本") })
            {
                if (picker.ShowDialog(this) != DialogResult.OK)
                    return;
                try
                {
                    var merged = ArticleComponentStore.Merge(_custom, ArticleComponentStore.Read(picker.FileName));
                    if (merged.Count > _custom.Count)
                        SaveLibrary(merged, merged[_custom.Count]);
                    else
                        MessageBox.Show(this, Get("The file has no new templates.", "檔案中沒有新範本。"), Text);
                }
                catch (Exception error) when (ArticleComponentStore.IsFileError(error))
                {
                    ShowError(Get("Could not import templates.", "無法匯入範本。"), error);
                }
            }
        }

        private void ExportTemplates()
        {
            using (var picker = new SaveFileDialog
            {
                Filter = JsonFilter,
                DefaultExt = "json",
                FileName = "ArticleComponents.json",
                Title = Get("Export custom templates", "匯出自訂範本")
            })
            {
                if (picker.ShowDialog(this) != DialogResult.OK)
                    return;
                try
                {
                    ArticleComponentStore.Write(picker.FileName, _custom);
                }
                catch (Exception error) when (ArticleComponentStore.IsFileError(error))
                {
                    ShowError(Get("Could not export templates.", "無法匯出範本。"), error);
                }
            }
        }

        private void SaveLibrary(List<ArticleComponentTemplate> next, ArticleComponentTemplate select)
        {
            ArticleComponentStore.Write(_path, next);
            foreach (ArticleComponentTemplate removed in _custom.Except(next))
                _values.Remove(removed);
            _custom = next;
            RefreshList(select);
        }

        private static string JsonFilter => Get("JSON files (*.json)|*.json", "JSON 檔案 (*.json)|*.json");

        private void ShowError(string message, Exception error)
        {
            MessageBox.Show(this, message + "\n\n" + error.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }

        private static Button ActionButton(string text, Action action)
        {
            var button = new Button { Text = text, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink };
            button.Click += (sender, args) => action();
            return button;
        }

        private static FlowLayoutPanel ButtonRow(bool rightAligned, params Button[] buttons)
        {
            var row = new FlowLayoutPanel
            {
                Dock = DockStyle.Fill,
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                FlowDirection = rightAligned ? FlowDirection.RightToLeft : FlowDirection.LeftToRight,
                WrapContents = !rightAligned
            };
            row.Controls.AddRange(buttons);
            return row;
        }

        private sealed class ComponentItem
        {
            internal ComponentItem(ArticleComponentTemplate template, bool builtIn)
            {
                Template = template;
                BuiltIn = builtIn;
            }

            internal ArticleComponentTemplate Template { get; }
            internal bool BuiltIn { get; }

            public override string ToString()
            {
                return BuiltIn ? Template.Name + Get(" (built-in)", "（內建）") : Template.Name;
            }
        }
    }
}
