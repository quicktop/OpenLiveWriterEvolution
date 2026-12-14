// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Windows.Forms;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.PostEditor.RustHtml;

namespace OpenLiveWriter.PostEditor
{
    internal partial class PostEditorMainControl
    {
        // The defining declaration and the call live in WriterTools.cs (main line):
        //   partial void AddRustHtmlTools(ContextMenuStrip menu);   and   AddRustHtmlTools(menu);
        partial void AddRustHtmlTools(ContextMenuStrip menu)
        {
            var item = new ToolStripMenuItem(ToolText("HTML 原始碼整理 (Rust)…", "Tidy HTML source (Rust)…"));
            item.Click += delegate { TidyHtmlWithRust(); };
            menu.Items.Add(item);
            // Only a file check here; the DLL itself is loaded on first use.
            menu.Opening += delegate
            {
                bool installed = RustHtmlService.IsInstalled;
                item.Enabled = installed;
                item.ToolTipText = installed ? null : ToolText(
                    "未安裝 olw_html.dll，此工具停用；其他功能不受影響。",
                    "olw_html.dll is not installed, so this tool is disabled. Everything else keeps working.");
            };
        }

        private void TidyHtmlWithRust()
        {
            IRustHtmlEngine engine = RustHtmlService.Engine;
            if (engine == null)
            {
                MessageBox.Show(this, ToolText("無法載入 olw_html.dll（檔案遺失、版本或架構不符）。文章沒有任何變更。",
                    "olw_html.dll could not be loaded (missing, wrong version or architecture). The post was not changed."));
                return;
            }

            var context = (IBlogPostEditingContext)_editingManager;
            var post = context.BlogPost;
            string before = _htmlEditor.ReadStudioHtml();
            if (before == null)
            {
                MessageBox.Show(this, ToolText("文章尚未就緒，請稍後再試。", "The post is still loading. Try again shortly."));
                return;
            }

            string result;
            using (var dialog = new RustHtmlDialog(before, engine))
            {
                if (dialog.ShowDialog(this) != DialogResult.OK || dialog.ResultHtml == null)
                    return;
                result = dialog.ResultHtml;
            }

            // Re-check at apply time: only whitespace may differ, and the body must not have changed meanwhile.
            if (post != context.BlogPost || !RustHtmlFormatter.OnlyWhitespaceDiffers(before, result) ||
                !_htmlEditor.ApplyStudioHtml(before, result))
            {
                MessageBox.Show(this, ToolText("文章已變動或無法安全套用，原文保持不變。請重新開啟工具。",
                    "The post changed or the result could not be applied safely. The original was kept; reopen the tool to try again."));
            }
        }
    }
}
