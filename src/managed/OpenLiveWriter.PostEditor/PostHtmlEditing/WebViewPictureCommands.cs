// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Diagnostics;
using System.Drawing;
using System.Runtime.InteropServices;
using System.Windows.Forms;
using mshtml;
using OpenLiveWriter.Api;
using OpenLiveWriter.ApplicationFramework;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.HtmlEditor.Linking;
using OpenLiveWriter.Localization;
using OpenLiveWriter.PostEditor.PostHtmlEditing.ImageEditing;
using OpenLiveWriter.PostEditor.PostHtmlEditing.ImageEditing.Decorators;

namespace OpenLiveWriter.PostEditor.PostHtmlEditing
{
    public partial class PictureEditingManager
    {
        private BlogPostWebViewEditorControl _webPictureEditor;
        private WebViewPictureState _displayedWebPicture;
        private bool _updatingWebPictureCommands;
        private Timer _classicToolTimer;
        private const int ClassicToolTimeoutMs = 15000;

        internal void SetWebViewPictureEditor(BlogPostWebViewEditorControl editor)
        {
            if (editor == null && _webPictureEditor == null) return;
            _webPictureEditor = editor;
            RefreshWebPictureCommands();
        }

        private void RefreshWebPictureCommands()
        {
            var picture = _webPictureEditor?.PictureState;
            if (picture == null && _displayedWebPicture == null) return;

            _commandManager.BeginUpdate();
            _updatingWebPictureCommands = true;
            try
            {
                bool selected = picture != null;
                bool canSetSize = selected && picture.NaturalWidth > 0 && picture.NaturalHeight > 0;
                bool canEditLink = selected && picture.CanEditLink;
                var linkTarget = GetLinkTarget(picture);

                _imageCropCommand.Enabled = false;
                _imageWidthCommand.Enabled = selected;
                _imageHeightCommand.Enabled = selected;
                _aspectRatioLockedCommand.Enabled = selected;
                _imageCustomSizeDropdown.Enabled = canSetSize;
                _customSizeDefaultsCommand.Enabled = canSetSize;
                _imageRotateCWCommand.Enabled = false;
                _imageRotateCCWCommand.Enabled = false;
                _imageTiltCommand.Enabled = false;
                ResetStylesChunkCommands(false, false);
                ResetSettingsChunkCommands(false, false);
                // Watermark has no WebView2 implementation. It opens the classic tool on the same picture.
                _imageWatermarkCommand.Enabled = selected && _webPictureEditor.CanUseClassicPictureTool(picture);

                _imageLinkTargetDropdown.Enabled = canEditLink;
                _imageLinkToSourceCommand.Enabled = canEditLink && _webPictureEditor.GetPictureLinkSource(picture) != null;
                _imageLinkOptionsCommand.Enabled = canEditLink && linkTarget != LinkTargetType.NONE;
                _imageAltTextCommand.Enabled = selected;

                if (selected)
                {
                    HookAlignmentMarginCommands();
                    _imageWidthCommand.Value = Math.Max(_imageWidthCommand.MinValue, Math.Min(_imageWidthCommand.MaxValue, picture.Width));
                    _imageHeightCommand.Value = Math.Max(_imageHeightCommand.MinValue, Math.Min(_imageHeightCommand.MaxValue, picture.Height));
                    _aspectRatioLockedCommand.Latched = picture.Locked;
                    var sizeName = GetWebPictureSizeName(picture);
                    if (_displayedWebPicture == null || GetWebPictureSizeName(_displayedWebPicture) != sizeName)
                        _imageCustomSizeDropdown.SelectTag(sizeName);
                    if (_displayedWebPicture == null || GetLinkTarget(_displayedWebPicture) != linkTarget)
                        _imageLinkTargetDropdown.SelectTag(linkTarget);
                    _alignmentCommand.SetSelectedItem(picture.Alignment);
                    _marginCommand.Value = new Padding(picture.MarginLeft, picture.MarginTop, picture.MarginRight, picture.MarginBottom);
                }
                else
                    UnhookAlignmentMarginCommands();

                _displayedWebPicture = picture;
            }
            finally
            {
                _updatingWebPictureCommands = false;
                _commandManager.EndUpdate();
            }
        }

        private LinkTargetType GetLinkTarget(WebViewPictureState picture)
        {
            if (String.IsNullOrEmpty(picture?.Href)) return LinkTargetType.NONE;
            return picture.Href == picture.Source || picture.Href == _webPictureEditor?.GetPictureLinkSource(picture)
                ? LinkTargetType.IMAGE : LinkTargetType.URL;
        }

        private static Size ScaleWebPicture(WebViewPictureState picture, ImageSizeName sizeName)
        {
            return ImageUtils.ScaleImageSizeName(sizeName, new Size(picture.NaturalWidth, picture.NaturalHeight), RotateFlipType.RotateNoneFlipNone);
        }

        private static ImageSizeName GetWebPictureSizeName(WebViewPictureState picture)
        {
            if (picture.NaturalWidth < 1 || picture.NaturalHeight < 1) return ImageSizeName.Custom;
            var size = new Size(picture.Width, picture.Height);
            foreach (var name in new[] { ImageSizeName.Full, ImageSizeName.Large, ImageSizeName.Medium, ImageSizeName.Small })
                if (size == ScaleWebPicture(picture, name)) return name;
            return ImageSizeName.Custom;
        }

        private bool DispatchWebPicture(string operation, object argument = null)
        {
            if (_webPictureEditor == null) return false;
            var picture = _webPictureEditor.PictureState;
            if (picture != null && !_updatingWebPictureCommands)
                _webPictureEditor.SendPictureCommand(picture, operation, argument);
            return true;
        }

        private void SetWebPictureSize(ImageSizeName sizeName)
        {
            var picture = _webPictureEditor.PictureState;
            if (picture == null || picture.NaturalWidth < 1 || picture.NaturalHeight < 1 || sizeName == ImageSizeName.Custom) return;
            var size = ScaleWebPicture(picture, sizeName);
            _webPictureEditor.SendPictureCommand(picture, "size", new { width = size.Width, height = size.Height });
        }

        private void EditWebPictureSizeDefaults()
        {
            var picture = _webPictureEditor.PictureState;
            if (picture == null) return;
            var sizeName = GetWebPictureSizeName(picture);
            using (var dialog = new EditImageSizesDialog())
            {
                if (dialog.ShowDialog(_editorContext.MainFrameWindow) == DialogResult.OK &&
                    ReferenceEquals(picture, _webPictureEditor?.PictureState))
                    SetWebPictureSize(sizeName);
            }
        }

        private void OpenWebPictureInClassicTool(CommandId command)
        {
            var editor = _webPictureEditor;
            var picture = editor?.PictureState;
            if (picture != null && editor.CanUseClassicPictureTool(picture))
                editor.RequestClassicPictureTool(picture, command);
        }

        private Command GetClassicPictureTool(CommandId command)
        {
            return command == CommandId.Watermark ? _imageWatermarkCommand : null;
        }

        /// <summary>
        /// Runs a classic picture tool after the WebView2 editor handed the post to the classic editor.
        /// Waits until the document has loaded, the requested picture is selected and its image data is ready.
        /// </summary>
        internal void ExecuteWhenClassicPictureReady(CommandId command, string source)
        {
            CancelClassicPictureTool();
            if (GetClassicPictureTool(command) == null || String.IsNullOrEmpty(source)) return;

            int remaining = ClassicToolTimeoutMs;
            var timer = new Timer { Interval = 100 };
            _classicToolTimer = timer;
            timer.Tick += delegate
            {
                if (!ReferenceEquals(_classicToolTimer, timer)) return;
                remaining -= timer.Interval;
                if (_webPictureEditor != null || remaining <= 0)
                {
                    CancelClassicPictureTool();
                    if (_webPictureEditor == null && remaining <= 0)
                        MessageBox.Show(System.Globalization.CultureInfo.CurrentUICulture.TwoLetterISOLanguageName == "zh"
                            ? "圖片工具未能在 15 秒內就緒。請重新選取圖片後再試。"
                            : "Picture tools did not load within 15 seconds. Select the picture and try again.",
                            Application.ProductName, MessageBoxButtons.OK, MessageBoxIcon.Warning);
                    return;
                }
                var tool = GetClassicPictureTool(command);
                if (!tool.Enabled || !IsClassicPictureReady(source)) return;
                CancelClassicPictureTool();
                tool.PerformExecute();
            };
            timer.Start();
        }

        private void CancelClassicPictureTool()
        {
            var timer = _classicToolTimer;
            _classicToolTimer = null;
            if (timer == null) return;
            timer.Stop();
            timer.Dispose();
        }

        private bool IsClassicPictureReady(string source)
        {
            try
            {
                var info = ImagePropertiesInfo;
                var selected = SelectedImage as IHTMLElement;
                return info != null && info.IsEditableEmbeddedImage() && selected != null &&
                    IsSamePictureSource(selected.getAttribute("src", 2) as string, source) &&
                    (info.ImgElement == null || IsSamePictureSource(info.ImgElement.getAttribute("src", 2) as string, source));
            }
            catch (Exception ex) when (ex is COMException || ex is InvalidCastException ||
                ex is NullReferenceException || ex is ObjectDisposedException)
            {
                // MSHTML can replace the element while it initializes the picture, or the editor can close.
                Trace.WriteLine(ex);
                return false;
            }
        }

        internal static bool IsSamePictureSource(string candidate, string requested)
        {
            if (String.IsNullOrEmpty(candidate) || String.IsNullOrEmpty(requested)) return false;
            if (String.Equals(candidate, requested, StringComparison.Ordinal)) return true;
            Uri left, right;
            return Uri.TryCreate(candidate, UriKind.Absolute, out left) &&
                Uri.TryCreate(requested, UriKind.Absolute, out right) && left.Equals(right) &&
                left.Fragment == right.Fragment;
        }

        private void EditWebPictureAltText()
        {
            var editor = _webPictureEditor;
            var picture = editor.PictureState;
            if (picture == null) return;
            using (var control = new HtmlAltTextEditor(picture.Source, new Size(picture.Width, picture.Height), picture.Alt, picture.Title))
            using (var dialog = new ImageDecoratorEditorForm { ImageDecoratorEditor = control })
            {
                if (dialog.ShowDialog(_editorContext.MainFrameWindow) == DialogResult.OK)
                    editor.SendPictureCommand(picture, "alt", new { alt = control.AltTextValue, title = control.TitleValue });
            }
        }

        private void SetWebPictureLink(LinkTargetType type)
        {
            var editor = _webPictureEditor;
            var picture = editor.PictureState;
            if (picture == null || !picture.CanEditLink) return;
            if (type == LinkTargetType.NONE)
                editor.SendPictureCommand(picture, "link");
            else if (type == LinkTargetType.IMAGE)
            {
                string href = editor.GetPictureLinkSource(picture);
                if (href != null)
                    editor.SendPictureCommand(picture, "link", new { href, title = picture.LinkTitle, target = picture.Target, rel = picture.Rel });
            }
            else if (type == LinkTargetType.URL)
                EditWebPictureLink();
        }

        private void EditWebPictureLink()
        {
            var editor = _webPictureEditor;
            var picture = editor.PictureState;
            if (picture == null || !picture.CanEditLink) return;
            using (var dialog = new HyperlinkForm(_commandManager, GlobalEditorOptions.SupportsFeature(ContentEditorFeature.ShowAllLinkOptions)))
            {
                dialog.ContainsImage = true;
                dialog.EditStyle = !String.IsNullOrEmpty(picture.Href);
                if (!String.IsNullOrEmpty(picture.Href)) dialog.Hyperlink = picture.Href;
                dialog.LinkTitle = picture.LinkTitle;
                dialog.Rel = picture.Rel;
                bool newWindow = String.Equals(picture.Target, "_blank", StringComparison.OrdinalIgnoreCase);
                dialog.NewWindow = newWindow;
                if (dialog.ShowDialog(_editorContext.MainFrameWindow) == DialogResult.OK)
                {
                    string target = dialog.NewWindow ? "_blank" : (newWindow ? "" : picture.Target);
                    var href = dialog.Hyperlink;
                    if (Uri.IsWellFormedUriString(href, UriKind.RelativeOrAbsolute) &&
                        !href.StartsWith("javascript:", StringComparison.OrdinalIgnoreCase) &&
                        !href.StartsWith("vbscript:", StringComparison.OrdinalIgnoreCase) &&
                        !href.StartsWith("data:", StringComparison.OrdinalIgnoreCase))
                    {
                        editor.SendPictureCommand(picture, "link", new { href, title = dialog.LinkTitle, target, rel = dialog.Rel });
                        return;
                    }
                }
                if (_webPictureEditor == editor)
                    _imageLinkTargetDropdown.SelectTag(GetLinkTarget(editor.PictureState));
            }
        }
    }
}
