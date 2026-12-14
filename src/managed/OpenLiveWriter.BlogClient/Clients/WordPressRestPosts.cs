// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web;
using System.Xml;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.BlogClient.Clients
{
    public partial class WordPressRestClient
    {
        private const string RestEditQuery = "context=edit&status=any";
        private const string RestViewQuery = "context=view";

        // Retain ambiguous creates for this process, including when the editor clones a post for retry.
        private static readonly HashSet<string> PendingRestCreates = new HashSet<string>(StringComparer.Ordinal);

        public override BlogPost[] GetRecentPosts(string blogId, int maxPosts, bool includeCategories, DateTime? now)
        {
            if (maxPosts <= 0)
                return Array.Empty<BlogPost>();

            JObject[] items = ReadRestPosts("posts", maxPosts, out bool editable, now);
            return MapRestPosts(items, false, includeCategories, editable);
        }

        public override BlogPost[] GetPages(string blogId, int maxPages)
        {
            if (maxPages <= 0)
                return Array.Empty<BlogPost>();

            JObject[] items = ReadRestPosts("pages", maxPages, out bool editable);
            return MapRestPosts(items, true, false, editable);
        }

        public override PageInfo[] GetPageList(string blogId)
        {
            return ReadRestPosts("pages", int.MaxValue, out _).Select(page => new PageInfo(
                RestNumber(ReadRestId(page)), RestDisplayField(page, "title"), ReadRestDate(page["date_gmt"]),
                RestOptionalParent(page))).ToArray();
        }

        public BlogPost[] FetchRestPage(int page)
        {
            if (page < 1)
                throw new ArgumentOutOfRangeException(nameof(page));

            JArray items;
            bool editable = true;
            try
            {
                items = ReadRestCollectionPage("posts", RestEditQuery, page, 50);
            }
            catch (BlogClientAuthenticationException)
            {
                items = ReadRestCollectionPage("posts", RestViewQuery, page, 50);
                editable = false;
            }
            return MapRestPosts(items.Select(item => RequireRestObject(item, "posts")).ToArray(), false, true, editable);
        }

        /// <summary>
        /// Reads one page for the offline library through <paramref name="reader"/> (olw_wordpress.dll), or through
        /// the C# transport when it is null. Both paths read the same routes, and the posts are mapped here, so the
        /// revision (ETag) used for conflict checks is identical. Read-only: no request writes to WordPress.
        /// 透過 Rust 讀取器（為 null 時改用 C#）讀取一頁；映射與版本計算共用，衝突控制不變。僅讀取。
        /// </summary>
        public BlogPost[] FetchRestPage(int page, RustWordPressReader reader, CancellationToken cancel)
        {
            bool? ignored;
            return FetchRestPage(page, reader, cancel, out ignored);
        }

        public BlogPost[] FetchRestPage(int page, RustWordPressReader reader, CancellationToken cancel, out bool? hasMore)
        {
            hasMore = null;
            if (page < 1)
                throw new ArgumentOutOfRangeException(nameof(page));
            cancel.ThrowIfCancellationRequested();
            if (reader == null)
                return FetchRestPage(page);

            string username, password;
            ReadRestCredentials(out username, out password);
            JObject result = reader.FetchPage(RestSiteKey, username, password, page, cancel);
            hasMore = (bool?)result["has_more"];
            JObject[] items = ((JArray)result["items"]).Select(item => RequireRestObject(item, "posts")).ToArray();
            // The reader removes duplicate terms; keep the first of any repeat so mapping cannot fail on it.
            IEnumerable<JObject> categories = ((JArray)result["categories"]).Select(term => RequireRestObject(term, "categories"))
                .GroupBy(ReadRestId).Select(group => group.First()).ToArray();
            IEnumerable<JObject> tags = ((JArray)result["tags"]).Select(term => RequireRestObject(term, "tags"))
                .GroupBy(ReadRestId).Select(group => group.First()).ToArray();
            return MapRestPosts(items, false, true, (bool)result["editable"], categories, tags);
        }

        public override BlogPost GetPost(string blogId, string postId)
        {
            return GetRestPost(postId, false);
        }

        public override BlogPost GetPage(string blogId, string pageId)
        {
            return GetRestPost(pageId, true);
        }

        public override string NewPost(string blogId, BlogPost post, INewCategoryContext newCategoryContext, bool publish)
        {
            string etag;
            XmlDocument remotePost;
            string id = NewPost(blogId, post, newCategoryContext, publish, out etag, out remotePost);
            post.ETag = etag;
            return id;
        }

        public override bool EditPost(string blogId, BlogPost post, INewCategoryContext newCategoryContext, bool publish)
        {
            string etag;
            XmlDocument remotePost;
            bool updated = EditPost(blogId, post, newCategoryContext, publish, out etag, out remotePost);
            post.ETag = etag;
            return updated;
        }

        protected override string NewPage(string blogId, BlogPost page, bool publish)
        {
            string etag;
            XmlDocument remotePost;
            string id = NewPage(blogId, page, publish, out etag, out remotePost);
            page.ETag = etag;
            return id;
        }

        protected override bool EditPage(string blogId, BlogPost page, bool publish)
        {
            string etag;
            XmlDocument remotePost;
            bool updated = EditPage(blogId, page, publish, out etag, out remotePost);
            page.ETag = etag;
            return updated;
        }

        // Reimplement the IBlogClient overloads. XmlRpcBlogClient's wrappers always return a null ETag.
        public new string NewPost(string blogId, BlogPost post, INewCategoryContext newCategoryContext, bool publish,
            out string etag, out XmlDocument remotePost)
        {
            remotePost = null;
            return CreateRestPost(post, false, newCategoryContext, publish, out etag);
        }

        public new bool EditPost(string blogId, BlogPost post, INewCategoryContext newCategoryContext, bool publish,
            out string etag, out XmlDocument remotePost)
        {
            remotePost = null;
            UpdateRestPost(post, false, newCategoryContext, publish, out etag);
            return true;
        }

        public new string NewPage(string blogId, BlogPost page, bool publish, out string etag, out XmlDocument remotePost)
        {
            remotePost = null;
            return CreateRestPost(page, true, null, publish, out etag);
        }

        public new bool EditPage(string blogId, BlogPost page, bool publish, out string etag, out XmlDocument remotePost)
        {
            remotePost = null;
            UpdateRestPost(page, true, null, publish, out etag);
            return true;
        }

        private JObject[] ReadRestPosts(string collection, int limit, out bool editable, DateTime? before = null)
        {
            try
            {
                editable = true;
                return ReadRestPosts(collection, RestEditQuery, limit, before);
            }
            catch (BlogClientAuthenticationException)
            {
                editable = false;
                return ReadRestPosts(collection, RestViewQuery, limit, before);
            }
        }

        private JObject[] ReadRestPosts(string collection, string query, int limit, DateTime? before)
        {
            if (!before.HasValue)
                return ReadRestCollection(collection, query, limit).ToArray();

            DateTime cutoff = RestUtc(before.Value);
            // The REST before argument queries the site's local date. The Writer contract uses UTC.
            return ReadRestCollection(collection, query, int.MaxValue)
                .Where(item => ReadRestDate(item["date_gmt"]) < cutoff).Take(limit).ToArray();
        }

        private BlogPost GetRestPost(string id, bool isPage)
        {
            string route = RestItemRoute(id, isPage);
            try
            {
                JObject item;
                bool editable = true;
                try
                {
                    item = RequireRestObject(RestRequest("GET", route + "?context=edit"), route);
                }
                catch (BlogClientAuthenticationException)
                {
                    item = RequireRestObject(RestRequest("GET", route + "?context=view"), route);
                    editable = false;
                }
                BlogPost post = MapRestPosts(new[] { item }, isPage, !isPage, editable)[0];
                if (!editable)
                    post.ETag = string.Empty;
                return post;
            }
            catch (BlogClientProviderException exception) when (IsRestPostMissing(exception))
            {
                return null;
            }
        }

        private BlogPost[] MapRestPosts(JObject[] items, bool isPage, bool includeTerms, bool editable)
        {
            var categoryIds = includeTerms ? items.SelectMany(item => RestTermIds(item, "categories")).Distinct().ToArray() : Array.Empty<int>();
            var tagIds = includeTerms ? items.SelectMany(item => RestTermIds(item, "tags")).Distinct().ToArray() : Array.Empty<int>();
            return MapRestPosts(items, isPage, includeTerms, editable, ReadRestTerms("categories", categoryIds), ReadRestTerms("tags", tagIds));
        }

        private BlogPost[] MapRestPosts(JObject[] items, bool isPage, bool includeTerms, bool editable,
            IEnumerable<JObject> categoryTerms, IEnumerable<JObject> tagTerms)
        {
            var categories = categoryTerms.ToDictionary(ReadRestId, MapRestCategory);
            var tags = tagTerms.ToDictionary(ReadRestId, RestTermName);

            return items.Select(item =>
            {
                BlogPost post = MapRestPost(item, isPage, includeTerms);
                if (editable)
                    post.RestMetaJson = ReadRestMetaJson(item);
                if (includeTerms)
                {
                    post.Categories = RestTermIds(item, "categories").Select(id => categories.ContainsKey(id)
                        ? categories[id] : new BlogPostCategory(RestNumber(id), RestNumber(id))).ToArray();
                    int[] ids = RestTermIds(item, "tags").ToArray();
                    post.Keywords = string.Join(", ", ids.Where(tags.ContainsKey).Select(id => tags[id]));
                    if (ids.Any(id => !tags.ContainsKey(id)))
                        post.ETag = string.Empty;
                }
                return post;
            }).ToArray();
        }

        private IEnumerable<JObject> ReadRestTerms(string taxonomy, int[] ids)
        {
            for (int i = 0; i < ids.Length; i += RestPageSize)
            {
                int count = Math.Min(RestPageSize, ids.Length - i);
                string query = RestViewQuery + "&include=" + string.Join(",", ids.Skip(i).Take(count).Select(RestNumber));
                foreach (JObject term in ReadRestCollection(taxonomy, query, count))
                    yield return term;
            }
        }

        private BlogPost MapRestPost(JObject item, bool isPage, bool includeTerms)
        {
            var post = new BlogPost
            {
                Id = RestNumber(ReadRestId(item)),
                IsPage = isPage,
                Title = RestDisplayField(item, "title"),
                Permalink = (string)item["link"] ?? string.Empty,
                DatePublished = ReadRestDate(item["date_gmt"]),
                ETag = isPage || includeTerms ? RestVersion(item, isPage) : string.Empty,
                Excerpt = RestRawField(item, "excerpt") ?? string.Empty,
                Slug = (string)item["slug"] ?? string.Empty,
                Password = (string)item["password"] ?? string.Empty,
                CommentPolicy = (string)item["comment_status"] == "open" ? BlogCommentPolicy.Open : BlogCommentPolicy.Closed,
                TrackbackPolicy = (string)item["ping_status"] == "open" ? BlogTrackbackPolicy.Allow : BlogTrackbackPolicy.Deny,
                Author = RestIdField((int?)item["author"] ?? 0)
            };
            string contents = RestRawField(item, "content") ?? RestItemField(item, "content", "rendered") ?? string.Empty;
            int more = contents.IndexOf(BlogPost.ExtendedEntryBreak, StringComparison.Ordinal);
            if (more >= 0 && more + BlogPost.ExtendedEntryBreak.Length < contents.Length &&
                contents.IndexOf("<!-- wp:more", StringComparison.Ordinal) < 0)
                post.SetContents(contents.Substring(0, more), contents.Substring(more + BlogPost.ExtendedEntryBreak.Length));
            else
                post.SetContents(contents, string.Empty);

            if (isPage)
            {
                post.PageParent = RestIdField((int?)item["parent"] ?? 0);
                post.PageOrder = RestNumber((int?)item["menu_order"] ?? 0);
            }
            if (RestPublishingEnabled)
            {
                post.RestFeaturedMediaId = (int?)item["featured_media"];
                if ((string)item["status"] == "future")
                    post.DatePublishedOverride = post.DatePublished;
            }
            return post;
        }

        private string CreateRestPost(BlogPost post, bool isPage, INewCategoryContext context, bool publish, out string etag)
        {
            CheckRestPublishMode(publish);
            string collection = isPage ? "pages" : "posts";
            string route = collection + "?context=edit";
            JObject metaChanges = PrepareRestMetaChanges(post, route, false, out _);
            JObject body = BuildRestPostBody(post, isPage, context, publish, null);
            if (metaChanges != null)
                body["meta"] = metaChanges;
            // Publishing uses a clone. Keep the identity across edits, retries and reopening the draft.
            string key = RestDigest(RestSiteKey, collection, post.RestDraftKey.ToString("N"));
            string marker = null;
            if (RestOverride == null)
            {
                string folder = System.IO.Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    "OpenLiveWriter", "PendingRestCreates");
                System.IO.Directory.CreateDirectory(folder);
                marker = System.IO.Path.Combine(folder, key.Replace('/', '_') + ".pending");
            }
            lock (PendingRestCreates)
            {
                if (!PendingRestCreates.Add(key))
                    throw RestCreateUncertain();
            }

            if (marker != null)
            {
                try
                {
                    using (System.IO.File.Open(marker, System.IO.FileMode.CreateNew, System.IO.FileAccess.Write, System.IO.FileShare.None)) { }
                }
                catch
                {
                    lock (PendingRestCreates) PendingRestCreates.Remove(key);
                    if (System.IO.File.Exists(marker)) throw RestCreateUncertain();
                    throw;
                }
            }
            bool mayHaveCreated = true;
            try
            {
                JObject result = RequireRestObject(RestRequest("POST", route, body), collection);
                string id = RestNumber(ReadRestId(result));
                string revision = RestVersion(result, isPage);
                ApplyRestConfirmedPostResult(post, result, metaChanges, revision);
                etag = revision;
                mayHaveCreated = false;
                return id;
            }
            catch (RestNotSentException)
            {
                mayHaveCreated = false;
                throw;
            }
            // A custom field capability check can fail after WordPress inserts the item.
            catch (BlogClientProviderException exception) when (IsDefiniteRestCreateRejection(exception) &&
                (metaChanges == null || exception.ErrorCode != "rest_cannot_update"))
            {
                mayHaveCreated = false;
                throw;
            }
            catch (Exception exception) when (exception is BlogClientException || exception is System.Net.WebException ||
                exception is System.IO.IOException || exception is TimeoutException || exception is JsonException)
            {
                throw RestCreateUncertain();
            }
            finally
            {
                if (!mayHaveCreated)
                {
                    if (marker != null)
                    {
                        try { System.IO.File.Delete(marker); }
                        catch (System.IO.IOException) { }
                        catch (UnauthorizedAccessException) { }
                    }
                    lock (PendingRestCreates)
                        PendingRestCreates.Remove(key);
                }
            }
        }

        private void UpdateRestPost(BlogPost post, bool isPage, INewCategoryContext context, bool publish, out string etag)
        {
            CheckRestPublishMode(publish);
            RequireRestRevision(post);

            string route = RestItemRoute(post.Id, isPage) + "?context=edit";
            try
            {
                JObject metaChanges = PrepareRestMetaChanges(post, route, true, out JObject metaBaseline);
                JObject current = RequireRestObject(RestRequest("GET", route), route);
                EnsureRestRevisionCurrent(post, current, isPage);
                EnsureRestMetaCurrent(post, current, metaBaseline, metaChanges);

                string status = (string)current["status"];
                if (!publish && status != "draft" && status != "pending")
                    throw RestWriteError("已發布或排程的文章請另存本機草稿。Saving a remote draft is available for draft and pending items.");

                JObject body = BuildRestPostBody(post, isPage, context, publish, current);
                if (metaChanges != null)
                    body["meta"] = metaChanges;
                JObject result = RequireRestObject(RestRequest("POST", route, body), route);
                if (RestNumber(ReadRestId(result)) != post.Id)
                    throw InvalidRestResponse(route, "WordPress returned a different item after updating.");
                string revision = RestVersion(result, isPage);
                ApplyRestConfirmedPostResult(post, result, metaChanges, revision);
                etag = revision;
            }
            catch (BlogClientProviderException exception) when (IsRestPostMissing(exception))
            {
                // Blog.EditPost retries some provider errors as NewPost. A missing REST item must stop here.
                throw RestMissingItemError();
            }
        }

        private JObject BuildRestPostBody(BlogPost post, bool isPage, INewCategoryContext context, bool publish, JObject current)
        {
            var body = new JObject
            {
                ["title"] = post.Title,
                ["content"] = post.Contents,
                ["status"] = publish ? "publish" : "draft"
            };
            if (!publish && (string)current?["status"] == "pending")
                body["status"] = "pending";

            if (!isPage)
            {
                foreach (BlogPostCategory pending in post.NewCategories)
                {
                    var category = new BlogPostCategory(AddCategory(RestSiteKey, pending), pending.Name, pending.Parent);
                    post.CommitNewCategory(category);
                    context?.NewCategoryAdded(category);
                }
                body["categories"] = new JArray(post.Categories.Where(category => !BlogPostCategoryNone.IsCategoryNone(category))
                    .Select(category => ParseRestId(category.Id)).Distinct());

                string[] tags = (post.Keywords ?? string.Empty).Split(',').Select(tag => tag.Trim())
                    .Where(tag => tag.Length > 0).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
                body["tags"] = new JArray(tags.Select(tag => ResolveRestTerm("tags", tag, null)));
            }
            if (RestPublishingEnabled)
                AddRestPublishingFields(body, post, isPage, publish, current);
            return body;
        }

        private void AddRestPublishingFields(JObject body, BlogPost post, bool isPage, bool publish, JObject current)
        {
            body["excerpt"] = post.Excerpt;
            body["slug"] = post.Slug;
            body["password"] = post.Password;
            if (post.CommentPolicy != BlogCommentPolicy.Unspecified)
                body["comment_status"] = post.CommentPolicy == BlogCommentPolicy.Open ? "open" : "closed";
            if (post.TrackbackPolicy != BlogTrackbackPolicy.Unspecified)
                body["ping_status"] = post.TrackbackPolicy == BlogTrackbackPolicy.Allow ? "open" : "closed";
            if (!post.Author.IsEmpty)
            {
                int author = ParseRestId(post.Author.Id);
                if (author != (int?)current?["author"])
                    body["author"] = author;
            }
            if (isPage)
            {
                int order;
                body["parent"] = post.PageParent.IsEmpty ? 0 : ParseRestId(post.PageParent.Id, true);
                if (int.TryParse(post.PageOrder, NumberStyles.Integer, CultureInfo.InvariantCulture, out order))
                    body["menu_order"] = order;
            }

            int? featuredMedia = post.RestFeaturedMediaId;
            if (featuredMedia.HasValue && featuredMedia != (int?)current?["featured_media"])
            {
                if (featuredMedia.Value < 0)
                    throw RestWriteError("The WordPress featured media ID is invalid.");
                body["featured_media"] = featuredMedia.Value;
            }

            string status = (string)current?["status"];
            if (publish && status == "private")
                body["status"] = "private";
            if (publish && status == "future" && !post.HasDatePublishedOverride)
                body["date_gmt"] = DateTime.UtcNow.ToString("yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture);
            if (post.HasDatePublishedOverride)
            {
                DateTime date = RestUtc(post.DatePublishedOverride);
                body["date_gmt"] = date.ToString("yyyy-MM-dd'T'HH:mm:ss", CultureInfo.InvariantCulture);
                if (publish && status != "private")
                {
                    DateTime now = DateTime.UtcNow;
                    if (date > now)
                    {
                        if (status == "publish")
                            throw RestWriteError("已公開的文章無法直接改為排程，以免文章下架。Scheduling this published post would take it offline.");
                        // WordPress turns a schedule less than one minute away into an immediate publication.
                        if (date < now.AddMinutes(1))
                            throw RestWriteError("Choose a WordPress scheduled time at least one minute in the future.");
                        body["status"] = "future";
                    }
                }
            }
        }

        private static void ApplyRestPostResult(BlogPost post, JObject result)
        {
            if (RestPublishingEnabled && result["featured_media"] != null)
                post.RestFeaturedMediaId = (int?)result["featured_media"];
        }

        private string RestVersion(JObject item, bool isPage)
        {
            DateTime modified = ReadRestDate(item["modified_gmt"]);
            if ((item["modified_gmt"] == null && item["modified"] == null) ||
                RestRawField(item, "content") == null || RestRawField(item, "title") == null)
                return string.Empty;

            // WordPress timestamps have one-second precision, and a new draft can have a null GMT date.
            var fields = new JArray(item["id"], item["status"], item["date_gmt"], item["modified"], item["author"],
                item["slug"], item["password"], item["comment_status"], item["ping_status"],
                item["featured_media"], item["parent"], item["menu_order"],
                new JArray(RestTermIds(item, "categories").OrderBy(id => id)),
                new JArray(RestTermIds(item, "tags").OrderBy(id => id)),
                RestRawField(item, "title"), RestRawField(item, "content"), RestRawField(item, "excerpt"));
            return RestRevisionPrefix + modified.ToString("o", CultureInfo.InvariantCulture) + ":" +
                RestDigest(RestSiteKey, isPage ? "pages" : "posts", fields);
        }

        private static string RestDigest(string site, string collection, JToken payload)
        {
            var input = new JArray(site, collection, payload);
            using (SHA256 hash = SHA256.Create())
                return Convert.ToBase64String(hash.ComputeHash(Encoding.UTF8.GetBytes(input.ToString(Newtonsoft.Json.Formatting.None))));
        }

        private static string RestItemRoute(string id, bool isPage)
        {
            return (isPage ? "pages/" : "posts/") + RestNumber(ParseRestId(id));
        }

        private static IEnumerable<int> RestTermIds(JObject item, string key)
        {
            var values = item[key] as JArray;
            return values == null ? Enumerable.Empty<int>() : values.Values<int>();
        }

        private static string RestOptionalParent(JObject item)
        {
            int parent = (int?)item["parent"] ?? 0;
            return parent == 0 ? string.Empty : RestNumber(parent);
        }

        private static PostIdAndNameField RestIdField(int id)
        {
            return id > 0 ? new PostIdAndNameField(RestNumber(id), RestNumber(id)) : PostIdAndNameField.Empty;
        }

        private static string RestDisplayField(JObject item, string field)
        {
            return RestRawField(item, field) ?? HttpUtility.HtmlDecode(RestItemField(item, field, "rendered")) ?? string.Empty;
        }

        private static string RestRawField(JObject item, string field)
        {
            return RestItemField(item, field, "raw");
        }

        private static string RestItemField(JObject item, string field, string representation)
        {
            var value = (item[field] as JObject)?[representation];
            return value != null && value.Type == JTokenType.String ? (string)value : null;
        }

        private static DateTime ReadRestDate(JToken token)
        {
            if (token == null || token.Type == JTokenType.Null)
                return DateTime.MinValue;
            if (token.Type == JTokenType.Date)
                return RestUtc(token.Value<DateTime>());

            DateTime parsed;
            return DateTime.TryParse((string)token, CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out parsed) ? parsed : DateTime.MinValue;
        }

        private static DateTime RestUtc(DateTime value)
        {
            return value.Kind == DateTimeKind.Unspecified ? DateTime.SpecifyKind(value, DateTimeKind.Utc) : value.ToUniversalTime();
        }

        private static void CheckRestPublishMode(bool publish)
        {
            if (publish && !RestPublishingEnabled)
                throw new BlogClientMethodUnsupportedException("WordPress REST publishing");
        }

        private static bool IsRestPostMissing(BlogClientProviderException exception)
        {
            return exception is BlogClientInvalidPostIdException || exception.ErrorCode == "rest_post_invalid_id";
        }

        private static bool IsDefiniteRestCreateRejection(BlogClientProviderException exception)
        {
            return exception is BlogClientAuthenticationException || exception.ErrorCode == "rest_cannot_create" ||
                exception.ErrorCode == "rest_cannot_publish" || exception.ErrorCode == "rest_invalid_param" ||
                exception.ErrorCode == "rest_missing_callback_param" || exception.ErrorCode == "rest_cannot_assign_term" ||
                exception.ErrorCode == "rest_invalid_author" || exception.ErrorCode == "rest_invalid_field" ||
                exception.ErrorCode == "rest_empty_content" || exception.ErrorCode == "invalid_date" ||
                exception.ErrorCode == "rest_post_invalid_id";
        }

        private static BlogClientException RestCreateUncertain()
        {
            return RestWriteError("WordPress may have received the new item. Check the remote list and reopen the item if it is present before trying again.");
        }
    }

}
