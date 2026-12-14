// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Text;
using System.Globalization;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using OpenLiveWriter.ApplicationFramework;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.HtmlEditor;
using OpenLiveWriter.HtmlEditor.Controls;
using OpenLiveWriter.Localization;

namespace OpenLiveWriter.PostEditor.PostHtmlEditing
{
    // A compact formatting bar between the title and the body. Every item calls the same
    // editor API as the Ribbon, so the selection, undo stack and image attachments stay shared.
    internal sealed partial class BlogPostWebViewEditorControl
    {
        private const string ToolbarExpandedSetting = "WebViewFormattingToolbarExpanded";
        internal static readonly float[] ToolbarFontSizes = { 8, 10, 12, 14, 18, 24, 36 };
        private static readonly string[] ToolbarFonts =
        {
            "Arial", "Calibri", "Cambria", "Consolas", "Courier New", "Georgia", "Microsoft JhengHei",
            "PMingLiU", "Segoe UI", "Tahoma", "Times New Roman", "Verdana"
        };
        private static readonly Color[] ToolbarColors =
        {
            Color.Black, Color.FromArgb(0x59, 0x59, 0x59), Color.FromArgb(0xC0, 0x00, 0x00), Color.FromArgb(0xE3, 0x6C, 0x09),
            Color.FromArgb(0xFF, 0xC0, 0x00), Color.FromArgb(0x00, 0x80, 0x00), Color.FromArgb(0x00, 0x70, 0xC0), Color.FromArgb(0x70, 0x30, 0xA0)
        };
        private static readonly Color[] ToolbarHighlights =
        {
            Color.Yellow, Color.FromArgb(0xB4, 0xF0, 0xB4), Color.FromArgb(0xBD, 0xE3, 0xFF), Color.FromArgb(0xFF, 0xCC, 0xE5), Color.FromArgb(0xE6, 0xE6, 0xE6)
        };

        private sealed class ToolbarBinding
        {
            public ToolStripItem Item;
            public Func<bool> Enabled;
            public Func<bool> Latched;
        }

        private sealed class ToolbarChoice
        {
            public ToolbarChoice(string text, object value) { Text = text; Value = value; }
            public string Text { get; }
            public object Value { get; }
            public override string ToString() { return Text; }
        }

        private readonly List<ToolbarBinding> _toolbarBindings = new List<ToolbarBinding>();
        private readonly List<Image> _toolbarImages = new List<Image>();
        private ToolStrip _toolbar;
        private ToolStripComboBox _toolbarStyle, _toolbarFont, _toolbarSize;
        private ToolStripButton _toolbarPicture, _toolbarToggle;
        private Color _toolbarForeValue = Color.FromArgb(0xC0, 0x00, 0x00);
        private Color? _toolbarBackValue = Color.Yellow;
        private bool _toolbarExpanded = true, _syncingToolbar, _toolbarFontsLoaded, _toolbarClipboardImage;

        private static bool ToolbarZh => CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";
        private static string T(string zh, string en) { return ToolbarZh ? zh : en; }

        internal ToolStrip FormattingToolbar => _toolbar;
        internal bool ToolbarExpanded => _toolbarExpanded;

        private void InitializeToolbar()
        {
            int icon = Math.Max(16, (int)Math.Round(16 * DisplayHelper.ScalingFactorX));
            _toolbar = new ToolStrip
            {
                Name = "WebViewFormattingToolbar",
                Dock = DockStyle.Top,
                GripStyle = ToolStripGripStyle.Hidden,
                LayoutStyle = ToolStripLayoutStyle.HorizontalStackWithOverflow,
                CanOverflow = true,
                TabStop = false,
                ShowItemToolTips = true,
                Padding = new Padding(4, 1, 4, 2),
                ImageScalingSize = new Size(icon, icon),
                Renderer = new ToolbarRenderer(),
                AccessibleName = T("格式工具列", "Formatting toolbar"),
                AccessibleRole = AccessibleRole.ToolBar
            };
            _toolbar.SuspendLayout();

            Func<bool> format = () => CanApplyFormatting(null);
            _toolbarStyle = ToolbarCombo("toolbarStyle", T("段落樣式", "Paragraph style"), 92, ComboBoxStyle.DropDownList);
            foreach (var style in ToolbarStyles())
                _toolbarStyle.Items.Add(new ToolbarChoice(style.DisplayName, style));
            _toolbarStyle.SelectedIndexChanged += delegate
            {
                var choice = _toolbarStyle.SelectedItem as ToolbarChoice;
                if (!_syncingToolbar && choice != null) ApplyHtmlFormattingStyle((IHtmlFormattingStyle)choice.Value);
            };
            Bind(_toolbarStyle, format);

            _toolbarFont = ToolbarCombo("toolbarFont", ToolbarLabel(CommandId.FontFamily, "字型", "Font"), 118, ComboBoxStyle.DropDown);
            foreach (string font in ToolbarFonts) _toolbarFont.Items.Add(font);
            _toolbarFont.DropDown += delegate { LoadToolbarFonts(); };
            _toolbarFont.ComboBox.SelectionChangeCommitted += delegate { ApplyToolbarFont(_toolbarFont.SelectedItem as string); };
            Bind(_toolbarFont, format);

            _toolbarSize = ToolbarCombo("toolbarSize", ToolbarLabel(CommandId.FontSize, "字型大小", "Font size"), 44, ComboBoxStyle.DropDown);
            foreach (float size in ToolbarFontSizes) _toolbarSize.Items.Add(size.ToString(CultureInfo.CurrentCulture));
            _toolbarSize.ComboBox.SelectionChangeCommitted += delegate { ApplyToolbarSize(_toolbarSize.SelectedItem as string); };
            Bind(_toolbarSize, format);
            ToolbarSeparator();

            ToolbarButton("toolbarBold", CommandId.Bold, "粗體 (Ctrl+B)", "Bold (Ctrl+B)", "B", FontStyle.Bold, ApplyBold, format, () => SelectionBold);
            ToolbarButton("toolbarItalic", CommandId.Italic, "斜體 (Ctrl+I)", "Italic (Ctrl+I)", "I", FontStyle.Italic, ApplyItalic, format, () => SelectionItalic);
            ToolbarButton("toolbarUnderline", CommandId.Underline, "底線 (Ctrl+U)", "Underline (Ctrl+U)", "U", FontStyle.Underline, ApplyUnderline, format, () => SelectionUnderlined);
            ToolbarColorButton("toolbarForeColor", CommandId.FontColorPicker, "文字色彩", "Font color", false);
            ToolbarColorButton("toolbarBackColor", CommandId.FontBackgroundColor, "醒目提示色彩", "Highlight color", true);
            ToolbarSeparator();

            ToolbarButton("toolbarAlignLeft", CommandId.AlignLeft, "靠左對齊", "Align left", "≡", FontStyle.Regular,
                () => ApplyAlignment(EditorTextAlignment.Left), format, () => GetSelectionAlignment() == EditorTextAlignment.Left);
            ToolbarButton("toolbarAlignCenter", CommandId.AlignCenter, "置中", "Center", "≡", FontStyle.Regular,
                () => ApplyAlignment(EditorTextAlignment.Center), format, () => GetSelectionAlignment() == EditorTextAlignment.Center);
            ToolbarButton("toolbarAlignRight", CommandId.AlignRight, "靠右對齊", "Align right", "≡", FontStyle.Regular,
                () => ApplyAlignment(EditorTextAlignment.Right), format, () => GetSelectionAlignment() == EditorTextAlignment.Right);
            ToolbarButton("toolbarJustify", CommandId.Justify, "左右對齊", "Justify", "≡", FontStyle.Regular,
                () => ApplyAlignment(EditorTextAlignment.Justify), format, () => GetSelectionAlignment() == EditorTextAlignment.Justify);
            ToolbarSeparator();

            ToolbarButton("toolbarBullets", CommandId.Bullets, "項目符號", "Bullets", "•", FontStyle.Bold, ApplyBullets, format, () => SelectionBulleted);
            ToolbarButton("toolbarNumbers", CommandId.Numbers, "編號", "Numbering", "1.", FontStyle.Regular, ApplyNumbers, format, () => SelectionNumbered);
            ToolbarSeparator();

            ToolbarButton("toolbarLink", CommandId.InsertLink, "插入或編輯連結 (Ctrl+K)", "Insert or edit link (Ctrl+K)", "∞", FontStyle.Regular,
                InsertLink, () => CanInsertLink, () => CanRemoveLink);
            ToolbarButton("toolbarPasteImage", CommandId.Paste, "貼上剪貼簿圖片", "Paste picture from clipboard", "▤", FontStyle.Regular,
                () => PasteClipboard(true), () => BodyActive && _toolbarClipboardImage, null);
            ToolbarButton("toolbarInsertPicture", CommandId.InsertPictureFromFile, "插入本機圖片…", "Insert picture from this computer…", "▣", FontStyle.Regular,
                InsertToolbarPicture, CanInsertToolbarPicture, null);
            ToolbarSeparator();

            ToolbarButton("toolbarUndo", CommandId.Undo, "復原 (Ctrl+Z)", "Undo (Ctrl+Z)", "↶", FontStyle.Regular, Undo, () => CanUndo, null);
            ToolbarButton("toolbarRedo", CommandId.Redo, "重做 (Ctrl+Y)", "Redo (Ctrl+Y)", "↷", FontStyle.Regular, Redo, () => CanRedo, null);
            ToolbarButton("toolbarClearFormatting", CommandId.ClearFormatting, "清除格式", "Clear formatting", "T̸", FontStyle.Regular, ClearFormatting, format, null);

            _toolbarToggle = new ToolStripButton
            {
                Name = "toolbarToggle",
                Alignment = ToolStripItemAlignment.Right,
                Overflow = ToolStripItemOverflow.Never,
                DisplayStyle = ToolStripItemDisplayStyle.Text,
                AutoToolTip = false
            };
            _toolbarToggle.Click += delegate { SetToolbarExpanded(!_toolbarExpanded, true); };
            _toolbar.Items.Add(_toolbarToggle);

            // The hint sits at the far right and is the first item to overflow on narrow windows.
            _toolbarPicture = new ToolStripButton
            {
                Name = "toolbarPictureTools",
                Alignment = ToolStripItemAlignment.Right,
                Overflow = ToolStripItemOverflow.AsNeeded,
                DisplayStyle = ToolStripItemDisplayStyle.ImageAndText,
                Image = ToolbarIcon(CommandId.FormatImageTab) ?? ToolbarIcon(CommandId.InsertPictureFromFile),
                Text = T("圖片工具…", "Picture tools…"),
                ToolTipText = T("已選取圖片：可於功能區「圖片工具」調整大小、對齊、邊界與連結；按此開啟進階圖片工具。",
                    "Picture selected: use Picture Tools on the Ribbon for size, alignment, margins and links. Click to open the advanced picture tools."),
                Available = false
            };
            _toolbarPicture.Click += delegate
            {
                var picture = PictureState;
                if (picture != null) SendPictureCommand(picture, "classic", "format");
            };
            _toolbar.Items.Add(_toolbarPicture);

            _toolbar.MouseEnter += delegate { RefreshToolbarClipboard(); UpdateToolbar(); };
            _toolbar.ResumeLayout(false);

            // Dock order: title, toolbar, body.
            Controls.Add(_toolbar);
            Controls.SetChildIndex(_toolbar, Controls.GetChildIndex(_title));

            CommandStateChanged += delegate { UpdateToolbar(); };
            PictureStateChanged += delegate { UpdateToolbar(); };
            VisibleChanged += delegate { if (Visible) { RefreshToolbarClipboard(); UpdateToolbar(); } };
            _webView.WebMessageReceived += OnToolbarWebMessage;
            Disposed += delegate
            {
                foreach (var image in _toolbarImages) image.Dispose();
                _toolbarImages.Clear();
            };

            SetToolbarExpanded(ReadToolbarExpanded(), false);
        }

        private static IEnumerable<HtmlStylePicker.HtmlElementFormattingStyle> ToolbarStyles()
        {
            yield return new HtmlStylePicker.HtmlElementFormattingStyle(Res.Get(StringId.Paragraph), "p", mshtml._ELEMENT_TAG_ID.TAGID_P);
            yield return new HtmlStylePicker.HtmlElementFormattingStyle(Res.Get(StringId.Heading1), "h1", mshtml._ELEMENT_TAG_ID.TAGID_H1);
            yield return new HtmlStylePicker.HtmlElementFormattingStyle(Res.Get(StringId.Heading2), "h2", mshtml._ELEMENT_TAG_ID.TAGID_H2);
            yield return new HtmlStylePicker.HtmlElementFormattingStyle(Res.Get(StringId.Heading3), "h3", mshtml._ELEMENT_TAG_ID.TAGID_H3);
            yield return new HtmlStylePicker.HtmlElementFormattingStyle(Res.Get(StringId.Heading4), "h4", mshtml._ELEMENT_TAG_ID.TAGID_H4);
            yield return new HtmlStylePicker.HtmlElementFormattingStyle(Res.Get(StringId.Heading5), "h5", mshtml._ELEMENT_TAG_ID.TAGID_H5);
            yield return new HtmlStylePicker.HtmlElementFormattingStyle(Res.Get(StringId.Heading6), "h6", mshtml._ELEMENT_TAG_ID.TAGID_H6);
        }

        // Maps an editor block name to the paragraph list; other blocks (li, pre, td) show no style.
        internal static int ToolbarStyleIndex(string styleName)
        {
            switch (styleName)
            {
                case "p": return 0;
                case "h1": return 1;
                case "h2": return 2;
                case "h3": return 3;
                case "h4": return 4;
                case "h5": return 5;
                case "h6": return 6;
                default: return -1;
            }
        }

        internal static string ToolbarSizeText(float points)
        {
            return points > 0 && !Single.IsInfinity(points) && !Single.IsNaN(points)
                ? Math.Round(points, 1).ToString("0.#", CultureInfo.CurrentCulture) : String.Empty;
        }

        internal static float? ParseToolbarSize(string text)
        {
            float size;
            if (String.IsNullOrWhiteSpace(text)) return null;
            text = text.Trim().TrimEnd('t', 'T', 'p', 'P').Trim();
            if (!Single.TryParse(text, NumberStyles.Float, CultureInfo.CurrentCulture, out size) &&
                !Single.TryParse(text, NumberStyles.Float, CultureInfo.InvariantCulture, out size))
                return null;
            return size >= 1 && size <= 400 ? size : (float?)null;
        }

        private void Bind(ToolStripItem item, Func<bool> enabled, Func<bool> latched = null)
        {
            item.Enabled = false;
            _toolbarBindings.Add(new ToolbarBinding { Item = item, Enabled = enabled, Latched = latched });
        }

        private ToolStripComboBox ToolbarCombo(string name, string label, int width, ComboBoxStyle style)
        {
            var combo = new ToolStripComboBox
            {
                Name = name,
                DropDownStyle = style,
                AutoSize = false,
                Width = (int)Math.Round(width * DisplayHelper.ScalingFactorX),
                FlatStyle = FlatStyle.Standard,
                MaxDropDownItems = 16,
                ToolTipText = label,
                AccessibleName = label,
                Overflow = ToolStripItemOverflow.AsNeeded
            };
            if (style == ComboBoxStyle.DropDown)
            {
                combo.AutoCompleteMode = AutoCompleteMode.SuggestAppend;
                combo.AutoCompleteSource = AutoCompleteSource.ListItems;
            }
            combo.KeyDown += (sender, e) =>
            {
                if (e.KeyCode == Keys.Enter)
                {
                    e.Handled = e.SuppressKeyPress = true;
                    if (combo == _toolbarFont) ApplyToolbarFont(combo.Text);
                    else if (combo == _toolbarSize) ApplyToolbarSize(combo.Text);
                    else FocusBody();
                }
                else if (e.KeyCode == Keys.Escape)
                {
                    e.Handled = e.SuppressKeyPress = true;
                    FocusBody();
                    UpdateToolbar();
                }
            };
            combo.Leave += delegate { UpdateToolbar(); };
            _toolbar.Items.Add(combo);
            return combo;
        }

        private void ApplyToolbarFont(string font)
        {
            if (_syncingToolbar || String.IsNullOrWhiteSpace(font)) return;
            ApplyFontFamily(font.Trim());
        }

        private void ApplyToolbarSize(string text)
        {
            if (_syncingToolbar) return;
            var size = ParseToolbarSize(text);
            if (size.HasValue) ApplyFontSize(size.Value);
            else UpdateToolbar();
        }

        private void LoadToolbarFonts()
        {
            if (_toolbarFontsLoaded) return;
            _toolbarFontsLoaded = true;
            try
            {
                using (var fonts = new InstalledFontCollection())
                {
                    _toolbarFont.ComboBox.BeginUpdate();
                    foreach (var family in fonts.Families)
                        if (!_toolbarFont.Items.Contains(family.Name)) _toolbarFont.Items.Add(family.Name);
                    _toolbarFont.ComboBox.EndUpdate();
                }
            }
            catch (Exception ex) { Trace.WriteLine(ex); }
        }

        private void ToolbarSeparator()
        {
            _toolbar.Items.Add(new ToolStripSeparator { Overflow = ToolStripItemOverflow.AsNeeded });
        }

        private ToolStripButton ToolbarButton(string name, CommandId command, string zh, string en, string glyph, FontStyle glyphStyle,
            Action action, Func<bool> enabled, Func<bool> latched)
        {
            string label = ToolbarLabel(command, zh, en);
            var image = ToolbarIcon(command) ?? ToolbarGlyph(glyph, glyphStyle, null);
            var button = new ToolStripButton
            {
                Name = name,
                DisplayStyle = ToolStripItemDisplayStyle.Image,
                Image = image,
                ImageScaling = ToolStripItemImageScaling.SizeToFit,
                Text = label,
                ToolTipText = T(zh, en),
                AccessibleName = label,
                AutoToolTip = false,
                Overflow = ToolStripItemOverflow.AsNeeded
            };
            button.Click += delegate { if (button.Enabled) RunToolbarAction(action); };
            Bind(button, enabled, latched);
            _toolbar.Items.Add(button);
            return button;
        }

        private ToolStripSplitButton ToolbarColorButton(string name, CommandId command, string zh, string en, bool highlight)
        {
            string label = ToolbarLabel(command, zh, en);
            var button = new ToolStripSplitButton
            {
                Name = name,
                DisplayStyle = ToolStripItemDisplayStyle.Image,
                Text = label,
                ToolTipText = T(zh, en),
                AccessibleName = label,
                AutoToolTip = false,
                Overflow = ToolStripItemOverflow.AsNeeded
            };
            button.ButtonClick += delegate
            {
                if (highlight) RunToolbarAction(() => ApplyFontBackColor(_toolbarBackValue.HasValue ? _toolbarBackValue.Value.ToArgb() : (int?)null));
                else RunToolbarAction(() => ApplyFontForeColor(_toolbarForeValue.ToArgb()));
            };
            foreach (var color in highlight ? ToolbarHighlights : ToolbarColors)
            {
                var swatch = color;
                var item = new ToolStripMenuItem(ColorTranslator.ToHtml(color), ToolbarSwatch(color));
                item.Click += delegate { ChooseToolbarColor(button, highlight, swatch); };
                button.DropDownItems.Add(item);
            }
            if (highlight)
            {
                var none = new ToolStripMenuItem(T("無色彩", "No color"));
                none.Click += delegate { ChooseToolbarColor(button, true, null); };
                button.DropDownItems.Add(none);
            }
            button.DropDownItems.Add(new ToolStripSeparator());
            var more = new ToolStripMenuItem(T("其他色彩…", "More colors…"));
            more.Click += delegate
            {
                using (var dialog = new ColorDialog { FullOpen = true, AnyColor = true,
                    Color = highlight ? _toolbarBackValue ?? Color.Yellow : _toolbarForeValue })
                {
                    int generation = _generation;
                    if (dialog.ShowDialog(FindForm()) == DialogResult.OK && generation == _generation)
                        ChooseToolbarColor(button, highlight, dialog.Color);
                }
            };
            button.DropDownItems.Add(more);
            RefreshColorButton(button, highlight);
            Bind(button, () => CanApplyFormatting(null));
            _toolbar.Items.Add(button);
            return button;
        }

        private void ChooseToolbarColor(ToolStripSplitButton button, bool highlight, Color? color)
        {
            if (highlight) _toolbarBackValue = color;
            else if (color.HasValue) _toolbarForeValue = color.Value;
            RefreshColorButton(button, highlight);
            if (highlight) RunToolbarAction(() => ApplyFontBackColor(color.HasValue ? color.Value.ToArgb() : (int?)null));
            else RunToolbarAction(() => ApplyFontForeColor(_toolbarForeValue.ToArgb()));
        }

        private void RefreshColorButton(ToolStripSplitButton button, bool highlight)
        {
            var old = button.Image;
            button.Image = ToolbarGlyph(highlight ? "ab" : "A", FontStyle.Bold,
                highlight ? _toolbarBackValue ?? SystemColors.Window : _toolbarForeValue);
            if (old != null && _toolbarImages.Remove(old)) old.Dispose();
        }

        // Toolbar clicks must not change the body selection; the page restores its saved range.
        private void RunToolbarAction(Action action)
        {
            if (_failed || IsDisposed) return;
            try { action(); }
            catch (Exception ex) { Trace.WriteLine(ex); }
            UpdateToolbar();
        }

        private bool CanInsertToolbarPicture()
        {
            if (!BodyActive || IsDisposed) return false;
            return CommandManager?.Get(CommandId.InsertPictureFromFile) != null || (_files != null && _images != null);
        }

        private void InsertToolbarPicture()
        {
            // Prefer the Ribbon command: it owns the file dialog, filters and attachment flow.
            if (CommandManager?.Get(CommandId.InsertPictureFromFile) != null)
            {
                CommandManager.Execute(CommandId.InsertPictureFromFile);
                return;
            }
            using (var dialog = new OpenFileDialog
            {
                Multiselect = true,
                Title = T("插入圖片", "Insert Picture"),
                Filter = T("圖片", "Pictures") + "|*.gif;*.jpg;*.jpeg;*.png;*.bmp|" + T("所有檔案", "All files") + "|*.*"
            })
            {
                int generation = _generation;
                if (dialog.ShowDialog(FindForm()) == DialogResult.OK && generation == _generation)
                    InsertImages(dialog.FileNames);
            }
        }

        private void RefreshToolbarClipboard()
        {
            try { _toolbarClipboardImage = Clipboard.ContainsImage() || Clipboard.ContainsFileDropList() || Clipboard.ContainsData("PNG") || Clipboard.ContainsData("image/png"); }
            catch (Exception ex) when (ex is System.Runtime.InteropServices.ExternalException || ex is System.Threading.ThreadStateException)
            {
                _toolbarClipboardImage = false;
            }
        }

        private void OnToolbarWebMessage(object sender, CoreWebView2WebMessageReceivedEventArgs args)
        {
            if (_failed || IsDisposed) return;
            string message;
            try { message = args.TryGetWebMessageAsString(); }
            catch (ArgumentException) { return; }
            // pictureTool:<generation>:<tool>:<occurrence>:<src>, sent by the page for the selected picture.
            string prefix = "pictureTool:" + _generation + ":format:";
            if (message == null || !message.StartsWith(prefix, StringComparison.Ordinal) || !Visible) return;
            string[] parts = message.Substring(prefix.Length).Split(new[] { ':' }, 2);
            int occurrence;
            if (parts.Length != 2 || !Int32.TryParse(parts[0], NumberStyles.None, CultureInfo.InvariantCulture, out occurrence) || parts[1].Length == 0)
                return;
            int generation = _generation;
            BeginInvoke(new Action(() =>
            {
                if (generation == _generation && Visible && !_failed)
                    PictureFormatRequested?.Invoke(parts[1], occurrence);
            }));
        }

        internal void SetToolbarExpanded(bool expanded, bool persist)
        {
            _toolbarExpanded = expanded;
            _toolbar.SuspendLayout();
            foreach (var binding in _toolbarBindings) binding.Item.Available = expanded;
            foreach (ToolStripItem item in _toolbar.Items)
                if (item is ToolStripSeparator) item.Available = expanded;
            _toolbarToggle.Text = expanded ? "▴" : "▾ " + T("格式工具列", "Formatting");
            _toolbarToggle.ToolTipText = expanded ? T("隱藏格式工具列", "Hide formatting toolbar") : T("顯示格式工具列", "Show formatting toolbar");
            _toolbarToggle.AccessibleName = _toolbarToggle.ToolTipText;
            _toolbar.ResumeLayout(true);
            if (persist)
            {
                try { PostEditorSettings.SettingsKey.SetBoolean(ToolbarExpandedSetting, expanded); }
                catch (Exception ex) { Trace.WriteLine(ex); }
            }
            UpdateToolbar();
        }

        private static bool ReadToolbarExpanded()
        {
            try { return PostEditorSettings.SettingsKey.GetBoolean(ToolbarExpandedSetting, true); }
            catch (Exception ex) { Trace.WriteLine(ex); return true; }
        }

        internal void UpdateToolbar()
        {
            if (_toolbar == null || IsDisposed || _syncingToolbar) return;
            bool live = !_failed && Visible;
            _syncingToolbar = true;
            _toolbar.SuspendLayout();
            try
            {
                foreach (var binding in _toolbarBindings)
                {
                    bool enabled = live && binding.Enabled();
                    if (binding.Item.Enabled != enabled) binding.Item.Enabled = enabled;
                    var button = binding.Item as ToolStripButton;
                    if (button != null && binding.Latched != null)
                    {
                        bool latched = enabled && binding.Latched();
                        if (button.Checked != latched) button.Checked = latched;
                    }
                }

                bool format = live && CanApplyFormatting(null);
                if (!_toolbarStyle.Focused)
                {
                    int index = format ? ToolbarStyleIndex(SelectionStyleName) : -1;
                    if (_toolbarStyle.SelectedIndex != index) _toolbarStyle.SelectedIndex = index;
                }
                if (!_toolbarFont.Focused)
                {
                    string font = format ? SelectionFontFamily : String.Empty;
                    if (_toolbarFont.Text != font) _toolbarFont.Text = font;
                }
                if (!_toolbarSize.Focused)
                {
                    string size = format ? ToolbarSizeText(SelectionFontSize) : String.Empty;
                    if (_toolbarSize.Text != size) _toolbarSize.Text = size;
                }

                bool picture = live && _toolbarExpanded && PictureState != null;
                if (_toolbarPicture.Available != picture) _toolbarPicture.Available = picture;
                _toolbarPicture.Enabled = picture;
            }
            finally
            {
                _toolbar.ResumeLayout(true);
                _syncingToolbar = false;
            }
        }

        private static string ToolbarLabel(CommandId id, string zh, string en)
        {
            try
            {
                string label = new Command(id).LabelTitle;
                if (!String.IsNullOrWhiteSpace(label)) return label.Replace("&&", "\u0001").Replace("&", "").Replace("\u0001", "&");
            }
            catch (Exception ex) { Trace.WriteLine(ex); }
            return T(zh, en);
        }

        private static Image ToolbarIcon(CommandId id)
        {
            try
            {
                // Cached by ResourceHelper; never dispose these.
                string name = id.ToString();
                return (SystemInformation.HighContrast ? CommandResourceLoader.LoadCommandBitmap(name, "SmallHighContrastImage") : null)
                    ?? CommandResourceLoader.LoadCommandBitmap(name, "SmallImage");
            }
            catch (Exception ex) { Trace.WriteLine(ex); return null; }
        }

        private Image ToolbarGlyph(string glyph, FontStyle style, Color? bar)
        {
            int size = _toolbar.ImageScalingSize.Height;
            var bitmap = new Bitmap(size, size);
            using (var g = Graphics.FromImage(bitmap))
            using (var font = new Font("Segoe UI", size * (glyph.Length > 1 ? 0.5f : 0.68f), style, GraphicsUnit.Pixel))
            using (var brush = new SolidBrush(SystemColors.ControlText))
            using (var format = new StringFormat { Alignment = StringAlignment.Center, LineAlignment = StringAlignment.Center })
            {
                g.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                float textHeight = bar.HasValue ? size * 0.8f : size;
                g.DrawString(glyph, font, brush, new RectangleF(0, -1, size, textHeight), format);
                if (bar.HasValue)
                {
                    int barHeight = Math.Max(3, size / 5);
                    using (var fill = new SolidBrush(bar.Value))
                        g.FillRectangle(fill, 1, size - barHeight, size - 2, barHeight);
                    using (var pen = new Pen(SystemColors.ControlDark))
                        g.DrawRectangle(pen, 1, size - barHeight, size - 3, barHeight - 1);
                }
            }
            _toolbarImages.Add(bitmap);
            return bitmap;
        }

        private Image ToolbarSwatch(Color color)
        {
            int size = _toolbar.ImageScalingSize.Height;
            var bitmap = new Bitmap(size, size);
            using (var g = Graphics.FromImage(bitmap))
            using (var fill = new SolidBrush(color))
            using (var pen = new Pen(SystemColors.ControlDark))
            {
                g.FillRectangle(fill, 1, 1, size - 3, size - 3);
                g.DrawRectangle(pen, 1, 1, size - 3, size - 3);
            }
            _toolbarImages.Add(bitmap);
            return bitmap;
        }

        // Flat bar that blends with the title and body, separated by a single hairline.
        private sealed class ToolbarRenderer : ToolStripProfessionalRenderer
        {
            public ToolbarRenderer() : base(new ProfessionalColorTable { UseSystemColors = true })
            {
                RoundedEdges = false;
            }

            protected override void OnRenderToolStripBackground(ToolStripRenderEventArgs e)
            {
                if (e.ToolStrip is ToolStripDropDown) { base.OnRenderToolStripBackground(e); return; }
                using (var brush = new SolidBrush(SystemColors.Window))
                    e.Graphics.FillRectangle(brush, e.AffectedBounds);
            }

            protected override void OnRenderToolStripBorder(ToolStripRenderEventArgs e)
            {
                if (e.ToolStrip is ToolStripDropDown) { base.OnRenderToolStripBorder(e); return; }
                using (var pen = new Pen(SystemColors.ControlLight))
                    e.Graphics.DrawLine(pen, 0, e.ToolStrip.Height - 1, e.ToolStrip.Width, e.ToolStrip.Height - 1);
            }
        }
    }
}
