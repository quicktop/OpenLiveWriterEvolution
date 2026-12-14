using System;
using System.Globalization;
using System.Windows.Forms;

namespace OpenLiveWriter.PostEditor
{
    internal partial class PostEditorMainControl
    {
        private static string ToolText(string zh, string en)
        {
            return CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh" ? zh : en;
        }

        internal Button CreateWriterToolsButton()
        {
            var button = new Button {
                Text = ToolText("創作工具 ▾", "Writer tools ▾"),
                FlatStyle = FlatStyle.Flat, AutoSize = true, AutoSizeMode = AutoSizeMode.GrowAndShrink,
                Padding = new Padding(5, 0, 5, 0), Margin = new Padding(6, 0, 0, 0)
            };
            button.FlatAppearance.BorderSize = 0;
            var menu = new ContextMenuStrip();
            button.Disposed += delegate { menu.Dispose(); };
            menu.Items.Add(ToolText("新增 WordPress REST 帳號…", "Add WordPress REST account…"), null,
                delegate { using (var dialog = new RestAccountDialog())
                    if (dialog.ShowDialog(this) == DialogResult.OK)
                        ((IBlogPostEditingSite)this).NotifyWeblogAccountListEdited(); });
            AddMediaCommands(menu);
            AddEditorCommands(menu);
            AddLibraryCommands(menu);
            AddRustHtmlTools(menu);
            AddSeoTools(menu);
            AddArticleTools(menu);
            AddPictureStudio(menu);
            button.Click += delegate { menu.Show(button, System.Drawing.Point.Empty, ToolStripDropDownDirection.AboveRight); };
            return button;
        }

        partial void AddMediaCommands(ContextMenuStrip menu);
        partial void AddEditorCommands(ContextMenuStrip menu);
        partial void AddLibraryCommands(ContextMenuStrip menu);
        partial void AddRustHtmlTools(ContextMenuStrip menu);
        partial void AddSeoTools(ContextMenuStrip menu);
        partial void AddArticleTools(ContextMenuStrip menu);
        partial void AddPictureStudio(ContextMenuStrip menu);
    }
}
