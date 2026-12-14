// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using Newtonsoft.Json;
using OpenLiveWriter.Api;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.Localization;

namespace OpenLiveWriter.PostEditor.PostHtmlEditing
{
    internal sealed class WebViewPictureState
    {
        public int Generation { get; set; }
        public int Id { get; set; }
        public int Width { get; set; }
        public int Height { get; set; }
        public int NaturalWidth { get; set; }
        public int NaturalHeight { get; set; }
        public bool Locked { get; set; }
        public Alignment Alignment { get; set; }
        public int MarginLeft { get; set; }
        public int MarginTop { get; set; }
        public int MarginRight { get; set; }
        public int MarginBottom { get; set; }
        public string Source { get; set; }
        public string Alt { get; set; }
        public string Title { get; set; }
        public bool CanEditLink { get; set; }
        public string Href { get; set; }
        public string LinkTitle { get; set; }
        public string Target { get; set; }
        public string Rel { get; set; }
    }

    internal sealed partial class BlogPostWebViewEditorControl
    {
        private const string PictureStatePrefix = "pictureState:";
        private const string PictureToolPrefix = "pictureTool:";
        // Only classic tools listed here can be opened from the WebView2 editor.
        private static readonly Dictionary<string, CommandId> ClassicPictureTools = new Dictionary<string, CommandId>
        {
            { "watermark", CommandId.Watermark }
        };
        private WebViewPictureState _pictureState;
        private string _classicToolPath;
        private bool _classicToolSupported;

        internal event EventHandler PictureStateChanged;

        // Raised with the original picture source, its occurrence and the classic tool to open.
        internal event Action<string, int, CommandId> PictureToolRequested;

        internal WebViewPictureState PictureState => BodyActive && Visible ? _pictureState : null;

        private bool ReceivePictureState(string message)
        {
            if (!message.StartsWith(PictureStatePrefix, StringComparison.Ordinal)) return false;
            try
            {
                var state = JsonConvert.DeserializeObject<WebViewPictureState>(message.Substring(PictureStatePrefix.Length));
                if (state != null && state.Generation == _generation && Visible)
                {
                    if (state.Id > 0 && BodyActive)
                    {
                        _pictureState = state;
                        PictureStateChanged?.Invoke(this, EventArgs.Empty);
                    }
                    else
                        ClearPictureState();
                }
            }
            catch (JsonException ex) { Trace.WriteLine(ex); }
            return true;
        }

        private bool ReceivePictureTool(string message)
        {
            if (!message.StartsWith(PictureToolPrefix, StringComparison.Ordinal)) return false;
            string source;
            int occurrence;
            CommandId command;
            if (Visible && TryParsePictureTool(message, _generation, out source, out occurrence, out command))
            {
                int generation = _generation;
                BeginInvoke(new Action(() =>
                {
                    if (generation == _generation && Visible && !_failed)
                        PictureToolRequested?.Invoke(source, occurrence, command);
                }));
            }
            return true;
        }

        internal static bool TryParsePictureTool(string message, int generation, out string source, out int occurrence, out CommandId command)
        {
            source = null;
            occurrence = -1;
            command = default(CommandId);
            if (message == null || !message.StartsWith(PictureToolPrefix, StringComparison.Ordinal)) return false;
            // pictureTool:<generation>:<tool>:<occurrence>:<source>; the source may contain colons.
            string[] parts = message.Substring(PictureToolPrefix.Length).Split(new[] { ':' }, 4);
            int messageGeneration;
            if (parts.Length != 4 || !int.TryParse(parts[0], out messageGeneration) || messageGeneration != generation ||
                !ClassicPictureTools.TryGetValue(parts[1], out command) ||
                !int.TryParse(parts[2], out occurrence) || occurrence < 0 || parts[3].Length == 0)
            {
                occurrence = -1;
                return false;
            }
            source = parts[3];
            return true;
        }

        internal void RequestClassicPictureTool(WebViewPictureState selection, CommandId command)
        {
            foreach (var tool in ClassicPictureTools)
                if (tool.Value == command)
                {
                    SendPictureCommand(selection, "classic", tool.Key);
                    return;
                }
        }

        // The classic tools edit the attached source file, so only attachments that the
        // classic editor treats as editable embedded images qualify.
        internal bool CanUseClassicPictureTool(WebViewPictureState picture)
        {
            Uri uri;
            if (picture == null || _images == null || !Uri.TryCreate(picture.Source, UriKind.Absolute, out uri) || !uri.IsFile)
                return false;
            var image = BlogPostImageDataList.LookupImageDataByInlineUri(_images, uri);
            var source = image?.ImageSourceFile?.SupportingFile?.FileUri;
            if (source == null || !source.IsFile) return false;
            string path = source.LocalPath;
            if (path == _classicToolPath) return _classicToolSupported;

            bool supported;
            try { supported = File.Exists(path) && !ImageHelper2.IsAnimated(path) && !ImageHelper2.IsMetafile(path); }
            catch (Exception ex) { Trace.WriteLine(ex); supported = false; }
            _classicToolPath = path;
            _classicToolSupported = supported;
            return supported;
        }

        private void ClearPictureState()
        {
            if (_pictureState == null) return;
            _pictureState = null;
            PictureStateChanged?.Invoke(this, EventArgs.Empty);
        }

        internal void SendPictureCommand(WebViewPictureState selection, string operation, object argument = null)
        {
            var current = PictureState;
            if (current == null || current.Generation != selection.Generation || current.Id != selection.Id) return;
            SendCommand("picture", new { id = selection.Id, operation, argument });
        }

        internal string GetPictureLinkSource(WebViewPictureState picture)
        {
            Uri uri;
            if (!Uri.TryCreate(picture.Source, UriKind.Absolute, out uri)) return null;
            if (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps) return picture.Source;
            if (!uri.IsFile || _images == null) return null;

            var image = BlogPostImageDataList.LookupImageDataByInlineUri(_images, uri);
            if (image == null) return null;
            var source = image.ImageSourceFile?.SupportingFile;
            return source != null && source.Embedded ? source.FileUri.AbsoluteUri : picture.Source;
        }
    }
}
