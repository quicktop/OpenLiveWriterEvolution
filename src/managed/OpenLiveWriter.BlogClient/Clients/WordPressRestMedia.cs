// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.BlogClient.Clients
{
    public partial class WordPressRestClient : WordPressClient
    {
        private static readonly object[] MediaUploadLocks = Enumerable.Range(0, 32).Select(i => new object()).ToArray();

        public WordPressMediaPage GetMediaPage(string search, int page, int pageSize)
        {
            if (page < 1)
                throw new ArgumentOutOfRangeException(nameof(page));
            if (pageSize < 1 || pageSize > 99)
                throw new ArgumentOutOfRangeException(nameof(pageSize));

            // Request one extra row to detect the last page with the transport's JSON-only response.
            string route = string.Format(CultureInfo.InvariantCulture,
                "media?media_type=image&orderby=id&order=desc&offset={0}&per_page={1}",
                (page - 1L) * pageSize, pageSize + 1);
            if (!string.IsNullOrWhiteSpace(search))
                route += "&search=" + Uri.EscapeDataString(search.Trim());

            JArray items = ReadMediaCollection(RestRequest("GET", route));
            var media = new List<WordPressMediaItem>();
            foreach (JToken item in items.Take(pageSize))
            {
                WordPressMediaItem attachment = ReadMediaItem(item as JObject);
                if (attachment != null)
                    media.Add(attachment);
            }
            return new WordPressMediaPage(media.AsReadOnly(), items.Count > pageSize);
        }

        public WordPressMediaItem UploadMedia(string filePath)
        {
            return UploadMedia(filePath, null);
        }

        private WordPressMediaItem UploadMedia(string filePath, string preferredFileName)
        {
            if (string.IsNullOrWhiteSpace(filePath))
                throw new ArgumentException("An upload path is required.", nameof(filePath));

            filePath = Path.GetFullPath(filePath);
            string fileName = string.IsNullOrWhiteSpace(preferredFileName) ? Path.GetFileName(filePath) : preferredFileName;
            string mimeType = GetMediaMimeType(fileName);

            // Keep the file readable and unchanged from fingerprinting through upload.
            using (var file = File.Open(filePath, FileMode.Open, FileAccess.Read, FileShare.Read))
            {
                string slug = GetMediaUploadSlug(file, fileName);
                uint lockKey = unchecked((uint)((RestSiteKey ?? string.Empty) + "|" + slug).GetHashCode());
                lock (MediaUploadLocks[lockKey % (uint)MediaUploadLocks.Length])
                {
                    // WordPress stores the slug with the attachment. Reconcile before every POST,
                    // including when Writer restarts after a response was lost.
                    string route = "media?slug=" + slug;
                    JArray matches = ReadMediaCollection(RestRequest("GET", route));
                    if (matches.Count > 0)
                    {
                        var entry = matches.OfType<JObject>().FirstOrDefault(item =>
                            string.Equals(ReadMediaString(item["slug"]), slug, StringComparison.Ordinal));
                        WordPressMediaItem existing = ReadMediaItem(entry);
                        if (existing == null)
                            throw InvalidMediaResponse("WordPress returned an unusable attachment for this upload.");
                        return existing;
                    }

                    WordPressMediaItem uploaded = ReadMediaItem(RestUpload(route, filePath, mimeType) as JObject);
                    if (uploaded == null)
                        throw InvalidMediaResponse("WordPress did not return a usable attachment ID and source URL.");
                    return uploaded;
                }
            }
        }

        public override string DoBeforePublishUploadWork(IFileUploadContext uploadContext)
        {
            if (uploadContext == null)
                throw new ArgumentNullException(nameof(uploadContext));

            WordPressMediaItem attachment = UploadMedia(uploadContext.GetContentsLocalFilePath(), uploadContext.PreferredFileName);
            uploadContext.Settings?.SetInt("WordPressRestMediaId", attachment.Id);
            return attachment.SourceUrl.AbsoluteUri;
        }

        internal static string GetMediaMimeType(string fileName)
        {
            string extension = Path.GetExtension(fileName).ToLowerInvariant();
            switch (extension)
            {
                case ".avif": return "image/avif";
                case ".heic": return "image/heic";
                case ".heif": return "image/heif";
                case ".webp": return "image/webp";
                default: return MimeHelper.GetContentType(extension, MimeHelper.APP_OCTET_STREAM);
            }
        }

        private static string GetMediaUploadSlug(Stream file, string fileName)
        {
            using (SHA256 sha256 = SHA256.Create())
            {
                byte[] contentHash = sha256.ComputeHash(file);
                string fingerprint = Convert.ToBase64String(contentHash) + ":" + fileName.ToUpperInvariant();
                byte[] digest = sha256.ComputeHash(Encoding.UTF8.GetBytes(fingerprint));
                return "olw-" + BitConverter.ToString(digest).Replace("-", string.Empty).ToLowerInvariant();
            }
        }

        private static JArray ReadMediaCollection(JToken response)
        {
            var collection = response as JArray;
            if (collection == null)
                throw InvalidMediaResponse("WordPress did not return a media collection.");
            return collection;
        }

        private static BlogClientInvalidServerResponseException InvalidMediaResponse(string message)
        {
            return new BlogClientInvalidServerResponseException("wp/v2/media", message, string.Empty);
        }

        private static WordPressMediaItem ReadMediaItem(JObject item)
        {
            JToken idValue = item?["id"];
            if (idValue?.Type != JTokenType.Integer || !int.TryParse(idValue.ToString(), NumberStyles.None,
                CultureInfo.InvariantCulture, out int id) || id < 1)
                return null;

            Uri source = ReadMediaUrl(ReadMediaString(item["source_url"]));
            if (source == null)
                return null;

            var title = item["title"] as JObject;
            var details = item["media_details"] as JObject;
            var sizes = details?["sizes"] as JObject;
            var medium = sizes?["medium"] as JObject;
            var thumbnail = sizes?["thumbnail"] as JObject;
            Uri preview = ReadMediaUrl(ReadMediaString(medium?["source_url"]))
                ?? ReadMediaUrl(ReadMediaString(thumbnail?["source_url"]));
            string mimeType = ReadMediaString(item["mime_type"]);
            bool isImage = string.Equals(ReadMediaString(item["media_type"]), "image", StringComparison.Ordinal)
                || mimeType.StartsWith("image/", StringComparison.OrdinalIgnoreCase);
            return new WordPressMediaItem(id, source, preview ?? source, WebUtility.HtmlDecode(ReadMediaString(title?["rendered"])),
                ReadMediaString(item["alt_text"]), isImage);
        }

        private static string ReadMediaString(JToken token)
        {
            return token?.Type == JTokenType.String ? (string)token : string.Empty;
        }

        private static Uri ReadMediaUrl(string value)
        {
            if (Uri.TryCreate(value, UriKind.Absolute, out Uri uri) && string.IsNullOrEmpty(uri.UserInfo)
                && (uri.Scheme == Uri.UriSchemeHttp || uri.Scheme == Uri.UriSchemeHttps))
                return uri;
            return null;
        }
    }

    public sealed class WordPressMediaPage
    {
        internal WordPressMediaPage(IReadOnlyList<WordPressMediaItem> items, bool hasNextPage)
        {
            Items = items;
            HasNextPage = hasNextPage;
        }

        public IReadOnlyList<WordPressMediaItem> Items { get; }
        public bool HasNextPage { get; }
    }

    public sealed class WordPressMediaItem
    {
        internal WordPressMediaItem(int id, Uri sourceUrl, Uri previewUrl, string title, string altText, bool isImage)
        {
            Id = id;
            SourceUrl = sourceUrl;
            PreviewUrl = previewUrl;
            Title = title;
            AltText = altText;
            IsImage = isImage;
        }

        public int Id { get; }
        public Uri SourceUrl { get; }
        public Uri PreviewUrl { get; }
        public string Title { get; }
        public string AltText { get; }
        public bool IsImage { get; }

        public string ToImageHtml()
        {
            if (!IsImage)
                throw new InvalidOperationException("The attachment is not an image.");

            return "<img src=\"" + WebUtility.HtmlEncode(SourceUrl.AbsoluteUri)
                + "\" alt=\"" + WebUtility.HtmlEncode(AltText) + "\" />";
        }
    }
}
