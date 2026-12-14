// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class OfflineLibraryDialog : Form
    {
        private const int PageSize = 50;
        private const int PreviewLength = 16000;
        private readonly bool _zh = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";
        private readonly string _siteId;
        private readonly Func<int, System.Threading.CancellationToken, WordPressSyncPage> _fetchPage;
        private readonly TextBox _search = new TextBox();
        private readonly ComboBox _sites = new ComboBox();
        private readonly ListBox _sources = new ListBox();
        private readonly ComboBox _categories = new ComboBox();
        private readonly ListView _entries = new ListView();
        private readonly RichTextBox _preview = new RichTextBox();
        private readonly Label _status = new Label();
        private readonly Button _open = new Button();
        private readonly Button _duplicate = new Button();
        private readonly Button _rescan = new Button();
        private readonly Button _fetch = new Button();
        private readonly Button _next = new Button();
        private readonly Button _compare = new Button();
        private readonly Button _clear = new Button();
        private readonly ToolTip _tips = new ToolTip();
        private readonly Timer _searchTimer = new Timer { Interval = 250 };
        private OfflineLibraryStore _store;
        private string _categoriesSiteId;
        private string _resultSiteId;
        private string _resultQuery;
        private List<OfflineLibraryEntry> _results = new List<OfflineLibraryEntry>();
        private int _nextPage;
        private int _previewVersion;
        private bool _showingRemote;
        private string _operationStatus;
        private bool _busy;
        private bool _closed;
        private bool _updatingResults;
        // Set while a background WordPress sync runs; the dialog stays usable and closing it cancels the sync.
        private System.Threading.CancellationTokenSource _sync;

        public OfflineLibraryDialog(string siteId, Func<int, BlogPost[]> fetchPage)
            : this(siteId, fetchPage == null ? null : new Func<int, System.Threading.CancellationToken, WordPressSyncPage>((page, cancel) => new WordPressSyncPage(fetchPage(page))))
        {
        }

        /// <summary>
        /// The page reader is only called after the user selects a WordPress command; the library otherwise
        /// works entirely from the offline cache. 只有使用者按下 WordPress 指令才會呼叫讀取器。
        /// </summary>
        public OfflineLibraryDialog(string siteId, Func<int, System.Threading.CancellationToken, WordPressSyncPage> fetchPage)
        {
            _siteId = siteId ?? string.Empty;
            _fetchPage = _siteId.Length == 0 ? null : fetchPage;
            BuildControls();
        }

        public string SelectedPath { get; private set; }

        public BlogPost SelectedPost { get; private set; }

        internal bool DuplicateRequested { get; private set; }

        internal string SelectedSiteId { get; private set; }

        protected override async void OnShown(EventArgs e)
        {
            base.OnShown(e);
            await ReloadAsync(ScanLocalAsync, TextFor("無法更新本機文章索引。", "Could not update the local post index."));
        }

        protected override void OnFormClosed(FormClosedEventArgs e)
        {
            _closed = true;
            _searchTimer.Stop();
            _sync?.Cancel();
            base.OnFormClosed(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
            {
                _closed = true;
                _searchTimer.Dispose();
                _tips.Dispose();
            }
            base.Dispose(disposing);
        }

        private void BuildControls()
        {
            Text = TextFor("離線文章庫", "Offline Post Library");
            StartPosition = FormStartPosition.CenterParent;
            ShowInTaskbar = false;
            MinimizeBox = false;
            AutoScaleMode = AutoScaleMode.Font;
            ClientSize = new Size(1080, 635);
            MinimumSize = new Size(860, 490);

            var layout = new TableLayoutPanel { Dock = DockStyle.Fill, Padding = new Padding(12), ColumnCount = 1, RowCount = 4 };
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.Percent, 100));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            Controls.Add(layout);

            var searchBar = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 2 };
            searchBar.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            searchBar.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            var searchLabel = new Label { Text = TextFor("全文搜尋", "Full-text search"), AutoSize = true, Anchor = AnchorStyles.Left };
            _search.Dock = DockStyle.Fill;
            _search.AccessibleName = searchLabel.Text;
            _search.TextChanged += (sender, args) => ScheduleSearch();
            _tips.SetToolTip(_search, TextFor("搜尋標題及完整內文。以空白分隔多個關鍵字。",
                "Search titles and full post text. Separate keywords with spaces."));
            searchBar.Controls.Add(searchLabel, 0, 0);
            searchBar.Controls.Add(_search, 1, 0);
            layout.Controls.Add(searchBar, 0, 0);

            var content = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 3, RowCount = 1, Margin = new Padding(0, 6, 0, 0) };
            content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 20));
            content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 48));
            content.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 32));
            content.Controls.Add(BuildFilters(), 0, 0);

            _entries.Dock = DockStyle.Fill;
            _entries.View = View.Details;
            _entries.FullRowSelect = true;
            _entries.MultiSelect = false;
            _entries.HideSelection = false;
            _entries.AccessibleName = TextFor("文章清單", "Post list");
            _entries.ShowItemToolTips = true;
            _entries.Columns.Add(TextFor("標題", "Title"));
            _entries.Columns.Add(TextFor("狀態", "Status"));
            _entries.Columns.Add(TextFor("日期", "Date"));
            _entries.SizeChanged += (sender, args) => ResizeResultColumns();
            _entries.SelectedIndexChanged += async (sender, args) =>
            {
                if (_updatingResults)
                    return;
                _showingRemote = false;
                await ShowPreviewAsync();
            };
            _entries.ItemActivate += async (sender, args) => await AcceptSelectionAsync(false);
            content.Controls.Add(_entries, 1, 0);

            var previewBox = new GroupBox { Dock = DockStyle.Fill, Text = TextFor("純文字預覽", "Text preview"), Padding = new Padding(8) };
            _preview.Dock = DockStyle.Fill;
            _preview.ReadOnly = true;
            _preview.DetectUrls = false;
            _preview.BackColor = SystemColors.Window;
            _preview.AccessibleName = previewBox.Text;
            previewBox.Controls.Add(_preview);
            content.Controls.Add(previewBox, 2, 0);
            layout.Controls.Add(content, 0, 1);

            _status.Dock = DockStyle.Fill;
            _status.AutoSize = true;
            _status.Padding = new Padding(3, 5, 3, 5);
            layout.Controls.Add(_status, 0, 2);

            var footer = new TableLayoutPanel { Dock = DockStyle.Fill, AutoSize = true, ColumnCount = 1, RowCount = 2 };
            var maintenance = new FlowLayoutPanel { Dock = DockStyle.Fill, AutoSize = true };
            var actions = new FlowLayoutPanel
            {
                Dock = DockStyle.Fill, AutoSize = true, FlowDirection = FlowDirection.RightToLeft, WrapContents = false
            };
            var close = new Button { Text = TextFor("關閉", "Close"), AutoSize = true, DialogResult = DialogResult.Cancel };
            _open.Text = TextFor("開啟", "Open");
            _duplicate.Text = TextFor("複製文章", "Duplicate post");
            _rescan.Text = TextFor("更新本機索引", "Refresh local index");
            _fetch.Text = FetchText;
            _next.Text = TextFor("讀取下一頁", "Read next page");
            _compare.Text = TextFor("檢視遠端版本", "View remote version");
            _clear.Text = TextFor("清除快取", "Clear cache");
            foreach (Button button in new[] { _open, _duplicate, _rescan, _fetch, _next, _compare, _clear })
                button.AutoSize = true;
            _fetch.Visible = _next.Visible = _fetchPage != null;
            // The library works offline; only these two buttons connect to the site, and only when clicked.
            _tips.SetToolTip(_fetch, Format("在背景連線到 WordPress，逐頁更新快取（最多 {0} 頁）；同步時可再按一次取消。",
                "Connects to WordPress in the background and updates the cache page by page (up to {0} pages). Select again to cancel.",
                RustWordPressSync.DefaultMaxPages));
            _tips.SetToolTip(_next, TextFor("連線到 WordPress 網站並讀取下一頁。", "Connects to the WordPress site and reads the next page."));
            _tips.SetToolTip(_compare, TextFor("唯讀檢視此草稿在 WordPress 快取中的版本。",
                "Shows the cached WordPress version of this draft (read-only)."));
            _tips.SetToolTip(_clear, TextFor("刪除此電腦上所有離線文章快取；不會刪除本機草稿檔案。",
                "Deletes all cached offline post text on this computer. Local draft files are kept."));
            _open.Click += async (sender, args) => await AcceptSelectionAsync(false);
            _duplicate.Click += async (sender, args) => await AcceptSelectionAsync(true);
            _rescan.Click += async (sender, args) =>
                await ReloadAsync(ScanLocalAsync, TextFor("無法更新本機文章索引。", "Could not update the local post index."));
            _fetch.Click += async (sender, args) => await SyncAsync(1, RustWordPressSync.DefaultMaxPages);
            _next.Click += async (sender, args) => await SyncAsync(_nextPage, 1);
            _compare.Click += async (sender, args) =>
            {
                _showingRemote = !_showingRemote;
                await ShowPreviewAsync();
            };
            _clear.Click += async (sender, args) => await ClearCacheAsync();
            maintenance.Controls.AddRange(new Control[] { _rescan, _fetch, _next, _compare, _clear });
            actions.Controls.AddRange(new Control[] { close, _open, _duplicate });
            footer.Controls.Add(maintenance, 0, 0);
            footer.Controls.Add(actions, 0, 1);
            layout.Controls.Add(footer, 0, 3);
            AcceptButton = _open;
            CancelButton = close;
            _searchTimer.Tick += async (sender, args) =>
            {
                _searchTimer.Stop();
                await ReloadAsync();
            };
            UpdateButtons();
        }

        private Control BuildFilters()
        {
            var filters = new TableLayoutPanel { Dock = DockStyle.Fill, ColumnCount = 1, Padding = new Padding(0, 0, 8, 0) };
            _sites.DropDownStyle = ComboBoxStyle.DropDownList;
            _categories.DropDownStyle = ComboBoxStyle.DropDownList;
            _sources.IntegralHeight = false;
            _sources.Height = _sources.ItemHeight * 4 + SystemInformation.BorderSize.Height * 4;
            foreach (BlogDescriptor site in BlogSettings.GetBlogs(true))
            {
                int index = _sites.Items.Add(site);
                if (site.Id == _siteId)
                    _sites.SelectedIndex = index;
            }
            if (_sites.SelectedIndex < 0)
            {
                _sites.Items.Insert(0, new BlogDescriptor(_siteId,
                    _siteId.Length == 0 ? TextFor("無站台", "No site") : TextFor("目前站台", "Current site"), string.Empty));
                _sites.SelectedIndex = 0;
            }
            _sources.Items.AddRange(new object[] { TextFor("全部文章", "All posts"), TextFor("草稿・待同步", "Drafts · Pending sync"),
                TextFor("本機發佈紀錄", "Published (local)"), TextFor("WordPress 快取", "WordPress cache") });
            _sources.SelectedIndex = 0;
            _categories.Items.Add(TextFor("所有分類", "All categories"));
            _categories.SelectedIndex = 0;

            AddFilter(filters, TextFor("站台", "Site"), _sites);
            AddFilter(filters, TextFor("來源", "Source"), _sources);
            AddFilter(filters, TextFor("分類", "Category"), _categories);
            _sites.SelectedIndexChanged += (sender, args) =>
            {
                _operationStatus = null;
                ScheduleSearch();
                ShowFilteredResults();
            };
            _sources.SelectedIndexChanged += (sender, args) => ShowFilteredResults();
            _categories.SelectedIndexChanged += (sender, args) =>
            {
                if (!_updatingResults)
                    ShowFilteredResults();
            };
            return filters;
        }

        private static void AddFilter(TableLayoutPanel layout, string label, Control field)
        {
            int row = layout.RowCount;
            layout.RowCount += 2;
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.RowStyles.Add(new RowStyle(SizeType.AutoSize));
            layout.Controls.Add(new Label { Text = label, AutoSize = true, Margin = new Padding(3, 8, 3, 1) }, 0, row);
            field.AccessibleName = label;
            field.Dock = DockStyle.Top;
            layout.Controls.Add(field, 0, row + 1);
        }

        private void ResizeResultColumns()
        {
            int width = Math.Max(0, _entries.ClientSize.Width - SystemInformation.VerticalScrollBarWidth);
            _entries.Columns[0].Width = width * 45 / 100;
            _entries.Columns[1].Width = width * 35 / 100;
            _entries.Columns[2].Width = width - _entries.Columns[0].Width - _entries.Columns[1].Width;
        }

        private void ScheduleSearch()
        {
            UpdateButtons();
            _searchTimer.Stop();
            _searchTimer.Start();
        }

        private async Task ScanLocalAsync()
        {
            string path = Path.Combine(ApplicationEnvironment.LocalApplicationDataDirectory, "OfflineLibrary.sqlite3");
            OfflineLibraryStore store = _store ?? await Task.Run(() => new OfflineLibraryStore(path));
            _store = store;
            int skipped = await Task.Run(() => store.RefreshLocal(PostEditorFile.DraftsFolder, PostEditorFile.RecentPostsFolder));
            _operationStatus = skipped == 0 ? null : Format("有 {0} 個本機檔案暫時無法讀取。", "{0} local files could not be read.", skipped);
        }

        private string FetchText
        {
            get { return TextFor("重新整理 WordPress 快取", "Refresh WordPress cache"); }
        }

        /// <summary>
        /// Reads WordPress pages in the background and refreshes the list after each page. Selecting the button
        /// again, or closing the dialog, cancels. Errors stop the sync and are never retried automatically.
        /// </summary>
        private async Task SyncAsync(int firstPage, int maxPages)
        {
            if (_sync != null)
            {
                _sync.Cancel();
                _status.Text = TextFor("正在取消 WordPress 同步…", "Cancelling the WordPress sync…");
                return;
            }
            if (_busy || _closed || !IsEditingSite || _fetchPage == null || firstPage < 1 || _store == null)
                return;

            OfflineLibraryStore store = _store;
            string site = _siteId;
            var sync = new RustWordPressSync(_fetchPage, posts => store.CacheRemotePage(site, posts));
            using (var cancel = new System.Threading.CancellationTokenSource())
            {
                var progress = new Progress<RustWordPressSyncResult>(state =>
                {
                    if (_closed || _sync != cancel)
                        return;
                    _nextPage = state.NextPage;
                    _operationStatus = Format("正在背景同步 WordPress：已更新 {0} 頁、{1} 筆…",
                        "Syncing WordPress in the background: {0} pages, {1} items updated…", state.PagesRead, state.ItemsRead);
                    _status.Text = _operationStatus;
                    ScheduleSearch();
                });
                _sync = cancel;
                _operationStatus = TextFor("正在背景連線到 WordPress…", "Connecting to WordPress in the background…");
                _status.Text = _operationStatus;
                UpdateButtons();
                RustWordPressSyncResult result;
                try
                {
                    result = await sync.RunAsync(firstPage, maxPages, progress, cancel.Token);
                }
                finally
                {
                    _sync = null;
                }
                if (_closed)
                    return;
                if (result.PagesRead > 0)
                    _nextPage = result.NextPage;
                _operationStatus = DescribeSync(result);
                _status.Text = _operationStatus;
                UpdateButtons();
                ScheduleSearch();
            }
        }

        private string DescribeSync(RustWordPressSyncResult result)
        {
            string done = Format("已更新 {0} 頁、{1} 筆。", "{0} pages and {1} items were updated.", result.PagesRead, result.ItemsRead);
            if (result.Cancelled)
                return TextFor("已取消 WordPress 同步。", "The WordPress sync was cancelled.") + " " + done;
            if (result.Error != null)
                return SyncErrorText(result.Error) + (result.PagesRead > 0 ? " " + done : string.Empty);
            if (result.NextPage == 0)
                return Format("WordPress 快取已是最新：共讀取 {0} 頁、{1} 筆。", "The WordPress cache is up to date: {0} pages, {1} items read.",
                    result.PagesRead, result.ItemsRead);
            return done + " " + TextFor("按「讀取下一頁」繼續。", "Select Read next page to continue.");
        }

        private string SyncErrorText(Exception error)
        {
            if (error is DllNotFoundException || error is EntryPointNotFoundException || error is BadImageFormatException)
                return TextFor("離線文章庫需要 Windows 系統的 SQLite 元件。",
                    "The offline library requires the Windows system SQLite component.");
            if (error is BlogClientAuthenticationException)
                return TextFor("WordPress 拒絕了使用者名稱或應用程式密碼，已停止同步。",
                    "WordPress rejected the username or application password. The sync stopped.");
            if (error is BlogClientAccessDeniedException)
                return TextFor("此 WordPress 帳號沒有讀取文章的權限，已停止同步。",
                    "This WordPress account cannot read posts. The sync stopped.");
            string detail = error is BlogClientException ? " (" + error.Message + ")" : string.Empty;
            return TextFor("無法讀取 WordPress，已停止同步。請稍後再試。", "Could not read from WordPress. The sync stopped; try again later.") + detail;
        }

        private async Task ClearCacheAsync()
        {
            if (_busy || _sync != null || _store == null)
                return;
            DialogResult answer = MessageBox.Show(this,
                TextFor("要清除此電腦上所有離線文章快取嗎？\n本機草稿檔案與 WordPress 上的文章不會受影響。",
                    "Clear all cached offline post text on this computer?\nLocal draft files and posts on WordPress are not affected."),
                Text, MessageBoxButtons.YesNo, MessageBoxIcon.Question, MessageBoxDefaultButton.Button2);
            if (answer != DialogResult.Yes)
                return;
            await ReloadAsync(async () =>
            {
                OfflineLibraryStore store = _store;
                await Task.Run(() => store.ClearCache());
                _nextPage = 0;
                _showingRemote = false;
                _preview.Clear();
                _operationStatus = TextFor("已清除離線快取。按「更新本機索引」可重新建立本機索引。",
                    "The offline cache was cleared. Select Refresh local index to rebuild the local index.");
            }, TextFor("無法清除離線快取。", "Could not clear the offline cache."));
        }

        private async Task ReloadAsync(Func<Task> update = null, string updateError = null)
        {
            if (_busy || _closed)
                return;
            _busy = true;
            UpdateButtons();
            try
            {
                if (update != null)
                {
                    _status.Text = TextFor("正在更新文章庫…", "Updating the library…");
                    try
                    {
                        await update();
                    }
                    catch (Exception error) when (error is DllNotFoundException || error is EntryPointNotFoundException ||
                        error is BadImageFormatException)
                    {
                        _operationStatus = TextFor("離線文章庫需要 Windows 系統的 SQLite 元件。",
                            "The offline library requires the Windows system SQLite component.");
                    }
                    catch (Exception)
                    {
                        _operationStatus = updateError;
                    }
                }
                while (!_closed && _store != null)
                {
                    string site = BrowsingSiteId;
                    string query = _search.Text;
                    bool readCategories = update != null || _categoriesSiteId != site;
                    List<OfflineLibraryEntry> all = readCategories
                        ? await Task.Run(() => _store.Search(site, string.Empty, false)) : null;
                    if (_closed)
                        return;
                    List<OfflineLibraryEntry> results = all != null && string.IsNullOrWhiteSpace(query)
                        ? all : await Task.Run(() => _store.Search(site, query, false));
                    if (_closed)
                        return;
                    if (site == BrowsingSiteId && query == _search.Text)
                    {
                        _results = results;
                        _resultSiteId = site;
                        _resultQuery = query;
                        if (all != null)
                            SetCategories(site, all);
                        ShowFilteredResults();
                        return;
                    }
                }
                if (!_closed)
                    _status.Text = _operationStatus;
            }
            catch (Exception)
            {
                if (!_closed)
                {
                    _resultSiteId = null;
                    ShowFilteredResults();
                    _status.Text = TextFor("無法讀取離線文章索引。", "Could not read the offline post index.");
                }
            }
            finally
            {
                _busy = false;
                if (!_closed)
                    UpdateButtons();
            }
        }

        private void SetCategories(string site, List<OfflineLibraryEntry> entries)
        {
            BlogPostCategory selected = _categoriesSiteId == site ? _categories.SelectedItem as BlogPostCategory : null;
            var categories = new List<BlogPostCategory>();
            foreach (BlogPostCategory category in entries.SelectMany(entry => entry.Categories))
            {
                if (!categories.Any(existing => BlogPostCategory.Equals(existing, category, false)))
                    categories.Add(category);
            }
            _updatingResults = true;
            try
            {
                _categories.Items.Clear();
                _categories.Items.Add(TextFor("所有分類", "All categories"));
                _categories.SelectedIndex = 0;
                foreach (BlogPostCategory category in categories.OrderBy(category => category.Name, StringComparer.CurrentCulture))
                {
                    int index = _categories.Items.Add(category);
                    if (BlogPostCategory.Equals(category, selected, false))
                        _categories.SelectedIndex = index;
                }
                _categoriesSiteId = site;
            }
            finally
            {
                _updatingResults = false;
            }
        }

        private void ShowFilteredResults()
        {
            bool sameSite = _resultSiteId == BrowsingSiteId;
            OfflineLibraryEntry selected = Selection;
            OfflinePostSource? source = _sources.SelectedIndex > 0 ? (OfflinePostSource?)(_sources.SelectedIndex - 1) : null;
            var category = _categories.SelectedItem as BlogPostCategory;
            int count = 0;
            _updatingResults = true;
            _entries.BeginUpdate();
            try
            {
                _entries.Items.Clear();
                _categories.Enabled = _categoriesSiteId == BrowsingSiteId;
                foreach (OfflineLibraryEntry entry in sameSite ? _results : Enumerable.Empty<OfflineLibraryEntry>())
                {
                    if (!entry.MatchesFilters(source, category))
                        continue;
                    string title = DisplayTitle(entry);
                    string status = SourceLabel(entry.Source);
                    string type = entry.IsPage ? TextFor("頁面", "Page") : TextFor("文章", "Post");
                    string date = entry.DateUtc.Ticks == 0 ? string.Empty : entry.DateUtc.ToLocalTime().ToShortDateString();
                    string details = entry.HasRemoteCopy ? status + " · " + TextFor("有遠端快取", "Remote version cached") : status;
                    var item = new ListViewItem(title) { Tag = entry,
                        ToolTipText = string.Join(Environment.NewLine, title, type, details, date) };
                    item.SubItems.Add(status);
                    item.SubItems.Add(date);
                    _entries.Items.Add(item);
                    count++;
                    if (selected != null && entry.Source == selected.Source && entry.IsPage == selected.IsPage && entry.Key == selected.Key)
                        item.Selected = true;
                }
            }
            finally
            {
                _entries.EndUpdate();
                _updatingResults = false;
            }
            string resultStatus = !sameSite ? TextFor("正在讀取離線索引…", "Reading the offline index…") : (count == 0
                ? TextFor("沒有符合的文章。", "No matching posts.")
                : Format("{0} 筆結果", "{0} results", count));
            string siteStatus = IsEditingSite ? _operationStatus : TextFor("其他站台僅供離線瀏覽。", "Other sites are available for offline browsing only.");
            _status.Text = string.Join("  ", new[] { resultStatus, siteStatus }.Where(value => !string.IsNullOrEmpty(value)));
            if (Selection == null)
                _showingRemote = false;
            _ = ShowPreviewAsync();
        }

        private async Task ShowPreviewAsync()
        {
            int version = ++_previewVersion;
            OfflineLibraryEntry entry = Selection;
            _preview.Clear();
            UpdateButtons();
            if (_store == null || entry == null)
                return;
            bool remote = _showingRemote && entry.HasRemoteCopy;
            string site = BrowsingSiteId;
            try
            {
                string title = DisplayTitle(entry);
                string header = null;
                string preview;
                if (remote)
                {
                    // Read-only comparison from the cache; this never connects to the site.
                    OfflineRemoteVersion remoteVersion = await Task.Run(() => _store.GetRemoteVersion(site, entry));
                    if (_closed || version != _previewVersion)
                        return;
                    if (remoteVersion == null)
                    {
                        _showingRemote = false;
                        _preview.Text = TextFor("找不到此草稿的 WordPress 快取版本。", "No cached WordPress version of this draft was found.");
                        UpdateButtons();
                        return;
                    }
                    title = string.IsNullOrWhiteSpace(remoteVersion.Title) ? title : remoteVersion.Title;
                    header = Format("【WordPress 快取版本・唯讀】快取時間：{0}\n本機草稿尚未同步，開啟時會使用本機草稿。若需要最新的遠端內容，請按「重新整理 WordPress 快取」。",
                        "[Cached WordPress version · read-only] Cached: {0}\nThe local draft has not been synced and is what opens. To get the latest remote text, select Refresh WordPress cache.",
                        remoteVersion.CachedUtc.ToLocalTime().ToString("g", CultureInfo.CurrentCulture));
                    preview = remoteVersion.Preview;
                }
                else
                {
                    preview = await Task.Run(() => _store.GetPreview(site, entry));
                    if (_closed || version != _previewVersion)
                        return;
                    if (entry.HasRemoteCopy)
                        header = TextFor("【本機草稿・待同步】此草稿優先；可按「檢視遠端版本」比較 WordPress 快取。",
                            "[Local draft · pending sync] This draft takes priority. Select View remote version to compare with the WordPress cache.");
                }
                if (preview.Length > PreviewLength)
                {
                    int length = char.IsHighSurrogate(preview[PreviewLength - 1]) ? PreviewLength - 1 : PreviewLength;
                    preview = preview.Substring(0, length) + "…";
                }
                UpdateButtons();
                // Plain text avoids rendering scripts, loading images, or launching links.
                _preview.Text = (header == null ? string.Empty : header.Replace("\n", Environment.NewLine) + Environment.NewLine + Environment.NewLine)
                    + title + Environment.NewLine + Environment.NewLine + preview;
                _preview.Select(0, 0);
                _preview.ScrollToCaret();
            }
            catch (Exception)
            {
                if (!_closed && version == _previewVersion)
                    _preview.Text = TextFor("無法讀取預覽。", "Could not load the preview.");
            }
        }

        private async Task AcceptSelectionAsync(bool duplicate)
        {
            OfflineLibraryEntry entry = Selection;
            if (entry == null || !CanAcceptSelection)
                return;
            bool remote = entry.Source == OfflinePostSource.WordPress;
            _busy = true;
            UpdateButtons();
            try
            {
                BlogPost post = null;
                string path = null;
                if (remote)
                {
                    post = await Task.Run(() =>
                    {
                        _store.RefreshLocal(PostEditorFile.DraftsFolder, PostEditorFile.RecentPostsFolder);
                        return _store.GetRemotePost(_siteId, entry);
                    });
                }
                else if (File.Exists(entry.Key))
                {
                    PostInfo latest = await Task.Run(() => PostEditorFile.GetPostInfo(new FileInfo(entry.Key)));
                    if ((latest.BlogId ?? string.Empty) == _siteId)
                        path = entry.Key;
                }
                if (_closed || !IsEditingSite || entry != Selection || _resultQuery != _search.Text)
                    return;
                if (post != null || path != null)
                {
                    SelectedPost = post;
                    SelectedPath = path;
                    SelectedSiteId = _siteId;
                    DuplicateRequested = duplicate;
                    DialogResult = DialogResult.OK;
                    return;
                }
            }
            catch (Exception)
            {
                if (!_closed)
                    _status.Text = TextFor("無法讀取選取的文章。請更新文章庫後再試。",
                        "Could not read the selected post. Refresh the library and try again.");
                return;
            }
            finally
            {
                _busy = false;
                if (!_closed)
                {
                    UpdateButtons();
                    if (_resultQuery != _search.Text || _resultSiteId != BrowsingSiteId)
                        ScheduleSearch();
                }
            }

            await ReloadAsync(ScanLocalAsync, TextFor("無法重新整理本機檔案。", "Could not refresh local files."));
            if (!_closed && IsEditingSite)
                _status.Text = TextFor("選取的文章已無法使用。請從更新後的清單重新選取。",
                    "The selected post is unavailable. Select a post from the updated list.");
        }

        private OfflineLibraryEntry Selection
        {
            get { return _entries.SelectedItems.Count == 0 ? null : (OfflineLibraryEntry)_entries.SelectedItems[0].Tag; }
        }

        private string BrowsingSiteId { get { return (_sites.SelectedItem as BlogDescriptor)?.Id ?? _siteId; } }

        private bool IsEditingSite { get { return BrowsingSiteId == _siteId; } }

        private bool CanAcceptSelection
        {
            get { return !_busy && IsEditingSite && _resultSiteId == _siteId && _resultQuery == _search.Text && Selection != null; }
        }

        private void UpdateButtons()
        {
            _open.Enabled = _duplicate.Enabled = CanAcceptSelection;
            bool syncing = _sync != null;
            bool canFetch = !_busy && IsEditingSite && _store != null && _fetchPage != null;
            _rescan.Enabled = !_busy && !syncing;
            // While syncing, the refresh button cancels the sync.
            _fetch.Enabled = syncing || canFetch;
            _fetch.Text = syncing ? TextFor("取消 WordPress 同步", "Cancel WordPress sync") : FetchText;
            _next.Enabled = !syncing && canFetch && _nextPage != 0;
            OfflineLibraryEntry selection = Selection;
            _compare.Enabled = !_busy && _store != null && selection != null && selection.HasRemoteCopy;
            _compare.Text = _showingRemote && _compare.Enabled
                ? TextFor("檢視本機草稿", "View local draft")
                : TextFor("檢視遠端版本", "View remote version");
            _clear.Enabled = !_busy && !syncing && _store != null;
        }

        private string DisplayTitle(OfflineLibraryEntry entry)
        {
            if (!string.IsNullOrWhiteSpace(entry.Title))
                return entry.Title;
            return entry.IsPage ? TextFor("未命名頁面", "Untitled page") : TextFor("未命名文章", "Untitled post");
        }

        private string SourceLabel(OfflinePostSource source)
        {
            switch (source)
            {
                case OfflinePostSource.Draft:
                    return TextFor("本機草稿・待同步", "Draft · Pending sync");
                case OfflinePostSource.Recent:
                    return TextFor("本機發佈紀錄", "Published (local)");
                default:
                    return TextFor("WordPress 快取", "WordPress cache");
            }
        }

        private string TextFor(string chinese, string english)
        {
            return _zh ? chinese : english;
        }

        private string Format(string chinese, string english, params object[] values)
        {
            return string.Format(CultureInfo.CurrentCulture, TextFor(chinese, english), values);
        }
    }
}
