// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Reflection;
using System.Xml;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.Tests.BlogClient
{
    [TestClass]
    public class WordPressRestClientTests
    {
        [TestMethod]
        public void DraftRoundTripUsesRawContentAndReturnsNewRevisionThroughBlogClientInterface()
        {
            const string html = "<!-- wp:html -->\n<DIV>內容</DIV>\n<!-- /wp:html --><!--more-->";
            JObject saved = RestPost("2026-12-14T06:30:00", html);
            int writes = 0;
            IBlogClient client = CreateClient((method, route, body) =>
            {
                Assert.AreEqual(writes == 0 ? "posts?context=edit" : "posts/42?context=edit", route);
                if (method == "POST")
                {
                    Assert.AreEqual("draft", (string)body["status"]);
                    Assert.AreEqual(html, (string)body["content"]);
                    Assert.AreEqual("草稿 &amp; 文章", (string)body["title"]);
                    Assert.IsNull(body["date_gmt"]);
                    Assert.IsNull(body["featured_media"]);
                    if (++writes == 2)
                        saved["modified_gmt"] = "2026-12-14T06:31:00";
                }
                return saved;
            });

            var newPost = new BlogPost { Title = "草稿 &amp; 文章" };
            newPost.SetContents(html, string.Empty);
            string revision;
            XmlDocument remote;
            Assert.AreEqual("42", client.NewPost("1", newPost, null, false, out revision, out remote));
            Assert.IsFalse(string.IsNullOrEmpty(revision));
            Assert.IsNull(remote);

            BlogPost reopened = client.GetPost("1", "42");
            Assert.AreEqual(html, reopened.Contents);
            Assert.AreEqual(revision, reopened.ETag);
            Assert.IsTrue(client.EditPost("1", reopened, null, false, out revision, out remote));
            Assert.AreNotEqual(reopened.ETag, revision);
            Assert.AreEqual(2, writes);
        }

        [TestMethod]
        public void ReschedulingMustNotSilentlyTakePublishedPostsOffline()
        {
            JObject page = RestPost("2026-12-14T06:30:00", "<p>Live</p>");
            page["status"] = "publish";
            int writes = 0;
            IBlogClient client = CreateClient((method, route, body) =>
            {
                if (method == "POST")
                {
                    writes++;
                    Assert.AreEqual("publish", (string)body["status"]);
                    Assert.IsNotNull(body["date_gmt"]);
                }
                return page;
            });
            BlogPost local = client.GetPage("1", "42");
            local.DatePublishedOverride = DateTime.UtcNow.AddDays(3);
            string etag;
            XmlDocument remote;
            ExpectBlogError(() => client.EditPage("1", local, true, out etag, out remote), "offline");
            Assert.AreEqual(0, writes);
            page["status"] = "future";
            page["date_gmt"] = "2037-03-14T00:00:00";
            local = client.GetPage("1", "42");
            local.DatePublishedOverride = DateTime.MinValue;
            client.EditPage("1", local, true, out etag, out remote);
            Assert.AreEqual(1, writes);
        }

        [TestMethod]
        public void PageConflictAtSameModifiedSecondPreventsUpdate()
        {
            JObject page = RestPost("2026-12-14T06:30:00", "<p>Remote before</p>");
            page["parent"] = 5;
            IBlogClient client = CreateClient((method, route, body) =>
            {
                Assert.AreEqual("GET", method);
                Assert.AreEqual("pages/42?context=edit", route);
                return page;
            });

            BlogPost local = client.GetPage("1", "42");
            Assert.IsTrue(local.IsPage);
            Assert.AreEqual("5", local.PageParent.Id);
            local.Contents = "<p>Writer edit</p>";
            page["content"]["raw"] = "<p>Remote changed within the same second</p>";

            ExpectBlogError(() =>
            {
                string etag;
                XmlDocument remote;
                client.EditPage("1", local, false, out etag, out remote);
            }, "changed on WordPress");
        }

        [TestMethod]
        public void ViewFallbackCannotOverwriteRawContent()
        {
            JObject view = RestPost("2026-12-14T06:30:00", "<p>Private source</p>");
            ((JObject)view["content"]).Remove("raw");
            ((JObject)view["title"]).Remove("raw");
            int calls = 0;
            IBlogClient client = CreateClient((method, route, body) =>
            {
                Assert.AreEqual("GET", method);
                calls++;
                if (route.EndsWith("context=edit", StringComparison.Ordinal))
                    throw new BlogClientAccessDeniedException("rest_forbidden_context", "Access denied");
                Assert.AreEqual("posts/42?context=view", route);
                return view;
            });

            BlogPost readable = client.GetPost("1", "42");
            Assert.AreEqual("<p>Rendered only</p>", readable.Contents);
            Assert.AreEqual(string.Empty, readable.ETag);
            ExpectBlogError(() =>
            {
                string etag;
                XmlDocument remote;
                client.EditPost("1", readable, null, false, out etag, out remote);
            }, "writable source");
            Assert.AreEqual(2, calls);
        }

        [TestMethod]
        public void AmbiguousCreateIsNotResentByAnotherClient()
        {
            int writes = 0;
            Func<string, string, JObject, JToken> request = (method, route, body) =>
            {
                Assert.AreEqual("POST", method);
                writes++;
                throw new TimeoutException();
            };
            var post = new BlogPost { Title = "Timeout case " + Guid.NewGuid().ToString("N") };
            foreach (IBlogClient client in new[] { CreateClient(request), CreateClient(request) })
            {
                var retry = (BlogPost)post.Clone();
                retry.Title += writes.ToString();
                ExpectBlogError(() =>
                {
                    string etag;
                    XmlDocument remote;
                    client.NewPost("1", retry, null, false, out etag, out remote);
                }, "Check the remote list");
            }
            Assert.AreEqual(1, writes);
        }

        [TestMethod]
        public void SchedulingAndFeaturedMediaFollowPublishingGate()
        {
            DateTime scheduled = DateTime.UtcNow.Date.AddDays(3).AddHours(9);
            JObject saved = RestPost("2026-12-14T06:30:00", "<p>Scheduled page</p>");
            saved["status"] = "future";
            saved["featured_media"] = 0;
            int calls = 0;
            var client = CreateClient((method, route, body) =>
            {
                calls++;
                Assert.AreEqual("POST", method);
                Assert.AreEqual("pages?context=edit", route);
                Assert.AreEqual("future", (string)body["status"]);
                Assert.AreEqual(scheduled.ToString("yyyy-MM-dd'T'HH:mm:ss", System.Globalization.CultureInfo.InvariantCulture),
                    (string)body["date_gmt"]);
                Assert.AreEqual(0, (int)body["featured_media"]);
                Assert.AreEqual("scheduled-page", (string)body["slug"]);
                Assert.AreEqual("Summary", (string)body["excerpt"]);
                return saved;
            });

            var page = new BlogPost
            {
                IsPage = true,
                Title = "Scheduled page",
                Slug = "scheduled-page",
                Excerpt = "Summary",
                RestFeaturedMediaId = 0,
                DatePublishedOverride = scheduled
            };
            Action write = () =>
            {
                string etag;
                XmlDocument remote;
                Assert.AreEqual("42", ((IBlogClient)client).NewPage("1", page, true, out etag, out remote));
                Assert.IsFalse(string.IsNullOrEmpty(etag));
            };
            if (client.Options.SupportsCustomDate)
            {
                write();
                Assert.AreEqual(1, calls);
            }
            else
            {
                ExpectBlogError(write, "publishing");
                Assert.AreEqual(0, calls);
            }
        }

        [TestMethod]
        public void RestUploadsAndLegacyRequestFilterCannotFallBackToXmlRpc()
        {
            Type client = typeof(WordPressRestClient);
            Assert.AreEqual(client, client.GetMethod("DoBeforePublishUploadWork").DeclaringType);
            MethodInfo filter = client.GetMethod("BeforeHttpRequest", BindingFlags.Instance | BindingFlags.NonPublic);
            Assert.AreEqual(client, filter.DeclaringType);
            try
            {
                filter.Invoke(CreateClient((method, route, body) => null), new object[] { null });
                Assert.Fail("An inherited XML-RPC request must never leave a REST account.");
            }
            catch (TargetInvocationException ex)
            {
                Assert.IsTrue(ex.InnerException is NotSupportedException);
            }
        }

        [TestMethod]
        public void UnsupportedDeletesDoNotUseXmlRpc()
        {
            IBlogClient client = CreateClient((method, route, body) =>
            {
                Assert.Fail("Unsupported operations must stop before a request is sent.");
                return null;
            });

            ExpectBlogError(() => client.DeletePost("1", "42", true), "DeletePost");
            ExpectBlogError(() => client.DeletePage("1", "42"), "DeletePage");
        }

        [TestMethod]
        public void RecentPagePastEndReturnsEmpty()
        {
            var client = CreateClient((method, route, body) =>
            {
                Assert.AreEqual("GET", method);
                Assert.AreEqual("posts?context=edit&status=any&per_page=50&page=2", route);
                throw new BlogClientProviderException("rest_post_invalid_page_number", "Invalid page");
            });
            Assert.AreEqual(0, client.FetchRestPage(2).Length);
        }

        [TestMethod]
        public void TaxonomiesRoundTripIdsAndDecodedNames()
        {
            JObject saved = RestPost("2026-12-14T06:30:00", "<p>內容</p>");
            saved["categories"] = new JArray(17);
            saved["tags"] = new JArray(23);
            var client = CreateClient((method, route, body) =>
            {
                if (route.StartsWith("categories?", StringComparison.Ordinal))
                    return new JArray(new JObject { ["id"] = 17, ["name"] = "軟體 &amp; 硬體", ["parent"] = 3 });
                if (route.StartsWith("tags?", StringComparison.Ordinal))
                    return new JArray(new JObject { ["id"] = 23, ["name"] = "標籤" });
                if (method == "POST")
                {
                    Assert.AreEqual(17, (int)body["categories"][0]);
                    Assert.AreEqual(23, (int)body["tags"][0]);
                }
                Assert.AreEqual("posts/42?context=edit", route);
                return saved;
            });
            BlogPost post = client.GetPost("1", "42");
            Assert.AreEqual("軟體 & 硬體", post.Categories[0].Name);
            Assert.AreEqual("3", post.Categories[0].Parent);
            Assert.AreEqual("標籤", post.Keywords);
            Assert.IsTrue(client.EditPost("1", post, null, false));
        }

        private static WordPressRestClient CreateClient(Func<string, string, JObject, JToken> request)
        {
            var client = new WordPressRestClient(new Uri("https://example.test/blog/wp-json/"), null);
            PropertyInfo mock = typeof(WordPressRestClient).GetProperty("RestOverride", BindingFlags.Instance | BindingFlags.NonPublic);
            Assert.IsNotNull(mock);
            mock.SetValue(client, request, null);
            return client;
        }

        private static JObject RestPost(string modified, string content)
        {
            return new JObject
            {
                ["id"] = 42,
                ["status"] = "draft",
                ["modified_gmt"] = modified,
                ["date_gmt"] = "2026-12-13T05:00:00",
                ["title"] = new JObject { ["raw"] = "草稿 &amp; 文章", ["rendered"] = "草稿" },
                ["content"] = new JObject { ["raw"] = content, ["rendered"] = "<p>Rendered only</p>" },
                ["categories"] = new JArray(),
                ["tags"] = new JArray()
            };
        }

        private static void ExpectBlogError(Action action, string messageFragment)
        {
            try
            {
                action();
                Assert.Fail("Expected a BlogClientException.");
            }
            catch (BlogClientException exception)
            {
                StringAssert.Contains(exception.Message, messageFragment);
            }
        }
    }
}
