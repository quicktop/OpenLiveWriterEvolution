// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class SeoPanel : UserControl
    {
        private readonly bool _chinese = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";
        private readonly Label _status = CreateLabel("SeoStatus");
        private readonly Button _retry = new Button { Name = "SeoRetry", AutoSize = true, Visible = false };
        private readonly TextBox _search = new TextBox { Name = "SeoSearch", Dock = DockStyle.Fill, Enabled = false };
        private readonly ListBox _fields = new ListBox { Name = "SeoFields", Dock = DockStyle.Fill, IntegralHeight = false, HorizontalScrollbar = true };
        private readonly Label _key = CreateLabel("SeoKey");
        private readonly Label _description = CreateLabel("SeoDescription");
        private readonly TextBox _text = new TextBox { Name = "SeoValue", Dock = DockStyle.Fill, Multiline = true, Height = 60, ScrollBars = ScrollBars.Vertical };
        private readonly ComboBox _boolean = new ComboBox { Name = "SeoBoolean", Dock = DockStyle.Fill, DropDownStyle = ComboBoxStyle.DropDownList };
        private readonly Label _feedback = CreateLabel("SeoFeedback");
        private readonly Label _count = CreateLabel("SeoCount");
        private readonly Button _restore = new Button { Name = "SeoRestore", AutoSize = true };
        private readonly Label _previewTitle = CreateLabel("SeoPreviewTitle");
        private readonly Label _previewDescription = CreateLabel("SeoPreviewDescription");
        private readonly TableLayoutPanel _editor = CreateColumn();
        private readonly TableLayoutPanel _preview = CreateColumn();

        private IReadOnlyList<SeoMetaField> _schema = new SeoMetaField[0];
        private Func<string> _fetchSchema;
        private SeoMetaEdits _edits;
        private SeoMetaField _field;
        private int _loadVersion;
        private bool _updatingControls;

        internal event EventHandler CloseRequested;

        internal SeoPanel()
        {
            AutoScaleMode = AutoScaleMode.Font;
            Width = 320;
            MinimumSize = new Size(230, 0);

            var header = new TableLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, ColumnCount = 2 };
            header.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            header.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            var heading = CreateLabel("SeoHeading");
            heading.Text = Local("SEO custom fields", "SEO 自訂欄位");
            heading.Anchor = AnchorStyles.Left;
            var close = new Button { Name = "SeoClose", AutoSize = true, Text = Local("Close", "關閉") };
            close.Click += (sender, args) => CloseRequested?.Invoke(this, EventArgs.Empty);
            header.Controls.Add(heading, 0, 0);
            header.Controls.Add(close, 1, 0);

            _retry.Text = Local("Retry", "重試");
            _retry.Click += async (sender, args) => await LoadSchemaAsync();
            _search.AccessibleName = Local("Search fields", "搜尋欄位");
            _search.TextChanged += (sender, args) => FilterFields();
            _fields.AccessibleName = Local("WordPress custom fields", "WordPress 自訂欄位");
            _fields.SelectedIndexChanged += (sender, args) =>
            {
                if (!_updatingControls)
                    ShowSelectedField();
            };

            _text.TextChanged += (sender, args) => SaveInput(_text.Text);
            _boolean.Items.AddRange(new object[] { Local("True", "是"), Local("False", "否") });
            _boolean.SelectedIndexChanged += (sender, args) =>
            {
                if (_boolean.SelectedIndex >= 0)
                    SaveInput(_boolean.SelectedIndex == 0 ? "true" : "false");
            };
            _restore.Text = Local("Restore original value", "復原原始值");
            _restore.Click += (sender, args) => RestoreSelectedField();

            AddRow(_editor, _key);
            AddRow(_editor, _description);
            AddRow(_editor, _text);
            AddRow(_editor, _boolean);
            AddRow(_editor, _count);
            AddRow(_editor, _feedback);
            AddRow(_editor, _restore);
            _editor.Visible = false;

            var previewHeading = CreateLabel("SeoPreviewHeading");
            previewHeading.Text = Local("SEO text preview", "SEO 文字預覽");
            AddRow(_preview, previewHeading);
            AddRow(_preview, _previewTitle);
            AddRow(_preview, _previewDescription);
            _preview.Visible = false;

            var layout = CreateColumn();
            layout.AutoSize = false;
            layout.AutoScroll = true;
            layout.Padding = new Padding(10);
            AddRow(layout, header);
            AddRow(layout, _status);
            AddRow(layout, _retry);
            var searchLabel = CreateLabel("SeoSearchLabel");
            searchLabel.Text = _search.AccessibleName;
            AddRow(layout, searchLabel);
            AddRow(layout, _search);
            _fields.MinimumSize = new Size(0, 72);
            AddRow(layout, _fields, SizeType.Percent);
            AddRow(layout, _editor);
            AddRow(layout, _preview);
            layout.ClientSizeChanged += (sender, args) =>
            {
                int width = Math.Max(100, layout.ClientSize.Width - layout.Padding.Horizontal - 24);
                var wrap = new Size(width, 0);
                _status.MaximumSize = _key.MaximumSize = _description.MaximumSize =
                    _feedback.MaximumSize = _previewTitle.MaximumSize = _previewDescription.MaximumSize = wrap;
            };
            Controls.Add(layout);
        }

        internal async void Bind(BlogPost post, Func<string> fetchSchema, Action markDirty)
        {
            if (IsDisposed || Disposing)
                return;

            ++_loadVersion;
            _edits = post == null ? null : new SeoMetaEdits(post, markDirty);
            _fetchSchema = fetchSchema;
            _schema = new SeoMetaField[0];
            _search.Clear();
            FilterFields();
            await LoadSchemaAsync();
        }

        private async Task LoadSchemaAsync()
        {
            int version = ++_loadVersion;
            Func<string> fetch = _fetchSchema;
            _retry.Visible = false;
            _search.Enabled = false;

            if (_edits == null || fetch == null)
            {
                _status.Text = Local("This site does not provide WordPress REST custom fields for this post.",
                    "這個網站未提供這篇文章的 WordPress REST 自訂欄位。");
                return;
            }

            _status.Text = Local("Loading site fields…", "正在載入網站欄位…");
            IReadOnlyList<SeoMetaField> schema;
            try
            {
                schema = await Task.Run(() => SeoMetaField.ReadFields(fetch()));
            }
            catch (Exception)
            {
                if (IsCurrent(version))
                {
                    _status.Text = Local("Could not load site fields.", "無法載入網站欄位。");
                    _retry.Visible = true;
                }

                return;
            }

            if (!IsCurrent(version))
                return;

            try
            {
                if (schema.Count > 0)
                    _edits.ValidateStoredData();
            }
            catch (JsonException)
            {
                _status.Text = Local("This draft's custom-field data could not be read.", "無法讀取這份草稿的自訂欄位資料。");
                return;
            }

            _schema = schema;
            _search.Enabled = schema.Count > 0;
            _status.Text = schema.Count == 0
                ? Local("This site exposes no custom fields for this post in WordPress REST.", "這個網站未透過 WordPress REST 開放這篇文章的自訂欄位。")
                : string.Empty;
            _retry.Visible = schema.Count == 0;
            FilterFields();
        }

        private void FilterFields()
        {
            string query = _search.Text.Trim();
            SeoMetaField previous = _field;
            _updatingControls = true;
            _fields.BeginUpdate();
            try
            {
                _fields.Items.Clear();
                foreach (SeoMetaField field in _schema)
                {
                    string caption = FieldCaption(field);
                    if (!field.Matches(query) && caption.IndexOf(query, StringComparison.OrdinalIgnoreCase) < 0)
                        continue;

                    int index = _fields.Items.Add(new FieldItem(field, caption));
                    if (field == previous)
                        _fields.SelectedIndex = index;
                }

                if (_fields.SelectedIndex < 0 && _fields.Items.Count > 0)
                    _fields.SelectedIndex = 0;
            }
            finally
            {
                _fields.EndUpdate();
                _updatingControls = false;
            }

            if (_schema.Count > 0)
                _status.Text = _fields.Items.Count == 0 ? Local("No matching fields.", "找不到相符欄位。") : string.Empty;

            if (previous != (_fields.SelectedItem as FieldItem)?.Field)
                ShowSelectedField();
        }

        private void ShowSelectedField()
        {
            _field = (_fields.SelectedItem as FieldItem)?.Field;
            _editor.Visible = _field != null;
            if (_field == null)
            {
                _preview.Visible = false;
                return;
            }

            _updatingControls = true;
            try
            {
                bool pending;
                JToken value = _edits.Value(_field, out pending);
                _key.Text = FieldCaption(_field);
                _description.Text = _field.Description;
                _description.Visible = _description.Text.Length > 0;
                bool useBoolean = _field.Type == "boolean" && !_field.IsReadOnly;
                _boolean.Visible = useBoolean;
                _boolean.AccessibleName = _key.Text;
                _boolean.SelectedIndex = value?.Type == JTokenType.Boolean ? ((bool)value ? 0 : 1) : -1;
                _text.Visible = !useBoolean;
                _text.Enabled = true;
                _text.ReadOnly = _field.IsReadOnly;
                _text.AccessibleName = _key.Text;
                _text.Text = SeoMetaField.DisplayValue(value);
                _restore.Visible = !_field.IsReadOnly || pending;
                _restore.Enabled = pending;
                _boolean.Enabled = true;
                ShowFieldFeedback(value, pending);
                ShowPreview();
            }
            catch (JsonException)
            {
                ShowUnreadableValue();
            }
            finally
            {
                _updatingControls = false;
            }
        }

        private void SaveInput(string input)
        {
            if (_updatingControls || _field == null || _field.IsReadOnly)
                return;

            SeoMetaEdits edits = _edits;
            SeoMetaField field = _field;
            int version = _loadVersion;
            try
            {
                bool accepted = edits.TrySetValue(field, input);
                if (!IsCurrent(version) || _field != field)
                    return;

                bool pending;
                JToken value = edits.Value(field, out pending);
                _restore.Enabled = !accepted || pending;
                ShowFieldFeedback(value, pending);
                if (!accepted)
                {
                    _feedback.Text = Local("Value does not match the site’s field rules. The last valid value was kept.",
                        "輸入不符合網站欄位規則，已保留上一個有效值。");
                }

                ShowPreview();
            }
            catch (JsonException)
            {
                if (IsCurrent(version))
                    ShowUnreadableValue();
            }
        }

        private void RestoreSelectedField()
        {
            if (_field == null)
                return;

            int version = _loadVersion;
            try
            {
                _edits.Restore(_field);
                if (IsCurrent(version))
                    ShowSelectedField();
            }
            catch (JsonException)
            {
                if (IsCurrent(version))
                    ShowUnreadableValue();
            }
        }

        private void ShowFieldFeedback(JToken value, bool pending)
        {
            _count.Visible = _field.Type == "string";
            _count.Text = CharacterCount(_text.Text);
            if (_field.IsSiteReadOnly)
                _feedback.Text = Local("Read-only on this site.", "網站將此欄位設為唯讀。");
            else if (_field.IsReadOnly)
                _feedback.Text = Local("Read-only because this field uses unsupported rules or a different value type.",
                    "此欄位使用目前不支援的規則或資料類型，僅供檢視。");
            else if (pending)
                _feedback.Text = Local("Changed in this draft.", "已在這份草稿中變更。");
            else if (value == null || value.Type == JTokenType.Null)
                _feedback.Text = Local("No saved value.", "目前沒有已儲存的值。");
            else
                _feedback.Text = string.Empty;
        }

        private void ShowUnreadableValue()
        {
            _feedback.Text = Local("This draft's custom-field data could not be read.", "無法讀取這份草稿的自訂欄位資料。");
            _text.Enabled = _boolean.Enabled = _restore.Enabled = false;
            _count.Visible = _preview.Visible = false;
        }

        private void ShowPreview()
        {
            bool title = ShowPreviewLine(_previewTitle, SeoFieldRole.Title);
            bool description = ShowPreviewLine(_previewDescription, SeoFieldRole.Description);
            _preview.Visible = title || description;
        }

        private bool ShowPreviewLine(Label label, SeoFieldRole role)
        {
            SeoMetaField field = _field.Role == role ? _field : _schema.FirstOrDefault(item => item.Role == role);
            label.Visible = field != null;
            if (field == null)
                return false;

            bool pending;
            string value = SeoMetaField.DisplayValue(_edits.Value(field, out pending));
            string preview = value.Length == 0 ? Local("(empty)", "（空白）") : value.Replace('\r', ' ').Replace('\n', ' ');
            if (preview.Length > 160)
                preview = preview.Substring(0, char.IsHighSurrogate(preview[159]) ? 159 : 160) + "…";
            label.Text = RoleCaption(role) + " · " + CharacterCount(value) + Environment.NewLine + preview;
            return true;
        }

        private bool IsCurrent(int version)
        {
            return !IsDisposed && !Disposing && _loadVersion == version;
        }

        private string FieldCaption(SeoMetaField field)
        {
            string name = field.Role == SeoFieldRole.Custom ? field.Title : RoleCaption(field.Role);
            return string.IsNullOrEmpty(name) || name == field.Key ? field.Key : name + " · " + field.Key;
        }

        private string RoleCaption(SeoFieldRole role)
        {
            return role == SeoFieldRole.Title ? Local("SEO title", "SEO 標題") : Local("SEO description", "SEO 描述");
        }

        private string CharacterCount(string text)
        {
            return string.Format(CultureInfo.CurrentCulture, Local("{0} characters", "{0} 字"), SeoMetaField.CountCharacters(text));
        }

        private string Local(string english, string chinese)
        {
            return _chinese ? chinese : english;
        }

        private static Label CreateLabel(string name)
        {
            return new Label { Name = name, AutoSize = true, UseMnemonic = false, Dock = DockStyle.Fill };
        }

        private static TableLayoutPanel CreateColumn()
        {
            var table = new TableLayoutPanel { AutoSize = true, Dock = DockStyle.Fill, ColumnCount = 1 };
            table.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            return table;
        }

        private static void AddRow(TableLayoutPanel table, Control control, SizeType sizeType = SizeType.AutoSize)
        {
            int row = table.RowCount++;
            table.RowStyles.Add(new RowStyle(sizeType, sizeType == SizeType.Percent ? 100 : 0));
            table.Controls.Add(control, 0, row);
        }

        private sealed class FieldItem
        {
            internal SeoMetaField Field { get; }
            private readonly string _caption;

            internal FieldItem(SeoMetaField field, string caption)
            {
                Field = field;
                _caption = caption;
            }

            public override string ToString()
            {
                return _caption;
            }
        }
    }
}
