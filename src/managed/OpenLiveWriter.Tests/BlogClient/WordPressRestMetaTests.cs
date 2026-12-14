// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Reflection;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.Tests.BlogClient
{
    [TestClass]
    public class WordPressRestMetaTests
    {
        [TestMethod]
        public void SchemaRequiresPostArgumentsAndReturnsOnlyEditableScalars()
        {
            var calls = new List<string>();
            WordPressRestClient client = CreateClient((method, route, body) =>
            {
                calls.Add(method + " " + route);
                return Options(route.StartsWith("pages", StringComparison.Ordinal) ? "page_seo" : "post_seo");
            });

            JObject posts = JObject.Parse(client.GetWritableMetaSchema(false));
            JObject pages = JObject.Parse(client.GetWritableMetaSchema(true));
            Assert.AreEqual(4, posts.Count);
            Assert.AreEqual("SEO title", (string)posts["post_seo"]["description"]);
            Assert.AreEqual("boolean", (string)posts["featured"]["type"]);
            Assert.AreEqual("integer", (string)posts["priority"]["type"]);
            Assert.AreEqual("number", (string)posts["rating"]["type"]);
            Assert.IsNotNull(pages["page_seo"]);
            Assert.IsNull(pages["post_seo"]);
            CollectionAssert.AreEqual(new[] { "OPTIONS posts?context=edit", "OPTIONS pages?context=edit" }, calls);
        }

        [TestMethod]
        public void PageUpdateWritesOnlyChangesAndRefreshesSnapshot()
        {
            JObject initial = Item();
            JObject current = Item();
            current["meta"]["structured"]["remote"] = true;
            JObject result = (JObject)current.DeepClone();
            result["meta"]["seo"] = "2026-12-15T10:00:00Z";
            result["meta"]["priority"] = 7;
            result["meta"]["rating"] = 2;
            result["modified_gmt"] = "2026-12-15T10:00:01";
            var calls = new List<string>();
            WordPressRestClient client = CreateClient((method, route, body) =>
            {
                calls.Add(method + " " + route);
                switch (method)
                {
                    case "OPTIONS": return Options();
                    case "GET": return calls.Count == 1 ? initial : current;
                    default:
                        var meta = (JObject)body["meta"];
                        Assert.AreEqual(3, meta.Count);
                        Assert.AreEqual("2026-12-15T10:00:00Z", (string)meta["seo"]);
                        Assert.AreEqual(7, (int)meta["priority"]);
                        Assert.AreEqual(2.0, (double)meta["rating"]);
                        Assert.IsNull(meta["structured"]);
                        Assert.IsNull(meta["featured"]);
                        return result;
                }
            });

            BlogPost page = client.GetPage("1", "42");
            string revision = page.ETag;
            Assert.IsNotNull(JObject.Parse(page.RestMetaJson)["structured"]);
            page.RestMetaChangesJson = "{\"seo\":\"2026-12-15T10:00:00Z\",\"priority\":7,\"rating\":2.0,\"featured\":false}";
            client.EditPage("1", page, false, out string newRevision, out _);
            Assert.AreNotEqual(revision, newRevision);
            Assert.IsNull(page.RestMetaChangesJson);
            Assert.AreEqual(result["meta"].ToString(Formatting.None), page.RestMetaJson);
            CollectionAssert.AreEqual(new[] { "GET pages/42?context=edit", "OPTIONS pages/42?context=edit",
                "GET pages/42?context=edit", "POST pages/42?context=edit" }, calls);
        }

        [TestMethod]
        public void UnchangedMetaDoesNotAddRequestsOrChangeExistingRevisionFormat()
        {
            JObject item = Item();
            var calls = new List<string>();
            WordPressRestClient client = CreateClient((method, route, body) =>
            {
                calls.Add(method);
                if (method == "POST")
                    Assert.IsNull(body["meta"]);
                return item;
            });
            BlogPost post = client.GetPost("1", "42");
            string version = post.ETag;
            foreach (string pending in new[] { null, "{}", "{\"seo\":\"Before\",\"rating\":1.0}" })
            {
                calls.Clear();
                post.RestMetaChangesJson = pending;
                Assert.IsTrue(client.EditPost("1", post, null, false));
                Assert.AreEqual(version, post.ETag);
                CollectionAssert.AreEqual(new[] { "GET", "POST" }, calls);
            }
        }

        [TestMethod]
        public void ViewFallbackDoesNotCaptureAnEditableMetaSnapshot()
        {
            WordPressRestClient client = CreateClient((method, route, body) =>
            {
                if (route.EndsWith("context=edit", StringComparison.Ordinal))
                    throw new BlogClientAccessDeniedException("rest_forbidden_context", "Read only");
                Assert.AreEqual("posts/42?context=view", route);
                return Item();
            });
            BlogPost post = client.GetPost("1", "42");
            Assert.IsNull(post.RestMetaJson);
            Assert.AreEqual(string.Empty, post.ETag);
        }

        [TestMethod]
        public void RejectsUnknownReadOnlyAndInvalidChangesBeforeWriting()
        {
            WordPressRestClient client = CreateClient((method, route, body) =>
            {
                Assert.AreNotEqual("POST", method);
                return method == "OPTIONS" ? Options() : Item();
            });
            BlogPost post = client.GetPost("1", "42");
            string version = post.ETag;
            foreach (string changes in new[] { "{\"unknown\":1}", "{\"read_only\":true}", "{\"view_only\":1}",
                "{\"structured\":1}", "{\"featured\":\"true\"}", "{\"priority\":1.5}", "{\"seo\":null}",
                "{\"seo\":{}}", "{\"seo\":[]}", "{\"seo\":\"a\",\"seo\":\"b\"}", "[]" })
            {
                post.RestMetaChangesJson = changes;
                ExpectBlogError(() => client.EditPost("1", post, null, false));
                Assert.AreEqual(version, post.ETag);
                Assert.AreEqual(changes, post.RestMetaChangesJson);
            }
        }

        [TestMethod]
        public void ChecksTouchedMetaEvenWhenContentRevisionIsUnchanged()
        {
            JObject item = Item();
            WordPressRestClient client = CreateClient((method, route, body) =>
            {
                Assert.AreNotEqual("POST", method);
                return method == "OPTIONS" ? Options() : item;
            });

            BlogPost post = client.GetPost("1", "42");
            string version = post.ETag;
            item["meta"]["seo"] = "Remote edit in the same second";
            post.RestMetaChangesJson = "{\"seo\":\"Local edit\"}";
            Assert.IsInstanceOfType(ExpectBlogError(() => client.EditPost("1", post, null, false)), typeof(WordPressRestConflictException));
            Assert.AreEqual(version, post.ETag);
            Assert.AreEqual("Before", (string)JObject.Parse(post.RestMetaJson)["seo"]);

            post.RestMetaJson = null;
            ExpectBlogError(() => client.EditPost("1", post, null, false));
        }

        [TestMethod]
        public void RefusesToReplaceAnExistingStructuredValueAdvertisedAsScalar()
        {
            JObject item = Item();
            item["meta"]["seo"] = new JObject { ["nested"] = true };
            WordPressRestClient client = CreateClient((method, route, body) =>
            {
                Assert.AreNotEqual("POST", method);
                return method == "OPTIONS" ? Options() : item;
            });
            BlogPost post = client.GetPost("1", "42");
            post.RestMetaChangesJson = "{\"seo\":\"New\"}";
            StringAssert.Contains(ExpectBlogError(() => client.EditPost("1", post, null, false)).Message, "structured");
        }

        [TestMethod]
        public void UnconfirmedUpdateKeepsBothRevisionAndPendingChanges()
        {
            JObject item = Item();
            JObject returned = Item();
            returned["modified_gmt"] = "2026-12-15T10:00:01";
            returned["meta"]["seo"] = "Sanitized";
            WordPressRestClient client = CreateClient((method, route, body) =>
                method == "OPTIONS" ? Options() : method == "POST" ? returned : item);
            BlogPost post = client.GetPost("1", "42");
            string version = post.ETag;
            string snapshot = post.RestMetaJson;
            post.RestMetaChangesJson = "{\"seo\":\"Unconfirmed\"}";

            StringAssert.Contains(ExpectBlogError(() => client.EditPost("1", post, null, false)).Message, "did not confirm");
            Assert.AreEqual(version, post.ETag);
            Assert.AreEqual(snapshot, post.RestMetaJson);
            Assert.AreEqual("{\"seo\":\"Unconfirmed\"}", post.RestMetaChangesJson);
        }

        [TestMethod]
        public void CreateUsesCollectionSchemaAndCopiesConfirmedMeta()
        {
            JObject result = Item();
            result["meta"]["seo"] = "Created";
            var calls = new List<string>();
            WordPressRestClient client = CreateClient((method, route, body) =>
            {
                calls.Add(method + " " + route);
                if (method == "OPTIONS")
                    return Options();
                Assert.AreEqual("Created", (string)body["meta"]["seo"]);
                return result;
            });
            var post = new BlogPost { RestMetaChangesJson = "{\"seo\":\"Created\"}" };
            Assert.AreEqual("42", client.NewPost("1", post, null, false));
            StringAssert.StartsWith(post.ETag, "wp-rest:");
            Assert.AreEqual("Created", (string)JObject.Parse(post.RestMetaJson)["seo"]);
            Assert.IsNull(post.RestMetaChangesJson);
            CollectionAssert.AreEqual(new[] { "OPTIONS posts?context=edit", "POST posts?context=edit" }, calls);
        }

        [TestMethod]
        public void MetaPermissionErrorMayFollowCreateAndMustNotAllowDuplicate()
        {
            int writes = 0;
            WordPressRestClient client = CreateClient((method, route, body) =>
            {
                if (method == "OPTIONS")
                    return Options();
                writes++;
                throw new BlogClientAccessDeniedException("rest_cannot_update", "Meta denied");
            });
            var post = new BlogPost { RestMetaChangesJson = "{\"seo\":\"Created\"}" };
            for (int attempt = 0; attempt < 2; attempt++)
                StringAssert.Contains(ExpectBlogError(() => client.NewPost("1", post, null, false)).Message, "may have received");
            Assert.AreEqual(1, writes);
            Assert.IsNull(post.RestMetaJson);
            Assert.AreEqual("{\"seo\":\"Created\"}", post.RestMetaChangesJson);
        }

        private static JObject Options(string seoName = "seo")
        {
            var fields = new JObject
            {
                [seoName] = new JObject { ["type"] = "string", ["description"] = "SEO title" },
                ["featured"] = new JObject { ["type"] = "boolean" },
                ["priority"] = new JObject { ["type"] = "integer" },
                ["rating"] = new JObject { ["type"] = "number" },
                ["structured"] = new JObject { ["type"] = "object" },
                ["multiple"] = new JObject { ["type"] = "array" },
                ["read_only"] = new JObject { ["type"] = "boolean", ["readonly"] = true },
                ["view_only"] = new JObject { ["type"] = "integer", ["context"] = new JArray("view") },
                ["response_only"] = new JObject { ["type"] = "string" }
            };
            var writeFields = (JObject)fields.DeepClone();
            writeFields.Remove("response_only");
            return new JObject
            {
                ["schema"] = new JObject { ["properties"] = new JObject
                    { ["meta"] = new JObject { ["type"] = "object", ["properties"] = fields } } },
                ["endpoints"] = new JArray(
                    new JObject { ["methods"] = new JArray("GET") },
                    new JObject { ["methods"] = new JArray("POST"), ["args"] = new JObject
                        { ["meta"] = new JObject { ["type"] = "object", ["properties"] = writeFields } } })
            };
        }

        private static JObject Item()
        {
            return new JObject
            {
                ["id"] = 42,
                ["status"] = "draft",
                ["modified_gmt"] = "2026-12-15T10:00:00",
                ["date_gmt"] = "2026-12-15T10:00:00",
                ["title"] = new JObject { ["raw"] = "Draft" },
                ["content"] = new JObject { ["raw"] = "<p>Published content</p>" },
                ["categories"] = new JArray(),
                ["tags"] = new JArray(),
                ["meta"] = new JObject
                {
                    ["seo"] = "Before", ["featured"] = false, ["priority"] = 1, ["rating"] = 1,
                    ["structured"] = new JObject { ["remote"] = false }
                }
            };
        }

        private static WordPressRestClient CreateClient(Func<string, string, JObject, JToken> request)
        {
            var client = new WordPressRestClient(new Uri("https://example.test/wp-json/"), null);
            PropertyInfo mock = typeof(WordPressRestClient).GetProperty("RestOverride", BindingFlags.Instance | BindingFlags.NonPublic);
            Assert.IsNotNull(mock);
            mock.SetValue(client, request, null);
            return client;
        }

        private static BlogClientException ExpectBlogError(Action action)
        {
            try
            {
                action();
            }
            catch (BlogClientException exception)
            {
                return exception;
            }
            Assert.Fail("Expected a WordPress REST error.");
            return null;
        }
    }
}
