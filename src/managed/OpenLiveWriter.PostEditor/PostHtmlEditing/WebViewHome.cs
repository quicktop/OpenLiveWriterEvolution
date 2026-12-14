// Licensed under the MIT license. See LICENSE file in the project root for details.
using System;
using System.IO;
using System.Text;
using System.Windows.Forms;
using OpenLiveWriter.HtmlEditor;
using OpenLiveWriter.CoreServices;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace OpenLiveWriter.PostEditor.PostHtmlEditing
{
    internal sealed partial class BlogPostWebViewEditorControl
    {
        private bool _titleActive, _statePending;
        private bool BodyActive => !_titleActive && _ready && !_failed && !IsDisposed;

        private static string CommandScripts()
        {
            var scripts = new StringBuilder();
            foreach (string name in new[] { "WriterHome.js", "WriterFormatting.js", "WriterLinks.js", "WriterFidelity.js", "WriterPicture.js", "WriterInsert.js" })
                using (var reader = new StreamReader(typeof(BlogPostWebViewEditorControl).Assembly.GetManifestResourceStream(name)))
                    scripts.AppendLine(reader.ReadToEnd());
            return scripts.ToString();
        }

        private void ReceiveState(string json)
        {
            var state = JObject.Parse(json);
            if ((int?)state["generation"] != _generation || !_ready || !Visible) return;
            UpdateFormatting(state);
            if (_statePending) return;
            _statePending = true;
            BeginInvoke(new Action(() =>
            {
                _statePending = false;
                if (!IsDisposed && Visible && !_failed) NotifyCommandStateChanged();
            }));
        }

        private void SendCommand(string name, object value = null)
        {
            if (!BodyActive) return;
            _webView.Focus();
            _webView.CoreWebView2.PostWebMessageAsJson(JsonConvert.SerializeObject(new
            {
                generation = _generation, command = name, value
            }));
        }

        public override string SelectedText => _titleActive ? _title.SelectedText : FormattingText("text") ?? String.Empty;
        public override string SelectedHtml => _titleActive ? System.Net.WebUtility.HtmlEncode(_title.SelectedText) : FormattingText("html") ?? String.Empty;
        public override bool CanUndo => _titleActive ? _title.CanUndo : BodyActive && FormattingFlag("canUndo");
        public override bool CanRedo => BodyActive && FormattingFlag("canRedo");
        public override bool CanCopy => _titleActive ? _title.SelectionLength != 0 : BodyActive && FormattingFlag("hasSelection");
        public override bool CanCut => CanCopy;
        public override bool CanClear => CanCopy;
        public override bool AllowPasteSpecial => BodyActive;
        public override bool CanPasteSpecial => BodyActive && (Clipboard.ContainsText() || Clipboard.ContainsText(TextDataFormat.Html));
        public override void Undo() { if (_titleActive) _title.Undo(); else SendCommand("home.undo"); }
        public override void Redo() { SendCommand("home.redo"); }
        internal DataObject CopySelection()
        {
            if (!CanCopy) return null;
            var data = new DataObject();
            if (!String.IsNullOrEmpty(SelectedText)) data.SetText(SelectedText, TextDataFormat.UnicodeText);
            if (!String.IsNullOrEmpty(SelectedHtml))
                data.SetData(DataFormats.Html, HTMLDataObject.GetHTMLFormatString(SelectedHtml, String.Empty));
            return data.GetFormats().Length > 0 ? data : null;
        }

        private void CopyBody(bool cut)
        {
            var data = CopySelection();
            if (data == null) return;
            var generation = _generation;
            var selection = new { text = SelectedText, html = SelectedHtml };
            try
            {
                Clipboard.SetDataObject(data, true);
                if (cut && generation == _generation) SendCommand("home.cut", selection);
            }
            catch (System.Runtime.InteropServices.ExternalException ex) { System.Diagnostics.Trace.WriteLine(ex); }
        }

        public override void Cut() { if (_titleActive) _title.Cut(); else CopyBody(true); }
        public override void Copy() { if (_titleActive) _title.Copy(); else CopyBody(false); }
        public override void Clear()
        {
            if (!CanClear) return;
            if (_titleActive) _title.SelectedText = String.Empty;
            else SendCommand("home.delete");
        }
        public override void SelectAll() { if (_titleActive) _title.SelectAll(); else SendCommand("home.selectAll"); }
        public override void EmptySelection() { if (_titleActive) _title.DeselectAll(); else SendCommand("home.collapse"); }
        public override void InsertEuroSymbol() { if (_titleActive) _title.SelectedText = "€"; else SendCommand("home.insertText", "€"); }
        public override void PasteSpecial()
        {
            if (!CanPasteSpecial) return;
            try
            {
                var data = Clipboard.GetDataObject();
                if (data == null) return;
                string text = data.GetData(DataFormats.UnicodeText) as string;
                var html = data.GetDataPresent(DataFormats.Html) ? HTMLData.Create(data)?.HTMLSelection : null;
                if (!String.IsNullOrEmpty(html))
                {
                    using (var dialog = new PasteSpecialForm())
                    {
                        if (dialog.ShowDialog(FindForm()) != DialogResult.OK) return;
                        SendCommand("home.paste", new { html, mode = dialog.ChosenFormatting.ToString() });
                    }
                }
                else if (!String.IsNullOrEmpty(text)) SendCommand("home.insertText", text);
            }
            catch (System.Runtime.InteropServices.ExternalException ex) { System.Diagnostics.Trace.WriteLine(ex); }
        }
    }
}
