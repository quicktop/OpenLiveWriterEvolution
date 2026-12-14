// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Diagnostics;
using Newtonsoft.Json;
using OpenLiveWriter.Api;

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
        private WebViewPictureState _pictureState;

        internal event EventHandler PictureStateChanged;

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
