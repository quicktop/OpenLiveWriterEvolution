// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Drawing;
using System.Globalization;
using System.Threading.Tasks;
using System.Windows.Forms;
using OpenLiveWriter.Localization;

namespace OpenLiveWriter.PostEditor.Configuration.Settings
{
    /// <summary>
    /// Updates the address or credentials of an existing WordPress REST API account and
    /// re-verifies it. Replaces the XML-RPC configuration wizard for these accounts.
    /// </summary>
    internal sealed class RestAccountReconfigureDialog : Form
    {
        private readonly bool _chinese = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";
        private readonly TemporaryBlogSettings _settings;
        private readonly RestAccountReconfigurer _reconfigurer;
        private readonly TextBox _address = new TextBox();
        private readonly TextBox _username = new TextBox();
        private readonly TextBox _password = new TextBox { UseSystemPasswordChar = true };
        private readonly Label _passwordHint = new Label { AutoSize = true };
        private readonly Label _status = new Label { AutoSize = true, Dock = DockStyle.Fill };
        private readonly Button _verify = new Button { AutoSize = true };
        private readonly Button _cancel = new Button { AutoSize = true, DialogResult = DialogResult.Cancel };
        private bool _busy;

        /// <summary>
        /// Shows the dialog for a copy of a REST account's settings. Returns true when the copy
        /// was updated with credentials that WordPress accepted for the same site.
        /// </summary>
        public static bool Edit(IWin32Window owner, TemporaryBlogSettings settings)
        {
            if (!RestAccountReconfigurer.IsRestAccount(settings))
                throw new ArgumentException("Only WordPress REST API accounts can be updated here.", nameof(settings));

            using (var dialog = new RestAccountReconfigureDialog(settings, new RestAccountReconfigurer()))
                return dialog.ShowDialog(owner) == DialogResult.OK;
        }

        internal RestAccountReconfigureDialog(TemporaryBlogSettings settings, RestAccountReconfigurer reconfigurer)
        {
            _settings = settings;
            _reconfigurer = reconfigurer;

            Text = Local("Update WordPress REST API account", "更新 WordPress REST API 帳號");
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

            AddFullWidthRow(fields, new Label
            {
                AutoSize = true,
                MaximumSize = new Size(500, 0),
                Margin = new Padding(3, 0, 3, 8),
                UseMnemonic = false,
                Text = string.Format(CultureInfo.CurrentCulture,
                    Local("This account stays connected to {0}. A different site needs its own account.",
                        "此帳號固定連結至 {0}。若要使用其他網站，請另外新增帳號。"),
                    string.IsNullOrEmpty(settings.HomepageUrl) ? settings.BlogName : settings.HomepageUrl)
            }, 0);

            AddField(fields, 1, Local("Website or REST API URL", "網站或 REST API 網址"), _address);
            AddField(fields, 2, Local("WordPress username", "WordPress 使用者名稱"), _username);
            AddField(fields, 3, Local("Application password", "應用程式密碼"), _password);

            _passwordHint.MaximumSize = new Size(500, 0);
            _passwordHint.Margin = new Padding(3, 4, 3, 4);
            AddFullWidthRow(fields, _passwordHint, 4);
            _status.MaximumSize = new Size(500, 0);
            AddFullWidthRow(fields, _status, 5);

            _verify.Text = Local("Verify and update", "驗證並更新");
            _cancel.Text = Local("Cancel", "取消");
            _verify.Click += async (sender, args) => await VerifyAsync();
            AcceptButton = _verify;
            CancelButton = _cancel;

            var actions = new FlowLayoutPanel
            {
                AutoSize = true,
                Dock = DockStyle.Fill,
                FlowDirection = FlowDirection.RightToLeft,
                WrapContents = false,
                Margin = new Padding(0, 8, 0, 0)
            };
            actions.Controls.AddRange(new Control[] { _cancel, _verify });
            AddFullWidthRow(fields, actions, 6);

            // The saved password is never placed in a control; only the address and username are.
            _address.Text = settings.PostApiUrl ?? string.Empty;
            _username.Text = settings.Credentials.Username ?? string.Empty;
            ActiveControl = _password;

            _address.TextChanged += InputChanged;
            _username.TextChanged += InputChanged;
            _password.TextChanged += InputChanged;
            UpdatePasswordHint();
        }

        protected override void OnFormClosing(FormClosingEventArgs e)
        {
            if (_busy && e.CloseReason == CloseReason.UserClosing)
                e.Cancel = true;

            base.OnFormClosing(e);
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing)
                _password.Clear();
            base.Dispose(disposing);
        }

        internal string PasswordHint
        {
            get { return _passwordHint.Text; }
        }

        private async Task VerifyAsync()
        {
            if (_busy)
                return;

            string address = _address.Text;
            string username = _username.Text;
            string password = _password.Text;

            SetBusy(true);
            _status.Text = Local("Connecting to WordPress…", "正在連線至 WordPress…");
            RestAccountReconfigureResult result;
            try
            {
                result = await Task.Run(() => _reconfigurer.Verify(_settings, address, username, password));
            }
            finally
            {
                password = null;
                SetBusy(false);
            }

            if (!result.Succeeded)
            {
                _status.Text = RestAccountReconfigurer.Message(result.Status, _chinese);
                if (result.Status == RestAccountReconfigureStatus.InvalidAddress || result.Status == RestAccountReconfigureStatus.SiteMismatch)
                    _address.Focus();
                else if (result.Status == RestAccountReconfigureStatus.UsernameRequired)
                    _username.Focus();
                else
                    _password.Focus();
                return;
            }

            RestAccountReconfigurer.Apply(_settings, result);
            _password.Clear();
            DialogResult = DialogResult.OK;
            Close();
        }

        private void InputChanged(object sender, EventArgs e)
        {
            _status.Text = string.Empty;
            UpdatePasswordHint();
        }

        private void UpdatePasswordHint()
        {
            if (_password.TextLength > 0)
            {
                _passwordHint.Text = Local("The new application password is saved after WordPress accepts it.",
                    "WordPress 接受新的應用程式密碼後才會儲存。");
            }
            else if (RestAccountReconfigurer.CanReuseStoredPassword(_settings, _address.Text, _username.Text))
            {
                _passwordHint.Text = Local("Leave blank to re-verify with the saved application password.",
                    "留空即以已儲存的應用程式密碼重新驗證。");
            }
            else
            {
                _passwordHint.Text = Local("Enter an application password. The saved password is only used with the saved address and username.",
                    "請輸入應用程式密碼。已儲存的密碼只會用於原本的網址及使用者名稱。");
            }
        }

        private void SetBusy(bool busy)
        {
            _busy = busy;
            UseWaitCursor = busy;
            _address.Enabled = _username.Enabled = _password.Enabled = !busy;
            _verify.Enabled = _cancel.Enabled = !busy;
        }

        private string Local(string english, string chinese)
        {
            return _chinese ? chinese : english;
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
