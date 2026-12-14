// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Net;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using OpenLiveWriter.BlogClient.Clients;

namespace OpenLiveWriter.PostEditor
{
    public sealed class WordPressMediaDialog : Form
    {
        private const int PageSize = 24;
        private const int MaxPreviewBytes = 8 * 1024 * 1024;
        private const int MaxPreviewPixels = 16 * 1024 * 1024;

        private readonly WordPressRestClient _client;
        private readonly bool _chinese = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";
        private readonly TextBox _search = new TextBox { Width = 240 };
        private readonly ListBox _images = new ListBox { Dock = DockStyle.Fill, IntegralHeight = false };
        private readonly PictureBox _preview = new PictureBox { Dock = DockStyle.Fill, SizeMode = PictureBoxSizeMode.Zoom };
        private readonly Label _previewStatus = new Label { Dock = DockStyle.Bottom, AutoSize = true };
        private readonly Label _pageStatus = new Label { Dock = DockStyle.Fill, AutoSize = true, Margin = new Padding(3, 5, 3, 5) };
        private readonly Button _searchButton;
        private readonly Button _uploadButton;
        private readonly Button _previousButton;
        private readonly Button _nextButton;
        private readonly Button _insertButton;
        private readonly Button _featuredButton;
        private readonly Button _removeFeaturedButton;
        private readonly Button _cancelButton;
        private CancellationTokenSource _previewCancellation;
        private bool _busy;
        private bool _uploading;
        private bool _hasNextPage;
        private int _page = 1;
        private string _query = string.Empty;

        public WordPressMediaDialog(WordPressRestClient client)
        {
            _client = client ?? throw new ArgumentNullException(nameof(client));

            Text = Localize("WordPress Media Library", "WordPress 媒體庫");
            StartPosition = FormStartPosition.CenterParent;
            AutoScaleMode = AutoScaleMode.Font;
            ClientSize = new Size(820, 520);
            MinimumSize = new Size(705, 400);
            ShowInTaskbar = false;
            MinimizeBox = false;

            _searchButton = CreateButton(Localize("&Search", "搜尋(&S)"));
            _uploadButton = CreateButton(Localize("&Upload image…", "上傳圖片(&U)…"));
            _previousButton = CreateButton(Localize("&Previous", "上一頁(&P)"));
            _nextButton = CreateButton(Localize("&Next", "下一頁(&N)"));
            _insertButton = CreateButton(Localize("&Insert image", "插入圖片(&I)"));
            _featuredButton = CreateButton(Localize("Set &featured image", "設為精選圖片(&F)"));
            _removeFeaturedButton = CreateButton(Localize("&Remove featured image", "移除精選圖片(&R)"));
            _cancelButton = CreateButton(Localize("Cancel", "取消"));
            _cancelButton.DialogResult = DialogResult.Cancel;

            _search.AccessibleName = Localize("Search images", "搜尋圖片");
            _images.AccessibleName = Localize("Images", "圖片清單");
            _preview.AccessibleName = Localize("Image preview", "圖片預覽");
            _searchButton.Click += async (sender, args) => await LoadPageAsync(_search.Text.Trim(), 1);
            _search.KeyDown += (sender, args) =>
            {
                if (args.KeyCode == Keys.Enter)
                {
                    args.SuppressKeyPress = true;
                    _searchButton.PerformClick();
                }
            };
            _uploadButton.Click += async (sender, args) => await UploadAsync();
            _previousButton.Click += async (sender, args) => await LoadPageAsync(_query, _page - 1);
            _nextButton.Click += async (sender, args) => await LoadPageAsync(_query, _page + 1);
            _images.SelectedIndexChanged += async (sender, args) => await PreviewAsync();
            _images.DoubleClick += (sender, args) => _insertButton.PerformClick();
            _insertButton.Click += (sender, args) => CompleteSelection(false);
            _featuredButton.Click += (sender, args) => CompleteSelection(true);
            _removeFeaturedButton.Click += (sender, args) =>
            {
                SelectedHtml = null;
                FeaturedMediaId = 0;
                DialogResult = DialogResult.OK;
            };

            var previewPanel = new Panel { Dock = DockStyle.Fill, Padding = new Padding(6) };
            previewPanel.Controls.Add(_preview);
            previewPanel.Controls.Add(_previewStatus);
            var content = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 2, RowCount = 1, Margin = Padding.Empty };
            content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 40));
            content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 60));
            content.Controls.Add(_images, 0, 0);
            content.Controls.Add(previewPanel, 1, 0);

            var layout = new TableLayoutPanel
            {
                Dock = DockStyle.Fill,
                ColumnCount = 1,
                RowCount = 5,
                Padding = new Padding(10)
            };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.Controls.Add(CreateButtonRow(_search, _searchButton, _uploadButton), 0, 0);
            layout.Controls.Add(content, 0, 1);
            layout.Controls.Add(CreateButtonRow(_previousButton, _nextButton), 0, 2);
            layout.Controls.Add(_pageStatus, 0, 3);
            layout.Controls.Add(CreateButtonRow(_insertButton, _featuredButton, _removeFeaturedButton, _cancelButton), 0, 4);
            Controls.Add(layout);

            AcceptButton = _insertButton;
            CancelButton = _cancelButton;
            Shown += async (sender, args) => await LoadPageAsync(string.Empty, 1);
            UpdateButtons();
        }

        public string SelectedHtml { get; private set; }
        public int? FeaturedMediaId { get; private set; }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            base.OnFormClosing(e);
            if (_uploading && e.CloseReason == CloseReason.UserClosing)
                e.Cancel = true;
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                CancelPreview();
                SetPreview(null);
            }
            base.Dispose(disposing);
        }

        private async Task LoadPageAsync(string query, int page)
        {
            _busy = true;
            UpdateButtons();
            _pageStatus.Text = Localize("Loading images…", "正在載入圖片…");
            try
            {
                WordPressMediaPage result = await Task.Run(() => _client.GetMediaPage(query, page, PageSize));
                if (IsDisposed || Disposing)
                    return;

                _query = query;
                _page = page;
                _hasNextPage = result.HasNextPage;
                _images.Items.Clear();
                foreach (WordPressMediaItem item in result.Items)
                    _images.Items.Add(new MediaListItem(item));
                _pageStatus.Text = result.Items.Count == 0 ? Localize("No images found.", "找不到圖片。") : PageText();
            }
            catch (Exception ex)
            {
                if (!IsDisposed && !Disposing)
                    ShowError(Localize("Couldn't load the media library.", "無法載入媒體庫。"), ex);
            }
            finally
            {
                _busy = false;
                if (!IsDisposed && !Disposing)
                    UpdateButtons();
            }
        }

        private async Task UploadAsync()
        {
            string path;
            using (var picker = new OpenFileDialog())
            {
                picker.Title = Localize("Select an image to upload", "選擇要上傳的圖片");
                picker.Filter = Localize("Image files", "圖片檔案") + "|*.jpg;*.jpeg;*.jpe;*.png;*.gif;*.webp;*.avif;*.bmp;*.tif;*.tiff;*.ico;*.heic;*.heif";
                if (picker.ShowDialog(this) != DialogResult.OK)
                    return;
                path = picker.FileName;
            }

            _busy = _uploading = true;
            UpdateButtons();
            _pageStatus.Text = Localize("Uploading image…", "正在上傳圖片…");
            try
            {
                WordPressMediaItem uploaded = await Task.Run(() => _client.UploadMedia(path));
                if (IsDisposed || Disposing)
                    return;

                for (int i = 0; i < _images.Items.Count; i++)
                {
                    if (((MediaListItem)_images.Items[i]).Item.Id == uploaded.Id)
                    {
                        _images.Items.RemoveAt(i);
                        break;
                    }
                }
                _images.Items.Insert(0, new MediaListItem(uploaded));
                _images.SelectedIndex = 0;
                _pageStatus.Text = Localize("Upload complete. Select how to use the image.", "上傳完成。請選擇圖片的用途。");
            }
            catch (Exception ex)
            {
                if (!IsDisposed && !Disposing)
                    ShowError(Localize("Couldn't upload the image.", "無法上傳圖片。"), ex);
            }
            finally
            {
                _busy = _uploading = false;
                if (!IsDisposed && !Disposing)
                    UpdateButtons();
            }
        }

        private async Task PreviewAsync()
        {
            CancelPreview();
            SetPreview(null);
            UpdateButtons();
            WordPressMediaItem selected = SelectedImage;
            _previewStatus.Text = selected == null ? string.Empty : Localize("Loading preview…", "正在載入預覽…");
            if (selected == null)
                return;

            var cancellation = new CancellationTokenSource();
            _previewCancellation = cancellation;
            Image image = null;
            try
            {
                await Task.Delay(150, cancellation.Token);
                image = await Task.Run(() => DownloadPreview(selected.PreviewUrl, cancellation.Token));
                if (!cancellation.IsCancellationRequested && !IsDisposed && !Disposing)
                {
                    SetPreview(image);
                    image = null;
                    _previewStatus.Text = selected.AltText;
                }
            }
            catch (Exception)
            {
                if (!cancellation.IsCancellationRequested && !IsDisposed && !Disposing)
                    _previewStatus.Text = Localize("Preview unavailable", "無法顯示預覽");
            }
            finally
            {
                image?.Dispose();
                if (_previewCancellation == cancellation)
                    _previewCancellation = null;
                cancellation.Dispose();
            }
        }

        private static Image DownloadPreview(Uri url, CancellationToken cancellation)
        {
            HttpWebRequest request = WebRequest.CreateHttp(url);
            request.MaximumAutomaticRedirections = 3;
            request.Timeout = 8000;
            request.ReadWriteTimeout = 4000;
            using (cancellation.Register(request.Abort))
            using (var response = (HttpWebResponse)request.GetResponse())
            using (Stream stream = response.GetResponseStream())
            using (var data = new MemoryStream())
            {
                byte[] buffer = new byte[8192];
                int read;
                while ((read = stream.Read(buffer, 0, buffer.Length)) > 0)
                {
                    cancellation.ThrowIfCancellationRequested();
                    if (data.Length + read > MaxPreviewBytes)
                        throw new InvalidDataException();
                    data.Write(buffer, 0, read);
                }
                data.Position = 0;
                using (Image image = Image.FromStream(data))
                {
                    if ((long)image.Width * image.Height > MaxPreviewPixels)
                        throw new InvalidDataException();
                    return new Bitmap(image);
                }
            }
        }

        private void CancelPreview()
        {
            _previewCancellation?.Cancel();
            _previewCancellation = null;
        }

        private void SetPreview(Image image)
        {
            Image previous = _preview.Image;
            _preview.Image = image;
            previous?.Dispose();
        }

        private WordPressMediaItem SelectedImage
        {
            get
            {
                var selection = _images.SelectedItem as MediaListItem;
                return selection?.Item.IsImage == true ? selection.Item : null;
            }
        }

        private void CompleteSelection(bool featured)
        {
            WordPressMediaItem selected = SelectedImage;
            if (selected == null || _busy)
                return;

            SelectedHtml = featured ? null : selected.ToImageHtml();
            FeaturedMediaId = featured ? (int?)selected.Id : null;
            DialogResult = DialogResult.OK;
        }

        private void UpdateButtons()
        {
            _searchButton.Enabled = _uploadButton.Enabled = _search.Enabled = _images.Enabled = !_busy;
            _cancelButton.Enabled = !_uploading;
            _previousButton.Enabled = !_busy && _page > 1;
            _nextButton.Enabled = !_busy && _hasNextPage;
            _insertButton.Enabled = _featuredButton.Enabled = !_busy && SelectedImage != null;
            _removeFeaturedButton.Enabled = !_busy;
        }

        private void ShowError(string message, Exception exception)
        {
            _pageStatus.Text = message;
            MessageBox.Show(this, message + Environment.NewLine + exception.Message, Text, MessageBoxButtons.OK, MessageBoxIcon.Error);
        }

        private string PageText()
        {
            return string.Format(CultureInfo.CurrentUICulture, Localize("Page {0}", "第 {0} 頁"), _page);
        }

        private string Localize(string english, string chinese)
        {
            return _chinese ? chinese : english;
        }

        private static Button CreateButton(string label)
        {
            return new Button { Text = label, AutoSize = true, MinimumSize = new Size(75, 25) };
        }

        private static FlowLayoutPanel CreateButtonRow(params Control[] controls)
        {
            var row = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, WrapContents = false };
            row.Controls.AddRange(controls);
            return row;
        }

        private sealed class MediaListItem
        {
            public MediaListItem(WordPressMediaItem item)
            {
                Item = item;
            }

            public WordPressMediaItem Item { get; }

            public override string ToString()
            {
                return string.IsNullOrWhiteSpace(Item.Title) ? Uri.UnescapeDataString(Item.SourceUrl.Segments[Item.SourceUrl.Segments.Length - 1]) : Item.Title;
            }
        }
    }
}
