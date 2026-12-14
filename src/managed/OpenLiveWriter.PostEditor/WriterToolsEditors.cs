using System;
using System.IO;
using System.Windows.Forms;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.PostEditor
{
    internal partial class PostEditorMainControl
    {
        partial void AddEditorCommands(ContextMenuStrip menu)
        {
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(ToolText("原始碼編輯器 (CodeMirror)…", "Source Studio (CodeMirror)…"), null, delegate { EditInStudio(false); });
            menu.Items.Add(ToolText("視覺化編輯器 (ProseMirror 實驗版)…", "Editor Lab (experimental ProseMirror)…"), null, delegate { EditInStudio(true); });
        }

        private void EditInStudio(bool visual)
        {
            string original = _htmlEditor.ReadStudioHtml();
            if (original == null)
            {
                MessageBox.Show(this, ToolText("文章尚未就緒，請稍後再試。", "The post is still loading. Try again shortly."));
                return;
            }
            var context = (IBlogPostEditingContext)_editingManager;
            var post = context.BlogPost;
            string result;
            using (Form dialog = visual ? (Form)new EditorLabDialog(original) : new SourceStudioDialog(original, true))
            {
                if (dialog.ShowDialog(this) != DialogResult.OK) return;
                result = visual ? ((EditorLabDialog)dialog).ResultHtml : ((SourceStudioDialog)dialog).ResultHtml;
            }
            if (post != context.BlogPost || !_htmlEditor.ApplyStudioHtml(original, result))
            {
                MessageBox.Show(this, ToolText("無法安全套用變更。請從接下來的視窗複製編輯結果。", "Changes could not be applied safely. Copy your edits from the next window."));
                using (var recovery = new Form { Text = ToolText("取回編輯結果", "Recover edits"), Width = 800, Height = 500 })
                {
                    recovery.Controls.Add(new TextBox { Dock = DockStyle.Fill, Multiline = true, ReadOnly = true,
                        WordWrap = false, ScrollBars = ScrollBars.Both, Text = result });
                    recovery.Shown += delegate { ((TextBox)recovery.Controls[0]).SelectAll(); };
                    recovery.ShowDialog(this);
                }
            }
        }
    }
}
