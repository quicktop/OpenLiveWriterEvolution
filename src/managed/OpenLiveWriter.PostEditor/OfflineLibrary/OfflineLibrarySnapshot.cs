// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.PostEditor
{
    internal static class OfflineLibrarySnapshot
    {
        internal static string Serialize(BlogPost post)
        {
            var data = new JObject
            {
                ["id"] = post.Id,
                ["isPage"] = post.IsPage,
                ["title"] = post.Title,
                ["main"] = post.MainContents,
                ["extended"] = post.ExtendedContents,
                ["link"] = post.Permalink,
                ["date"] = post.DatePublished,
                ["dateOverride"] = post.DatePublishedOverride,
                ["slug"] = post.Slug,
                ["excerpt"] = post.Excerpt,
                ["keywords"] = post.Keywords,
                ["password"] = post.Password,
                ["commentPolicy"] = (int)post.CommentPolicy,
                ["trackbackPolicy"] = (int)post.TrackbackPolicy,
                ["author"] = WriteNamedField(post.Author),
                ["parent"] = WriteNamedField(post.PageParent),
                ["pageOrder"] = post.PageOrder,
                ["categories"] = WriteCategories(post.Categories),
                ["newCategories"] = WriteCategories(post.NewCategories),
                ["pendingPings"] = new JArray(post.PingUrlsPending),
                ["sentPings"] = new JArray(post.PingUrlsSent),
                ["featuredMediaId"] = post.RestFeaturedMediaId,
                ["meta"] = post.RestMetaJson,
                ["metaChanges"] = post.RestMetaChangesJson,
                ["signature"] = post.ContentsVersionSignature,
                ["etag"] = post.ETag
            };
            return data.ToString(Formatting.None);
        }

        internal static BlogPost Deserialize(string payload)
        {
            JObject data = JObject.Parse(payload);
            var post = new BlogPost
            {
                Id = ReadText(data, "id"),
                IsPage = data.Value<bool>("isPage"),
                Title = ReadText(data, "title"),
                Permalink = ReadText(data, "link"),
                DatePublished = data.Value<DateTime>("date"),
                DatePublishedOverride = data.Value<DateTime>("dateOverride"),
                Slug = ReadText(data, "slug"),
                Excerpt = ReadText(data, "excerpt"),
                Keywords = ReadText(data, "keywords"),
                Password = ReadText(data, "password"),
                CommentPolicy = (BlogCommentPolicy)data.Value<int>("commentPolicy"),
                TrackbackPolicy = (BlogTrackbackPolicy)data.Value<int>("trackbackPolicy"),
                Author = ReadNamedField(data["author"]),
                PageParent = ReadNamedField(data["parent"]),
                PageOrder = ReadText(data, "pageOrder"),
                Categories = ReadCategories(data, "categories"),
                NewCategories = ReadCategories(data, "newCategories"),
                PingUrlsPending = data["pendingPings"].Values<string>().ToArray(),
                PingUrlsSent = data["sentPings"].Values<string>().ToArray(),
                RestFeaturedMediaId = data.Value<int?>("featuredMediaId"),
                RestMetaJson = data.Value<string>("meta"),
                RestMetaChangesJson = data.Value<string>("metaChanges"),
                ContentsVersionSignature = ReadText(data, "signature"),
                ETag = ReadText(data, "etag")
            };
            post.SetContents(ReadText(data, "main"), ReadText(data, "extended"));
            return post;
        }

        private static JToken WriteNamedField(PostIdAndNameField field)
        {
            return field == null
                ? (JToken)JValue.CreateNull()
                : new JObject { ["id"] = field.Id, ["name"] = field.Name };
        }

        private static PostIdAndNameField ReadNamedField(JToken field)
        {
            return field == null || field.Type == JTokenType.Null
                ? PostIdAndNameField.Empty
                : new PostIdAndNameField(ReadText(field, "id"), ReadText(field, "name"));
        }

        private static JArray WriteCategories(BlogPostCategory[] categories)
        {
            return new JArray(categories.Where(category => category != null).Select(category =>
                new JObject { ["id"] = category.Id, ["name"] = category.Name, ["parent"] = category.Parent }));
        }

        private static BlogPostCategory[] ReadCategories(JObject data, string key)
        {
            return data[key].Select(category => new BlogPostCategory(ReadText(category, "id"),
                ReadText(category, "name"), ReadText(category, "parent"))).ToArray();
        }

        private static string ReadText(JToken token, string key)
        {
            return token.Value<string>(key) ?? string.Empty;
        }
    }
}
