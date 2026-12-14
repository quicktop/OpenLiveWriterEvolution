// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Web;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.BlogClient.Providers;
using OpenLiveWriter.CoreServices;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.BlogClient.Clients
{
    [BlogClient(BlogClientManager.WordPressRestClientType, BlogClientManager.WordPressRestClientType)]
    public partial class WordPressRestClient : WordPressClient, IBlogClient
    {
        private static readonly bool RestPublishingEnabled = true;
        private const int RestPageSize = 100;

        // Never allow inherited XML-RPC methods to transmit application credentials.
        protected override void BeforeHttpRequest(System.Net.HttpWebRequest request)
        {
            throw new NotSupportedException("XML-RPC is disabled for REST accounts.");
        }

        protected override void ConfigureClientOptions(BlogClientOptions options)
        {
            base.ConfigureClientOptions(options);
            options.SupportsPostAsDraft = true;
            options.SupportsNewCategoriesInline = true;
            options.SupportsTrackbacks = false;
            options.SupportsPageTrackbacks = false;
            options.SupportsAuthor = RestPublishingEnabled;
            options.SupportsExcerpt = RestPublishingEnabled;
            options.SupportsSlug = RestPublishingEnabled;
            options.SupportsPassword = RestPublishingEnabled;
            options.SupportsPageParent = RestPublishingEnabled;
            options.SupportsPageOrder = RestPublishingEnabled;
            options.SupportsCommentPolicy = RestPublishingEnabled;
            options.SupportsPingPolicy = RestPublishingEnabled;
            options.SupportsCustomDate = RestPublishingEnabled;
            options.SupportsCustomDateUpdate = RestPublishingEnabled;
        }

        public new bool VerifyCredentials()
        {
            try
            {
                return GetUsersBlogs().Length == 1;
            }
            catch (BlogClientOperationCancelledException)
            {
                return false;
            }
        }

        protected override void VerifyCredentials(TransientCredentials credentials)
        {
            GetUsersBlogs();
        }

        protected override HttpRequestFilter CreateCredentialsFilter(string requestUri)
        {
            // Generic requests for templates or linked resources do not receive the REST credentials.
            return null;
        }

        public override BlogInfo[] GetUsersBlogs()
        {
            JObject user = RequireRestObject(RestRequest("GET", "users/me?context=edit"), "users/me");
            ReadRestId(user);
            string siteKey = RestSiteKey;
            var root = new Uri(siteKey, UriKind.Absolute);
            string path = root.AbsolutePath.TrimEnd('/');
            if (path.EndsWith("/wp-json", StringComparison.OrdinalIgnoreCase))
                path = path.Substring(0, path.Length - "/wp-json".Length);
            else if (path.EndsWith("/index.php", StringComparison.OrdinalIgnoreCase))
                path = path.Substring(0, path.Length - "/index.php".Length);
            else if (_restPostApiUrl != null && root != _restPostApiUrl)
                path = _restPostApiUrl.AbsolutePath.TrimEnd('/');
            else
                path = string.Empty;
            return new[] { new BlogInfo(siteKey, root.Host, root.GetLeftPart(UriPartial.Authority) + path + "/") };
        }

        public override BlogPostCategory[] GetCategories(string blogId)
        {
            return ReadRestCollection("categories", "context=view", int.MaxValue)
                .Select(MapRestCategory).ToArray();
        }

        public override BlogPostKeyword[] GetKeywords(string blogId)
        {
            return ReadRestCollection("tags", "context=view", int.MaxValue)
                .Select(tag => new BlogPostKeyword(RestTermName(tag))).ToArray();
        }

        public override BlogPostCategory[] SuggestCategories(string blogId, string partialCategoryName)
        {
            string query = "context=view&search=" + Uri.EscapeDataString(partialCategoryName ?? string.Empty);
            return ReadRestCollection("categories", query, RestPageSize).Select(MapRestCategory).ToArray();
        }

        public override string AddCategory(string blogId, BlogPostCategory category)
        {
            int parent = string.IsNullOrEmpty(category.Parent) ? 0 : ParseRestId(category.Parent, true);
            return RestNumber(ResolveRestTerm("categories", category.Name, parent));
        }

        public override AuthorInfo[] GetAuthors(string blogId)
        {
            try
            {
                return ReadRestCollection("users", "context=view&who=authors", int.MaxValue)
                    .Select(MapRestAuthor).ToArray();
            }
            catch (BlogClientAuthenticationException)
            {
                JObject user = RequireRestObject(RestRequest("GET", "users/me?context=edit"), "users/me");
                return new[] { MapRestAuthor(user) };
            }
        }

        public override void DeletePost(string blogId, string postId, bool publish)
        {
            throw new BlogClientMethodUnsupportedException("WordPress REST DeletePost");
        }

        public override void DeletePage(string blogId, string pageId)
        {
            throw new BlogClientMethodUnsupportedException("WordPress REST DeletePage");
        }

        private IEnumerable<JObject> ReadRestCollection(string collection, string query, int limit)
        {
            int pageSize = Math.Min(RestPageSize, limit);
            for (int page = 1; limit > 0; page++)
            {
                JArray items = ReadRestCollectionPage(collection, query, page, pageSize);
                foreach (JToken item in items.Take(limit))
                    yield return RequireRestObject(item, collection);

                if (items.Count < pageSize)
                    yield break;
                limit -= items.Count;
            }
        }

        private JArray ReadRestCollectionPage(string collection, string query, int page, int pageSize)
        {
            string route = collection + "?" + query + "&per_page=" + RestNumber(pageSize) + "&page=" + RestNumber(page);
            try
            {
                var items = RestRequest("GET", route) as JArray;
                if (items == null)
                    throw InvalidRestResponse(collection, "Expected a collection.");
                return items;
            }
            catch (BlogClientProviderException exception) when (page > 1 &&
                (exception.ErrorCode == "rest_post_invalid_page_number" ||
                 exception.ErrorCode == "rest_term_invalid_page_number" ||
                 exception.ErrorCode == "rest_user_invalid_page_number"))
            {
                return new JArray();
            }
        }

        private int ResolveRestTerm(string taxonomy, string name, int? parent)
        {
            string query = "context=view&search=" + Uri.EscapeDataString(name);
            if (parent.HasValue)
                query += "&parent=" + RestNumber(parent.Value);

            JObject existing = FindRestTerm(taxonomy, query, name);
            if (existing != null)
                return ReadRestId(existing);

            var body = new JObject { ["name"] = name };
            if (parent.HasValue)
                body["parent"] = parent.Value;
            try
            {
                return ReadRestId(RequireRestObject(RestRequest("POST", taxonomy, body), taxonomy));
            }
            catch (BlogClientProviderException exception) when (exception.ErrorCode == "term_exists")
            {
                // A concurrent request may have created the same term after the search.
                existing = FindRestTerm(taxonomy, query, name);
                if (existing != null)
                    return ReadRestId(existing);
                throw;
            }
        }

        private JObject FindRestTerm(string taxonomy, string query, string name)
        {
            return ReadRestCollection(taxonomy, query, int.MaxValue).FirstOrDefault(term =>
                string.Equals(RestTermName(term), name, StringComparison.OrdinalIgnoreCase));
        }

        private static BlogPostCategory MapRestCategory(JObject category)
        {
            int parent = (int?)category["parent"] ?? 0;
            return new BlogPostCategory(RestNumber(ReadRestId(category)), RestTermName(category),
                parent == 0 ? string.Empty : RestNumber(parent));
        }

        private static AuthorInfo MapRestAuthor(JObject user)
        {
            return new AuthorInfo(RestNumber(ReadRestId(user)), RestTermName(user));
        }

        private static string RestTermName(JObject item)
        {
            return HttpUtility.HtmlDecode((string)item["name"] ?? string.Empty);
        }

        private static JObject RequireRestObject(JToken value, string route)
        {
            var result = value as JObject;
            if (result == null)
                throw InvalidRestResponse(route, "Expected an object.");
            return result;
        }

        private static BlogClientInvalidServerResponseException InvalidRestResponse(string route, string detail)
        {
            return new BlogClientInvalidServerResponseException("WordPress REST " + route, detail, string.Empty);
        }

        private static int ReadRestId(JObject item)
        {
            int id = (int?)item["id"] ?? 0;
            if (id <= 0)
                throw InvalidRestResponse("item", "The response did not include a valid ID.");
            return id;
        }

        private static int ParseRestId(string id, bool allowZero = false)
        {
            int value;
            if (!int.TryParse(id, NumberStyles.None, CultureInfo.InvariantCulture, out value) ||
                (allowZero ? value < 0 : value <= 0))
                throw RestWriteError("The WordPress item ID is invalid.");
            return value;
        }

        private static string RestNumber(int value)
        {
            return value.ToString(CultureInfo.InvariantCulture);
        }

        private static BlogClientException RestWriteError(string message)
        {
            return new BlogClientException("WordPress REST API", message);
        }
    }
}
