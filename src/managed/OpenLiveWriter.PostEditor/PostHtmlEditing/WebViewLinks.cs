// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using OpenLiveWriter.Controls;
using System.ComponentModel;
using System.Diagnostics;
using System.Globalization;
using System.Linq;
using System.Threading.Tasks;
using System.Windows.Forms;
using Newtonsoft.Json;
using OpenLiveWriter.ApplicationFramework;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.HtmlEditor;
using OpenLiveWriter.HtmlEditor.Linking;
using OpenLiveWriter.Localization;

namespace OpenLiveWriter.PostEditor.PostHtmlEditing
{
    internal sealed partial class BlogPostWebViewEditorControl
    {
        private static readonly Uri LinkValidationBase = new Uri("https://example.invalid/");

        public override bool CanInsertLink => BodyActive;
        public override bool CanRemoveLink => BodyActive && (FormattingText("href") != null || PictureState?.Href != null);

        public override LinkInfo DiscoverCurrentLink()
        {
            var picture = PictureState;
            if (picture != null)
                return new LinkInfo(null, picture.Href, picture.LinkTitle, picture.Rel,
                    String.Equals(picture.Target, "_blank", StringComparison.OrdinalIgnoreCase));

            string href = FormattingText("href");
            return new LinkInfo(FormattingText(href == null ? "text" : "linkText"), href,
                FormattingText("linkTitle"), FormattingText("rel"), FormattingFlag("newWindow"));
        }

        public override void InsertLink()
        {
            if (!CanInsertLink || CommandManager == null) return;

            int generation = _generation;
            LinkInfo info = DiscoverCurrentLink();
            bool picture = PictureState != null;
            using (var dialog = new HyperlinkForm(CommandManager, GlobalEditorOptions.SupportsFeature(ContentEditorFeature.ShowAllLinkOptions)))
            {
                dialog.ContainsImage = picture;
                dialog.EditStyle = info.Url != null;
                if (!picture && info.AnchorText != null) dialog.LinkText = info.AnchorText;
                if (info.Url != null)
                {
                    dialog.Hyperlink = info.Url;
                    dialog.LinkTitle = info.LinkTitle ?? String.Empty;
                    dialog.Rel = info.Rel ?? String.Empty;
                    dialog.NewWindow = info.NewWindow;
                    if (!picture)
                        dialog.IsInGlossary = GlossaryManager.Instance.FindExactEntry(dialog.LinkText, dialog.Hyperlink, dialog.LinkTitle);
                }
                else if (!picture && !String.IsNullOrWhiteSpace(info.AnchorText))
                {
                    var entry = GlossaryManager.Instance.FindEntry(info.AnchorText.Trim());
                    if (entry != null && IsSafeWriterLink(entry.Url))
                    {
                        dialog.Hyperlink = entry.Url;
                        dialog.LinkTitle = entry.Title;
                        dialog.Rel = entry.Rel;
                        dialog.IsInGlossary = true;
                    }
                }

                ValidateLinkDialog(dialog, picture);
                DialogResult result = dialog.ShowDialog(FindForm());
                if (!BodyActive || generation != _generation) return;
                if (result == DialogResult.No)
                    RemoveLink();
                else if (result == DialogResult.OK)
                    InsertLink(dialog.Hyperlink, picture ? null : dialog.LinkText, dialog.LinkTitle, dialog.Rel, dialog.NewWindow);
            }
        }

        private static void ValidateLinkDialog(HyperlinkForm dialog, bool picture)
        {
            var address = (TextBox)dialog.Controls.Find("textBoxAddress", true).Single();
            if (!picture)
            {
                var glossary = (CheckBox)dialog.Controls.Find("ckBoxGlossary", true).Single();
                Action updateGlossary = () =>
                {
                    bool valid = IsSafeWriterLink(address.Text);
                    if (!valid) glossary.Checked = false;
                    glossary.Enabled = valid;
                };
                address.TextChanged += delegate { updateGlossary(); };
                updateGlossary();
            }

            dialog.FormClosing += (sender, args) =>
            {
                if (dialog.DialogResult != DialogResult.OK || IsSafeWriterLink(address.Text)) return;
                args.Cancel = true;
                dialog.DialogResult = DialogResult.None;
                DisplayMessage.Show(MessageId.NoValidHyperlinkSpecified, dialog);
                address.Focus();
            };
        }

        public override void InsertLink(string url, string linkText, string linkTitle, string rel, bool newWindow)
        {
            if (!BodyActive || !IsSafeWriterLink(url)) return;
            SendCommand("link.set", new { href = url.Trim(), text = linkText, title = linkTitle, rel, newWindow });
        }

        public override void RemoveLink()
        {
            SendCommand("link.remove");
        }

        public override void OpenLink()
        {
            string href = DiscoverCurrentLink().Url;
            Uri uri;
            if (!IsSafeWriterLink(href) || !Uri.TryCreate(href, UriKind.Absolute, out uri) || !IsExternalLinkScheme(uri.Scheme))
                return;

            try
            {
                Process.Start(new ProcessStartInfo(uri.AbsoluteUri) { UseShellExecute = true });
            }
            catch (Win32Exception ex) { Trace.WriteLine(ex); }
        }

        public override void AddToGlossary()
        {
            LinkInfo link = DiscoverCurrentLink();
            if (!String.IsNullOrWhiteSpace(link.AnchorText) && IsSafeWriterLink(link.Url))
                GlossaryManager.Instance.AddEntry(link.AnchorText, link.Url, link.LinkTitle, link.Rel, link.NewWindow);
        }

        private static bool IsExternalLinkScheme(string scheme)
        {
            return scheme == Uri.UriSchemeHttp || scheme == Uri.UriSchemeHttps ||
                scheme == Uri.UriSchemeFtp || scheme == Uri.UriSchemeMailto;
        }

        private static bool IsSafeWriterLink(string href)
        {
            if (String.IsNullOrWhiteSpace(href) || href.Any(Char.IsControl) || href.Contains("\\")) return false;

            string value = href.Trim();
            Uri uri;
            if (!Uri.TryCreate(LinkValidationBase, value, out uri)) return false;
            return IsExternalLinkScheme(uri.Scheme) || uri.Scheme == "tel" ||
                (uri.IsFile && value.StartsWith("file:", StringComparison.OrdinalIgnoreCase));
        }

        public override bool CanFind => BodyActive || (_titleActive && _title.Visible && !IsDisposed);

        public override void Find()
        {
            if (!CanFind) return;
            if (_titleActive)
            {
                using (var dialog = new HtmlSourceEditorFindTextForm(_title))
                    dialog.ShowDialog(FindForm());
                return;
            }

            int generation = _generation;
            bool zh = CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh";
            using (var dialog = new ApplicationDialog
            {
                Text = Res.Get(StringId.FindTitle), FormBorderStyle = FormBorderStyle.FixedDialog,
                StartPosition = FormStartPosition.CenterParent, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
                MaximizeBox = false, MinimizeBox = false, ShowInTaskbar = false
            })
            {
                var query = new TextBox { Text = SelectedText ?? String.Empty, Dock = DockStyle.Fill, Width = 260 };
                var next = new Button { Text = Res.Get(StringId.FindNextButton), AutoSize = true };
                var close = new Button { Text = Res.Get(StringId.CloseButton), AutoSize = true, DialogResult = DialogResult.Cancel };
                var up = new RadioButton { Text = Res.Get(StringId.FindDirectionUp), AutoSize = true };
                var down = new RadioButton { Text = Res.Get(StringId.FindDirectionDown), AutoSize = true, Checked = true };
                var status = new Label { AutoSize = true, AccessibleRole = AccessibleRole.StatusBar };
                var directions = new FlowLayoutPanel { AutoSize = true, Dock = DockStyle.Fill };
                directions.Controls.AddRange(new Control[] { new Label { Text = Res.Get(StringId.FindDirection), AutoSize = true }, down, up });

                var layout = new TableLayoutPanel { ColumnCount = 2, AutoSize = true, Padding = new Padding(10), Dock = DockStyle.Fill };
                layout.Controls.Add(new Label { Text = Res.Get(StringId.FindWhatLabel), AutoSize = true }, 0, 0);
                layout.Controls.Add(query, 0, 1);
                layout.Controls.Add(next, 1, 1);
                layout.Controls.Add(directions, 0, 2);
                layout.Controls.Add(close, 1, 2);
                layout.Controls.Add(status, 0, 3);
                layout.SetColumnSpan(status, 2);
                dialog.Controls.Add(layout);
                dialog.AcceptButton = next;
                dialog.CancelButton = close;
                dialog.ActiveControl = query;

                next.Enabled = query.TextLength != 0;
                query.TextChanged += delegate { next.Enabled = query.TextLength != 0; status.Text = String.Empty; };
                next.Click += async delegate
                {
                    string requested = query.Text;
                    try
                    {
                        bool found = generation == _generation && await FindBodyTextAsync(requested, up.Checked);
                        if (!dialog.IsDisposed && query.Text == requested)
                            status.Text = found ? String.Empty : (zh ? "找不到相符的文字。" : "No matching text found.");
                    }
                    catch (InvalidOperationException ex) { Trace.WriteLine(ex); }
                };
                dialog.ShowDialog(FindForm());
            }
        }

        internal async Task<bool> FindBodyTextAsync(string text, bool backwards)
        {
            if (!BodyActive || String.IsNullOrEmpty(text)) return false;
            string args = JsonConvert.SerializeObject(new { text, backwards, generation = _generation },
                new JsonSerializerSettings { StringEscapeHandling = StringEscapeHandling.EscapeNonAscii });
            return await _webView.ExecuteScriptAsync("document.querySelector('main').writerFind(" + args + ")") == "true";
        }
    }
}
