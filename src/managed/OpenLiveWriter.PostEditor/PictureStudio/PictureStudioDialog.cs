// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class PictureStudioDialog : Form
    {
        private const int MaximumSources = 100;
        private const string ImageExtensions = "*.png;*.jpg;*.jpeg;*.jpe;*.jfif;*.bmp;*.gif";

        private readonly PictureStudioBatch _batch = new PictureStudioBatch();
        private readonly System.Windows.Forms.Timer _previewTimer = new System.Windows.Forms.Timer { Interval = 180 };
        private readonly ListBox _sources = new ListBox
        {
            Dock = DockStyle.Fill,
            SelectionMode = SelectionMode.MultiExtended,
            HorizontalScrollbar = true,
            IntegralHeight = false,
            FormattingEnabled = true
        };
        private readonly PictureBox _preview = new PictureBox
        {
            Dock = DockStyle.Fill,
            SizeMode = PictureBoxSizeMode.CenterImage,
            BackColor = SystemColors.ControlDark,
            TabStop = false
        };
        private readonly Label _previewMessage = new Label { Dock = DockStyle.Bottom, AutoSize = true };
        private readonly Label _status = new Label { Dock = DockStyle.Fill, AutoEllipsis = true, TextAlign = ContentAlignment.MiddleLeft };
        private readonly Label _webpHint = new Label { AutoSize = true, Dock = DockStyle.Top };
        private readonly ProgressBar _progress = new ProgressBar { Dock = DockStyle.Bottom, Visible = false };
        private readonly ComboBox _preset = new ComboBox { Dock = DockStyle.Fill, MaxLength = 48 };
        private readonly ComboBox _format = Choice("PNG", "JPEG", "WebP");
        private readonly ComboBox _font = Choice(L("System default", "系統預設"));
        private readonly ComboBox _position = Choice(L("Bottom right", "右下"), L("Bottom left", "左下"),
            L("Top right", "右上"), L("Top left", "左上"), L("Center", "置中"));
        private readonly NumericUpDown _width = Number(1, PictureStudioSettings.MaximumOutputSide);
        private readonly NumericUpDown _height = Number(1, PictureStudioSettings.MaximumOutputSide);
        private readonly NumericUpDown _quality = Number(1, 100);
        private readonly NumericUpDown _fontSize = Number(6, 256);
        private readonly NumericUpDown _opacity = Number(0, 100);
        private readonly TextBox _naming = new TextBox { Dock = DockStyle.Fill, MaxLength = 120 };
        private readonly TextBox _watermark = new TextBox { Dock = DockStyle.Fill, MaxLength = 160 };
        private readonly Button _remove = CreateButton(L("Remove", "移除"));
        private readonly Button _insert = CreateButton(L("Process and insert", "處理並插入"));
        private readonly Button _cancel = CreateButton(L("Cancel", "取消"));
        private readonly TableLayoutPanel _body = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 3, RowCount = 1 };
        private List<PictureStudioPreset> _presets = new List<PictureStudioPreset>();
        private CancellationTokenSource _cancellation;
        private bool _applyingSettings;
        private bool _resourcesDisposed;

        internal PictureStudioDialog()
        {
            Text = L("Picture Studio", "批次圖片處理中心");
            AutoScaleMode = AutoScaleMode.Font;
            StartPosition = FormStartPosition.CenterParent;
            ClientSize = new Size(1060, 640);
            MinimumSize = new Size(820, 550);
            ShowInTaskbar = false;
            MaximizeBox = false;
            MinimizeBox = false;
            Padding = new Padding(10);

            var files = CreateButton(L("Add files…", "加入檔案…"));
            files.Click += (sender, args) => Browse();
            var clipboard = CreateButton(L("Paste", "貼上"));
            clipboard.Click += (sender, args) => Paste();
            _remove.Click += (sender, args) => RemoveSelected();
            _sources.Format += (sender, args) => args.Value = Path.GetFileName((string)args.ListItem);
            _sources.SelectedIndexChanged += (sender, args) => RefreshControls();
            var sourceButtons = ButtonRow();
            sourceButtons.Controls.AddRange(new Control[] { files, clipboard, _remove });
            var sourcesGroup = new GroupBox { Text = L("Images", "圖片"), Dock = DockStyle.Fill };
            sourcesGroup.Controls.Add(_sources);
            sourcesGroup.Controls.Add(sourceButtons);

            var previewGroup = new GroupBox { Text = L("Preview", "預覽"), Dock = DockStyle.Fill };
            previewGroup.Controls.Add(_preview);
            previewGroup.Controls.Add(_previewMessage);
            _preview.SizeChanged += (sender, args) => SchedulePreview();
            _previewTimer.Tick += (sender, args) => RenderPreview();

            _body.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 240));
            _body.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            _body.ColumnStyles.Add(new ColumnStyle(SizeType.Absolute, 290));
            _body.Controls.Add(sourcesGroup, 0, 0);
            _body.Controls.Add(previewGroup, 1, 0);
            _body.Controls.Add(CreateSettingsPanel(), 2, 0);

            _cancel.DialogResult = DialogResult.Cancel;
            _cancel.Click += (sender, args) => _cancellation?.Cancel();
            _insert.Click += ProcessAndInsert;
            AcceptButton = _insert;
            CancelButton = _cancel;
            var buttons = ButtonRow();
            buttons.Dock = DockStyle.Fill;
            buttons.FlowDirection = FlowDirection.RightToLeft;
            buttons.Controls.AddRange(new Control[] { _cancel, _insert });
            var footer = new TableLayoutPanel { Dock = DockStyle.Bottom, Height = 40, ColumnCount = 2 };
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            footer.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            footer.Controls.Add(_status, 0, 0);
            footer.Controls.Add(buttons, 1, 0);

            Controls.Add(_body);
            Controls.Add(_progress);
            Controls.Add(footer);

            LoadFonts();
            ApplySettings(new PictureStudioSettings());
            try
            {
                _presets = PictureStudioPresets.Load();
                BindPresets();
            }
            catch (Exception error) when (IsSettingsError(error))
            {
                ReportSettingsError(error);
            }
        }

        internal string[] ProcessedPaths { get; private set; } = Array.Empty<string>();

        private Control CreateSettingsPanel()
        {
            var panel = new GroupBox { Text = L("Processing settings", "處理設定"), Dock = DockStyle.Fill };
            var scroll = new Panel { AutoScroll = true, Dock = DockStyle.Fill };
            var grid = new TableLayoutPanel { Dock = DockStyle.Top, AutoSize = true, ColumnCount = 2, Padding = new Padding(4) };
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            grid.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            panel.Controls.Add(scroll);
            scroll.Controls.Add(grid);

            AddField(grid, L("Preset", "範本"), _preset);
            var save = CreateButton(L("Save preset", "儲存範本"));
            var delete = CreateButton(L("Delete", "刪除"));
            save.Click += (sender, args) => SavePreset();
            delete.Click += (sender, args) => DeletePreset();
            _preset.SelectionChangeCommitted += (sender, args) =>
            {
                var preset = _preset.SelectedItem as PictureStudioPreset;
                if (preset != null)
                    ApplySettings(preset.Settings);
            };
            var presetButtons = ButtonRow();
            presetButtons.Controls.AddRange(new Control[] { save, delete });
            AddFullRow(grid, presetButtons);

            AddField(grid, L("Max width (px)", "寬度上限（像素）"), _width);
            AddField(grid, L("Max height (px)", "高度上限（像素）"), _height);
            AddField(grid, L("Format", "格式"), _format);
            AddField(grid, L("Quality (%)", "品質（%）"), _quality);
            _webpHint.Text = L("WebP encoding is unavailable on this computer.", "這台電腦無法使用 WebP 編碼。");
            AddFullRow(grid, _webpHint);
            AddField(grid, L("File name", "檔名"), _naming);
            AddFullRow(grid, new Label
            {
                AutoSize = true,
                Padding = new Padding(0, 0, 0, 6),
                Text = L("{name}: original  {index}: number", "{name} 原始檔名　{index} 編號")
            });
            AddField(grid, L("Watermark text", "浮水印文字"), _watermark);
            AddField(grid, L("Font", "字型"), _font);
            AddField(grid, L("Font size (px)", "字級（像素）"), _fontSize);
            AddField(grid, L("Position", "位置"), _position);
            AddField(grid, L("Opacity (%)", "不透明度（%）"), _opacity);

            foreach (var numeric in new[] { _width, _height, _quality, _fontSize, _opacity })
                numeric.ValueChanged += (sender, args) => RefreshControls();
            foreach (var combo in new[] { _format, _font, _position })
                combo.SelectedIndexChanged += (sender, args) => RefreshControls();
            _naming.TextChanged += (sender, args) => RefreshControls();
            _watermark.TextChanged += (sender, args) => RefreshControls();
            return panel;
        }

        private void LoadFonts()
        {
            foreach (var family in FontFamily.Families)
            {
                using (family)
                {
                    if (family.IsStyleAvailable(FontStyle.Regular))
                        _font.Items.Add(family.Name);
                }
            }
        }

        private void RefreshControls()
        {
            if (_resourcesDisposed || _applyingSettings)
                return;

            bool busy = _cancellation != null;
            var format = (PictureStudioFormat)_format.SelectedIndex;
            bool webpUnavailable = format == PictureStudioFormat.Webp && !PictureStudioProcessor.CanEncodeWebp;
            bool hasWatermark = !String.IsNullOrWhiteSpace(_watermark.Text);
            _webpHint.Visible = webpUnavailable;
            _quality.Enabled = format != PictureStudioFormat.Png;
            _font.Enabled = _fontSize.Enabled = _position.Enabled = _opacity.Enabled = hasWatermark;
            _remove.Enabled = _sources.SelectedItems.Count > 0;
            _insert.Enabled = !busy && !webpUnavailable && _sources.Items.Count > 0 && !String.IsNullOrWhiteSpace(_naming.Text);
            _body.Enabled = !busy;
            _cancel.DialogResult = busy ? DialogResult.None : DialogResult.Cancel;
            _cancel.Text = busy ? L("Stop", "停止") : L("Cancel", "取消");
            _progress.Visible = busy;
            SchedulePreview();
        }

        private void SchedulePreview()
        {
            if (_resourcesDisposed || _applyingSettings)
                return;
            _previewTimer.Stop();
            if (_cancellation == null)
                _previewTimer.Start();
        }

        private void RenderPreview()
        {
            _previewTimer.Stop();
            ClearPreview();
            string path = _sources.SelectedItem as string;
            if (path == null)
            {
                _previewMessage.Text = L("Select an image to preview.", "選取圖片以預覽。");
                return;
            }
            if (_preview.ClientSize.Width < 1 || _preview.ClientSize.Height < 1)
                return;

            try
            {
                var bounds = new Size(Math.Min(720, _preview.ClientSize.Width), Math.Min(540, _preview.ClientSize.Height));
                _preview.Image = PictureStudioProcessor.Render(path, ReadSettings(), bounds);
                string name = Path.GetFileName(path);
                _previewMessage.Text = _sources.SelectedItems.Count > 1
                    ? String.Format(L("{0} ({1} selected)", "{0}（已選取 {1} 張）"), name, _sources.SelectedItems.Count)
                    : name;
            }
            catch (Exception error) when (PictureStudioProcessor.IsImageError(error))
            {
                Trace.WriteLine(error);
                _previewMessage.Text = L("This image could not be opened.", "無法開啟這張圖片。");
            }
        }

        private void ClearPreview()
        {
            Image previous = _preview.Image;
            _preview.Image = null;
            previous?.Dispose();
        }

        private void Browse()
        {
            using (var dialog = new OpenFileDialog
            {
                Title = L("Add images", "加入圖片"),
                Filter = L("Images (PNG, JPEG, BMP, GIF)", "圖片（PNG、JPEG、BMP、GIF）") + "|" + ImageExtensions,
                Multiselect = true,
                CheckFileExists = true,
                RestoreDirectory = true
            })
            {
                if (dialog.ShowDialog(this) == DialogResult.OK)
                    AddFiles(dialog.FileNames);
            }
        }

        private void Paste()
        {
            if (_sources.Items.Count >= MaximumSources)
            {
                ReportSourceLimit();
                return;
            }
            try
            {
                if (Clipboard.ContainsFileDropList())
                {
                    AddFiles(Clipboard.GetFileDropList().Cast<string>());
                    return;
                }
                using (var image = Clipboard.GetImage())
                {
                    if (image == null)
                    {
                        _status.Text = L("The clipboard contains no image.", "剪貼簿沒有圖片。");
                        return;
                    }
                    AddFiles(new[] { _batch.AddClipboardImage(image) });
                }
            }
            catch (Exception error) when (PictureStudioProcessor.IsImageError(error))
            {
                Trace.WriteLine(error);
                _status.Text = L("Could not paste the image. The limit is 20 megapixels.", "無法貼上圖片。上限為 2,000 萬像素。");
            }
        }

        private void AddFiles(IEnumerable<string> paths)
        {
            var known = new HashSet<string>(_sources.Items.Cast<string>(), StringComparer.OrdinalIgnoreCase);
            int firstAdded = _sources.Items.Count;
            bool full = false;
            var rejected = new List<string>();
            _sources.BeginUpdate();
            try
            {
                foreach (string path in paths)
                {
                    if (!known.Add(path))
                        continue;
                    if (_sources.Items.Count >= MaximumSources)
                    {
                        full = true;
                        break;
                    }

                    try
                    {
                        using (PictureStudioImageSource.OpenChecked(path))
                            _sources.Items.Add(path);
                    }
                    catch (Exception error) when (PictureStudioProcessor.IsImageError(error))
                    {
                        Trace.WriteLine(error);
                        rejected.Add(Path.GetFileName(path));
                    }
                }
                if (_sources.Items.Count > firstAdded)
                {
                    _sources.ClearSelected();
                    _sources.SelectedIndex = firstAdded;
                }
            }
            finally
            {
                _sources.EndUpdate();
            }

            _status.Text = String.Format(L("{0} image(s)", "{0} 張圖片"), _sources.Items.Count);
            if (full)
                ReportSourceLimit();
            if (rejected.Count > 0)
            {
                string explanation = String.Format(
                    L("Could not add {0} image(s). Use PNG, JPEG, BMP, or GIF up to 96 MB, 20 megapixels and 16,384 px per side.",
                        "無法加入 {0} 張圖片。請使用 PNG、JPEG、BMP 或 GIF，且須在 96 MB、2,000 萬像素及單邊 16,384 像素以內。"),
                    rejected.Count);
                MessageBox.Show(this, explanation + Environment.NewLine + String.Join(", ", rejected.Take(4)), Text,
                    MessageBoxButtons.OK, MessageBoxIcon.Warning);
            }
            RefreshControls();
        }

        private void ReportSourceLimit()
        {
            _status.Text = String.Format(L("Up to {0} images per batch.", "每批最多 {0} 張圖片。"), MaximumSources);
        }

        private void RemoveSelected()
        {
            int first = _sources.SelectedIndex;
            foreach (int index in _sources.SelectedIndices.Cast<int>().Reverse().ToArray())
                _sources.Items.RemoveAt(index);
            if (_sources.Items.Count > 0)
                _sources.SelectedIndex = Math.Min(first, _sources.Items.Count - 1);
            _status.Text = String.Format(L("{0} image(s)", "{0} 張圖片"), _sources.Items.Count);
            RefreshControls();
        }

        private PictureStudioSettings ReadSettings()
        {
            return new PictureStudioSettings
            {
                MaxWidth = (int)_width.Value,
                MaxHeight = (int)_height.Value,
                Quality = (int)_quality.Value,
                Format = (PictureStudioFormat)_format.SelectedIndex,
                NamePattern = _naming.Text.Trim(),
                Watermark = _watermark.Text,
                FontName = _font.SelectedIndex > 0 ? (string)_font.SelectedItem : String.Empty,
                FontSize = (int)_fontSize.Value,
                Position = (PictureStudioPosition)_position.SelectedIndex,
                Opacity = (int)_opacity.Value
            };
        }

        private void ApplySettings(PictureStudioSettings settings)
        {
            _applyingSettings = true;
            try
            {
                _width.Value = settings.MaxWidth;
                _height.Value = settings.MaxHeight;
                _quality.Value = settings.Quality;
                _format.SelectedIndex = (int)settings.Format;
                _naming.Text = settings.NamePattern;
                _watermark.Text = settings.Watermark;
                _font.SelectedIndex = Math.Max(0, _font.Items.IndexOf(settings.FontName));
                _fontSize.Value = settings.FontSize;
                _position.SelectedIndex = (int)settings.Position;
                _opacity.Value = settings.Opacity;
            }
            finally
            {
                _applyingSettings = false;
            }
            RefreshControls();
        }

        private void BindPresets(PictureStudioPreset selected = null)
        {
            _preset.Items.Clear();
            _preset.Items.AddRange(_presets.ToArray());
            _preset.SelectedItem = selected;
            if (selected == null)
                _preset.Text = String.Empty;
        }

        private PictureStudioPreset FindPreset(string name)
        {
            return _presets.Find(preset => String.Equals(preset.Name, name, StringComparison.CurrentCultureIgnoreCase));
        }

        private void SavePreset()
        {
            string name = _preset.Text.Trim();
            PictureStudioSettings settings = ReadSettings();
            if (name.Length == 0 || !settings.IsValid())
            {
                _status.Text = L("Enter a preset name and a file name pattern.", "請輸入範本名稱與檔名格式。");
                return;
            }
            var current = FindPreset(name);
            if (current == null && _presets.Count >= PictureStudioPresets.MaximumCount)
            {
                _status.Text = String.Format(L("Up to {0} presets can be saved.", "最多可儲存 {0} 組範本。"),
                    PictureStudioPresets.MaximumCount);
                return;
            }

            var saved = new PictureStudioPreset { Name = name, Settings = settings };
            var updated = new List<PictureStudioPreset>(_presets);
            if (current == null)
                updated.Add(saved);
            else
                updated[updated.IndexOf(current)] = saved;
            if (PersistPresets(updated, saved))
                _status.Text = L("Preset saved.", "已儲存範本。");
        }

        private void DeletePreset()
        {
            var preset = FindPreset(_preset.Text.Trim());
            if (preset == null)
                return;

            var updated = _presets.Where(item => item != preset).ToList();
            if (PersistPresets(updated, null))
                _status.Text = L("Preset deleted.", "已刪除範本。");
        }

        private bool PersistPresets(List<PictureStudioPreset> updated, PictureStudioPreset selected)
        {
            try
            {
                PictureStudioPresets.Save(updated);
                _presets = updated;
                BindPresets(selected);
                return true;
            }
            catch (Exception error) when (IsSettingsError(error))
            {
                ReportSettingsError(error);
                return false;
            }
        }

        private static bool IsSettingsError(Exception error)
        {
            return error is InvalidOperationException || error is UnauthorizedAccessException ||
                error is IOException || error is System.Security.SecurityException || error is Newtonsoft.Json.JsonException;
        }

        private void ReportSettingsError(Exception error)
        {
            Trace.WriteLine(error);
            _status.Text = L("Picture Studio presets are unavailable.", "目前無法存取圖片處理範本。");
        }

        private async void ProcessAndInsert(object sender, EventArgs args)
        {
            var settings = ReadSettings();
            if (_cancellation != null || !_insert.Enabled || !settings.IsValid())
                return;

            string[] sources = _sources.Items.Cast<string>().ToArray();
            var cancellation = new CancellationTokenSource();
            _cancellation = cancellation;
            ProcessedPaths = Array.Empty<string>();
            _progress.Maximum = sources.Length;
            _progress.Value = 0;
            _status.Text = L("Processing images…", "正在處理圖片…");
            RefreshControls();
            IProgress<int> progress = new Progress<int>(count =>
            {
                if (_cancellation == cancellation && !_resourcesDisposed)
                    _progress.Value = count;
            });

            try
            {
                ProcessedPaths = await Task.Run(() => _batch.Process(sources, settings, cancellation.Token, progress.Report));
            }
            catch (OperationCanceledException)
            {
                _status.Text = L("Processing stopped.", "已停止處理。");
            }
            catch (PictureStudioImageException error)
            {
                Trace.WriteLine(error);
                _status.Text = String.Format(L("Could not process {0}. Check the image or remove it and retry.",
                    "無法處理 {0}。請檢查圖片，或將它移除後再試一次。"), error.FileName);
            }
            catch (Exception error) when (PictureStudioProcessor.IsImageError(error) ||
                error is InvalidOperationException || error is DllNotFoundException || error is EntryPointNotFoundException)
            {
                Trace.WriteLine(error);
                _status.Text = L("Could not complete the batch. Check the output format and available disk space.",
                    "無法完成批次處理。請檢查輸出格式與可用磁碟空間。");
            }
            finally
            {
                _cancellation = null;
                cancellation.Dispose();
                RefreshControls();
            }
            if (!_resourcesDisposed && ProcessedPaths.Length > 0)
                DialogResult = DialogResult.OK;
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (_cancellation != null && e.CloseReason == CloseReason.UserClosing)
            {
                _cancellation.Cancel();
                e.Cancel = true;
            }
            base.OnFormClosing(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && !_resourcesDisposed)
            {
                _resourcesDisposed = true;
                _cancellation?.Cancel();
                _previewTimer.Dispose();
                ClearPreview();
                _batch.Dispose();
            }
            base.Dispose(disposing);
        }

        private static void AddField(TableLayoutPanel grid, string text, Control field)
        {
            int row = grid.RowCount++;
            grid.Controls.Add(new Label { Text = text, AutoSize = true, Anchor = AnchorStyles.Left }, 0, row);
            grid.Controls.Add(field, 1, row);
        }

        private static void AddFullRow(TableLayoutPanel grid, Control control)
        {
            grid.Controls.Add(control, 0, grid.RowCount++);
            grid.SetColumnSpan(control, 2);
        }

        private static ComboBox Choice(params string[] values)
        {
            var combo = new ComboBox { Dock = DockStyle.Fill, DropDownStyle = ComboBoxStyle.DropDownList };
            combo.Items.AddRange(values);
            return combo;
        }

        private static NumericUpDown Number(int min, int max)
        {
            return new NumericUpDown { Dock = DockStyle.Fill, Minimum = min, Maximum = max };
        }

        private static Button CreateButton(string text)
        {
            return new Button { Text = text, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink };
        }

        private static FlowLayoutPanel ButtonRow()
        {
            return new FlowLayoutPanel { Dock = DockStyle.Top, AutoSize = true, WrapContents = false };
        }

        private static string L(string english, string chinese)
        {
            return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh" ? chinese : english;
        }
    }
}
