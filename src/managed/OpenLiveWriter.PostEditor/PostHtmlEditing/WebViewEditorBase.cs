// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Diagnostics;
using System.Drawing;
using System.Globalization;
using System.IO;
using System.Text;
using System.Windows.Forms;
using Microsoft.Web.WebView2.Core;
using Microsoft.Web.WebView2.WinForms;
using OpenLiveWriter.Api;
using OpenLiveWriter.ApplicationFramework;
using OpenLiveWriter.BlogClient.Detection;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.HtmlEditor;
using OpenLiveWriter.HtmlParser.Parser;
using OpenLiveWriter.Localization;

namespace OpenLiveWriter.PostEditor.PostHtmlEditing
{
    // Shared adapter for Chromium surfaces. Unsupported commands stay disabled by default.
    internal abstract class WebViewEditorBase : UserControl, IBlogPostHtmlEditor, IHtmlEditorCommandSource
    {
        public static bool IsRuntimeAvailable()
        {
            try
            {
                return !String.IsNullOrEmpty(CoreWebView2Environment.GetAvailableBrowserVersionString());
            }
            catch
            {
                return false;
            }
        }

        protected readonly WebView2 _webView;
        private readonly CommandManager _commandManager;
        private string _sourceTitle = String.Empty;
        private string _sourceBodyHtml = String.Empty;
        private bool _isDirty;

        protected WebViewEditorBase(CommandManager commandManager)
        {
            _commandManager = commandManager;

            _webView = new WebView2();
            _webView.Dock = DockStyle.Fill;
            _webView.DefaultBackgroundColor = Color.White;
            Controls.Add(_webView);
        }

        internal void SetPostHtmlSnapshot(string title, string postBodyHtml)
        {
            _sourceTitle = title ?? String.Empty;
            _sourceBodyHtml = postBodyHtml ?? String.Empty;
        }

        public Control EditorControl
        {
            get { return this; }
        }

        public IHtmlEditorCommandSource CommandSource
        {
            get { return this; }
        }

        public SmartContentEditor CurrentEditor
        {
            get { return null; }
        }

        public IFocusableControl FocusControl
        {
            get { return new FocusableControl(this); }
        }

        public abstract void LoadHtmlFragment(string title, string postBodyHtml, string baseUrl, BlogEditingTemplate editingTemplate);
        public abstract void LoadHtmlFile(string filePath);

        protected void NotifyEdit(string title, string html, bool titleChanged)
        {
            SetPostHtmlSnapshot(title, html);
            IsDirty = true;
            if (titleChanged)
                TitleChanged?.Invoke(this, EventArgs.Empty);
            IsDirtyEvent?.Invoke(this, EventArgs.Empty);
        }

        protected void NotifyFocus(bool body)
        {
            EditableRegionFocusChanged?.Invoke(this, new EditableRegionFocusChangedEventArgs(body));
            CommandStateChanged?.Invoke(this, EventArgs.Empty);
        }

        public string GetEditedTitleHtml()
        {
            return _sourceTitle;
        }

        public string GetEditedHtml(bool preferWellFormed)
        {
            return _sourceBodyHtml;
        }

        public string GetEditedHtmlFast()
        {
            return _sourceBodyHtml;
        }

        protected void NotifyCommandStateChanged()
        {
            CommandStateChanged?.Invoke(this, EventArgs.Empty);
        }

        public virtual string SelectedText
        {
            get { return String.Empty; }
        }

        public virtual string SelectedHtml
        {
            get { return String.Empty; }
        }

        public virtual void EmptySelection()
        {
        }

        public virtual void InsertHtml(string content, bool moveSelectionRight)
        {
        }

        public virtual void InsertHtml(string content, HtmlInsertionOptions options)
        {
        }

        public virtual void InsertLink(string url, string linkText, string linkTitle, string rel, bool newWindow)
        {
        }

        void IBlogPostHtmlEditor.Focus()
        {
            FocusBody();
        }

        public virtual void FocusTitle()
        {
            _webView.Focus();
        }

        public virtual void FocusBody()
        {
            _webView.Focus();
        }

        public virtual bool DocumentHasFocus()
        {
            return ContainsFocus;
        }

        public virtual void UpdateEditingContext()
        {
        }

        public virtual void InsertExtendedEntryBreak()
        {
        }

        public virtual void InsertHorizontalLine(bool plainText)
        {
        }

        public virtual void InsertClearBreak()
        {
        }

        public virtual void ChangeSelection(SelectionPosition position)
        {
        }

        public virtual bool IsDirty
        {
            get { return _isDirty; }
            set { _isDirty = value; }
        }

        public event EventHandler IsDirtyEvent;

        public virtual bool SuspendAutoSave
        {
            get { return false; }
        }

        public virtual bool FullyEditableRegionActive { get; set; }

        public event EventHandler TitleChanged;

        public event EventHandler EditableRegionFocusChanged;

        public virtual void ViewSource()
        {
        }

        public virtual void ClearFormatting()
        {
        }

        public virtual bool CanApplyFormatting(CommandId? commandId)
        {
            return false;
        }

        public virtual string SelectionFontFamily
        {
            get { return String.Empty; }
        }

        public virtual void ApplyFontFamily(string fontFamily)
        {
        }

        public virtual float SelectionFontSize
        {
            get { return 0; }
        }

        public virtual void ApplyFontSize(float fontSize)
        {
        }

        public virtual int SelectionForeColor
        {
            get { return 0; }
        }

        public virtual void ApplyFontForeColor(int color)
        {
        }

        public virtual int SelectionBackColor
        {
            get { return 0; }
        }

        public virtual void ApplyFontBackColor(int? color)
        {
        }

        public virtual string SelectionStyleName
        {
            get { return null; }
        }

        public virtual void ApplyHtmlFormattingStyle(IHtmlFormattingStyle style)
        {
        }

        public virtual bool SelectionBold
        {
            get { return false; }
        }

        public virtual void ApplyBold()
        {
        }

        public virtual bool SelectionItalic
        {
            get { return false; }
        }

        public virtual void ApplyItalic()
        {
        }

        public virtual bool SelectionUnderlined
        {
            get { return false; }
        }

        public virtual void ApplyUnderline()
        {
        }

        public virtual bool SelectionStrikethrough
        {
            get { return false; }
        }

        public virtual void ApplyStrikethrough()
        {
        }

        public virtual bool SelectionSuperscript
        {
            get { return false; }
        }

        public virtual void ApplySuperscript()
        {
        }

        public virtual bool SelectionSubscript
        {
            get { return false; }
        }

        public virtual void ApplySubscript()
        {
        }

        public virtual bool SelectionIsLTR
        {
            get { return false; }
        }

        public virtual void InsertLTRTextBlock()
        {
        }

        public virtual bool SelectionIsRTL
        {
            get { return false; }
        }

        public virtual void InsertRTLTextBlock()
        {
        }

        public virtual EditorTextAlignment GetSelectionAlignment()
        {
            return EditorTextAlignment.None;
        }

        public virtual void ApplyAlignment(EditorTextAlignment alignment)
        {
        }

        public virtual bool SelectionBulleted
        {
            get { return false; }
        }

        public virtual void ApplyBullets()
        {
        }

        public virtual bool SelectionNumbered
        {
            get { return false; }
        }

        public virtual void ApplyNumbers()
        {
        }

        public virtual bool CanIndent
        {
            get { return false; }
        }

        public virtual void ApplyIndent()
        {
        }

        public virtual bool CanOutdent
        {
            get { return false; }
        }

        public virtual void ApplyOutdent()
        {
        }

        public virtual void ApplyBlockquote()
        {
        }

        public virtual bool SelectionBlockquoted
        {
            get { return false; }
        }

        public virtual bool CanInsertLink
        {
            get { return false; }
        }

        public virtual void InsertLink()
        {
        }

        public virtual bool CanRemoveLink
        {
            get { return false; }
        }

        public virtual void RemoveLink()
        {
        }

        public virtual void OpenLink()
        {
        }

        public virtual void AddToGlossary()
        {
        }

        public virtual bool CanPasteSpecial
        {
            get { return false; }
        }

        public virtual bool AllowPasteSpecial
        {
            get { return false; }
        }

        public virtual void PasteSpecial()
        {
        }

        public virtual bool CanFind
        {
            get { return false; }
        }

        public virtual void Find()
        {
        }

        public virtual bool CanPrint
        {
            get { return false; }
        }

        public virtual void Print()
        {
        }

        public virtual void PrintPreview()
        {
        }

        public virtual LinkInfo DiscoverCurrentLink()
        {
            return new LinkInfo(null, null, null, null, false);
        }

        public virtual bool CheckSpelling()
        {
            return true;
        }

        public virtual CommandManager CommandManager
        {
            get { return _commandManager; }
        }

        public virtual bool HasFocus
        {
            get { return ContainsFocus; }
        }

        public virtual bool CanUndo
        {
            get { return false; }
        }

        public virtual void Undo()
        {
        }

        public virtual bool CanRedo
        {
            get { return false; }
        }

        public virtual void Redo()
        {
        }

        public virtual bool CanCut
        {
            get { return false; }
        }

        public virtual void Cut()
        {
        }

        public virtual bool CanCopy
        {
            get { return false; }
        }

        public virtual void Copy()
        {
        }

        public virtual bool CanPaste
        {
            get { return false; }
        }

        public virtual void Paste()
        {
        }

        public virtual bool CanClear
        {
            get { return false; }
        }

        public virtual void Clear()
        {
        }

        public virtual void SelectAll()
        {
        }

        public virtual void InsertEuroSymbol()
        {
        }

        public virtual bool ReadOnly
        {
            get { return true; }
        }

        public event EventHandler CommandStateChanged;

        public event EventHandler AggressiveCommandStateChanged
        {
            add { }
            remove { }
        }
    }
}
