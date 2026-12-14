// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Diagnostics;
using System.Drawing;
using System.Windows.Forms;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class LivePreviewForm : Form
    {
        private readonly Func<string> _readHtml;
        private readonly SourceStudioPreview _preview;
        private Timer _refresh;
        private readonly Label _readError;

        internal LivePreviewForm(Func<string> readHtml)
        {
            if (readHtml == null) throw new ArgumentNullException(nameof(readHtml));
            _readHtml = readHtml;
            Text = SourceStudioBrowser.Text("Live HTML preview", "HTML 即時預覽");
            ClientSize = new Size(760, 540);
            MinimumSize = new Size(320, 240);
            StartPosition = FormStartPosition.CenterParent;
            ShowInTaskbar = false;
            _preview = new SourceStudioPreview { Dock = DockStyle.Fill };
            _readError = new Label
            {
                Dock = DockStyle.Top,
                AutoSize = true,
                Visible = false,
                Text = SourceStudioBrowser.Text("Could not read the current HTML.", "無法讀取目前的 HTML。")
            };
            Controls.Add(_preview);
            Controls.Add(_readError);

            _refresh = new Timer { Interval = 350 };
            _refresh.Tick += (sender, args) => RefreshHtml();
        }

        protected override void OnVisibleChanged(EventArgs e)
        {
            base.OnVisibleChanged(e);
            if (_refresh == null) return;
            _refresh.Enabled = Visible && !Disposing && !IsDisposed;
            if (_refresh.Enabled) RefreshHtml();
        }

        protected override void Dispose(bool disposing)
        {
            if (disposing && _refresh != null)
            {
                _refresh.Stop();
                _refresh.Dispose();
                _refresh = null;
            }
            base.Dispose(disposing);
        }

        private void RefreshHtml()
        {
            try
            {
                string html = _readHtml();
                if (Disposing || IsDisposed) return;
                _readError.Visible = false;
                _preview.SetHtml(html);
            }
            catch (Exception ex)
            {
                if (Disposing || IsDisposed) return;
                if (!_readError.Visible) Trace.WriteLine(ex);
                _readError.Visible = true;
            }
        }
    }
}
