// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Drawing;
using System.Globalization;
using System.Threading.Tasks;
using System.Web;
using System.Windows.Forms;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.Localization;
using OpenLiveWriter.PostEditor.Configuration;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class RestAccountDialog : Form
    {
        private readonly bool _chinese = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";
        private readonly TextBox _address = new TextBox();
        private readonly TextBox _username = new TextBox();
        private readonly TextBox _password = new TextBox { UseSystemPasswordChar = true };
        private readonly TextBox _displayName = new TextBox();
        private readonly Label _status = new Label { AutoSize = true, Dock = DockStyle.Fill };
        private readonly Button _test = new Button { AutoSize = true };
        private readonly Button _save = new Button { AutoSize = true };
        private readonly Button _cancel = new Button { AutoSize = true, DialogResult = DialogResult.Cancel };
        private bool _busy;

        public RestAccountDialog()
        {
            Text = Local("Add WordPress REST API account", "新增 WordPress REST API 帳號");
            Font = Res.DefaultFont;
            AutoScaleMode = AutoScaleMode.Font;
            AutoSize = true;
            AutoSizeMode = AutoSizeMode.GrowAndShrink;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            StartPosition = FormStartPosition.CenterParent;
            MinimizeBox = false;
            MaximizeBox = false;
            ShowInTaskbar = false;

            var fields = new TableLayoutPanel
            {
                AutoSize = true,
                AutoSizeMode = AutoSizeMode.GrowAndShrink,
                ColumnCount = 2,
                Dock = DockStyle.Fill,
                Padding = new Padding(12)
            };
            fields.ColumnStyles.Add(new ColumnStyle(SizeType.AutoSize));
            fields.ColumnStyles.Add(new ColumnStyle(SizeType.Percent, 100));
            Controls.Add(fields);

            AddField(fields, 0, Local("Website or REST API URL", "網站或 REST API 網址"), _address);
            AddField(fields, 1, Local("WordPress username", "WordPress 使用者名稱"), _username);
            AddField(fields, 2, Local("Application password", "應用程式密碼"), _password);
            AddField(fields, 3, Local("Display name (optional)", "顯示名稱（選填）"), _displayName);

            AddFullWidthRow(fields, new Label
            {
                AutoSize = true,
                MaximumSize = new Size(500, 0),
                Margin = new Padding(3, 8, 3, 4),
                Text = Local(
                    "Use an HTTPS address and an application password from your WordPress profile.",
                    "請使用 HTTPS 網址，以及在 WordPress 個人資料頁面建立的應用程式密碼。")
            }, 4);
            _status.MaximumSize = new Size(500, 0);
            AddFullWidthRow(fields, _status, 5);

            _test.Text = Local("Test connection", "測試連線");
            _save.Text = Local("Save account", "儲存帳號");
            _cancel.Text = Local("Cancel", "取消");
            _test.Click += async (sender, args) => await ConnectAsync(false);
            _save.Click += async (sender, args) => await ConnectAsync(true);
            AcceptButton = _save;
            CancelButton = _cancel;

            var actions = new FlowLayoutPanel
            {
                AutoSize = true,
                Dock = DockStyle.Fill,
                FlowDirection = FlowDirection.RightToLeft,
                WrapContents = false,
                Margin = new Padding(0, 8, 0, 0)
            };
            actions.Controls.AddRange(new Control[] { _cancel, _save, _test });
            AddFullWidthRow(fields, actions, 6);
            ActiveControl = _address;

            _address.TextChanged += ClearStatus;
            _username.TextChanged += ClearStatus;
            _password.TextChanged += ClearStatus;
        }

        public string BlogId { get; private set; }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (_busy && e.CloseReason == CloseReason.UserClosing)
                e.Cancel = true;

            base.OnFormClosing(e);
        }

        private async Task ConnectAsync(bool save)
        {
            if (_busy)
                return;

            Uri address;
            if (!Uri.TryCreate(_address.Text.Trim(), UriKind.Absolute, out address) ||
                address.Scheme != Uri.UriSchemeHttps || !string.IsNullOrEmpty(address.UserInfo) ||
                !string.IsNullOrEmpty(address.Fragment))
            {
                _status.Text = Local("Enter a valid HTTPS website or REST API address.", "請輸入有效的 HTTPS 網站或 REST API 網址。");
                _address.Focus();
                return;
            }

            var credentials = new TemporaryBlogCredentials
            {
                Username = _username.Text.Trim(),
                Password = _password.Text
            };
            if (string.IsNullOrWhiteSpace(credentials.Username) || string.IsNullOrWhiteSpace(credentials.Password))
            {
                _status.Text = Local("Enter your WordPress username and application password.", "請輸入 WordPress 使用者名稱及應用程式密碼。");
                return;
            }

            string submittedRoot;
            try
            {
                submittedRoot = WordPressRestClient.NormalizeRestRoot(address.OriginalString);
            }
            catch (ArgumentException)
            {
                _status.Text = Local("Enter a valid WordPress website or REST API address.", "請輸入有效的 WordPress 網站或 REST API 網址。");
                return;
            }

            string displayName = _displayName.Text.Trim();
            SetBusy(true);
            _status.Text = Local("Connecting to WordPress…", "正在連線至 WordPress…");
            try
            {
                BlogInfo site = await Task.Run(() =>
                {
                    var client = new WordPressRestClient(new Uri(submittedRoot),
                        new BlogCredentialsAccessor(Guid.NewGuid().ToString(), credentials));
                    BlogInfo[] sites = client.GetUsersBlogs();
                    if (sites.Length != 1)
                        throw new InvalidOperationException("A REST account must represent one WordPress site.");
                    return sites[0];
                });

                if (save)
                {
                    string name = displayName.Length > 0 ? displayName : site.Name;
                    site = new BlogInfo(site.Id, name, GetHomepage(site, address));

                    try
                    {
                        // site.Id is the REST root WordPress accepted; it is saved instead of the entered address.
                        BlogId = BlogSettings.SaveWordPressRestAccount(site, submittedRoot, credentials.Username, credentials.Password);
                    }
                    catch (Exception)
                    {
                        _status.Text = Local("WordPress connected, but the account could not be saved.", "已連線至 WordPress，但無法儲存帳號。");
                    }
                }
                else
                {
                    _status.Text = Local("Connection successful.", "連線成功。");
                }
            }
            catch (BlogClientAuthenticationException)
            {
                _status.Text = Local("WordPress declined the credentials. Check the username and application password.",
                    "WordPress 拒絕了這組憑證。請確認使用者名稱及應用程式密碼。");
            }
            catch (Exception)
            {
                // Server exceptions may contain response text or URLs supplied by the server.
                _status.Text = Local("Could not connect to the WordPress REST API. Check the address and try again.",
                    "無法連線至 WordPress REST API。請確認網址後再試一次。");
            }
            finally
            {
                credentials.Clear();
                SetBusy(false);
            }

            if (BlogId != null)
            {
                _password.Clear();
                MessageBox.Show(this,
                    Local("Account saved. If it is missing from the account menu, reopen the editor window.",
                        "帳號已儲存。如果帳號選單尚未顯示新帳號，請重新開啟編輯視窗。"),
                    Text, MessageBoxButtons.OK, MessageBoxIcon.Information);
                DialogResult = DialogResult.OK;
                Close();
            }
        }

        private void SetBusy(bool busy)
        {
            _busy = busy;
            UseWaitCursor = busy;
            _address.Enabled = _username.Enabled = _password.Enabled = _displayName.Enabled = !busy;
            _test.Enabled = _save.Enabled = _cancel.Enabled = !busy;
        }

        private void ClearStatus(object sender, EventArgs e)
        {
            _status.Text = string.Empty;
        }

        private string Local(string english, string chinese)
        {
            return _chinese ? chinese : english;
        }

        private static string GetHomepage(BlogInfo site, Uri address)
        {
            if (!string.IsNullOrWhiteSpace(site.HomepageUrl) && site.HomepageUrl != site.Id)
                return site.HomepageUrl;

            // If the client has only the REST root, use the submitted site address. Remove
            // the REST suffix for either of the standard WordPress permalink configurations.
            var homepage = new UriBuilder(address);
            string path = address.AbsolutePath.TrimEnd('/');
            const string prettyRoot = "/wp-json";
            const string indexPage = "/index.php";
            if (path.EndsWith(prettyRoot, StringComparison.OrdinalIgnoreCase))
            {
                homepage.Path = path.Substring(0, path.Length - prettyRoot.Length) + "/";
                homepage.Query = string.Empty;
            }
            else if (HttpUtility.ParseQueryString(address.Query)["rest_route"] != null)
            {
                if (path.EndsWith(indexPage, StringComparison.OrdinalIgnoreCase))
                    homepage.Path = path.Substring(0, path.Length - indexPage.Length) + "/";
                homepage.Query = string.Empty;
            }

            return homepage.Uri.AbsoluteUri;
        }

        private static void AddField(TableLayoutPanel table, int row, string caption, TextBox field)
        {
            var label = new Label
            {
                Text = caption,
                AutoSize = true,
                Anchor = AnchorStyles.Left
            };
            field.Dock = DockStyle.Fill;
            field.MinimumSize = new Size(330, 0);
            field.AccessibleName = caption;
            table.Controls.Add(label, 0, row);
            table.Controls.Add(field, 1, row);
        }

        private static void AddFullWidthRow(TableLayoutPanel table, Control control, int row)
        {
            table.Controls.Add(control, 0, row);
            table.SetColumnSpan(control, 2);
        }
    }
}
