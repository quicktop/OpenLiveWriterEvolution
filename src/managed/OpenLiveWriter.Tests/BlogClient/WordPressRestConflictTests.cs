// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Reflection;
using System.Xml;
using Microsoft.VisualStudio.TestTools.UnitTesting;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.PostEditor;

namespace OpenLiveWriter.Tests.BlogClient
{
    // WordPress core ignores If-Match on post writes, so these tests check that the client reads the
    // current item, compares its own revision token and stops before any POST on a mismatch.
    [TestClass]
    public class WordPressRestConflictTests
    {
        private const string ConflictZh = "已被修改";
        private const string ConflictEn = "changed on WordPress";
        private const string RevisionZh = "無法確認";
        private const string RevisionEn = "writable source";
        private const string KeptZh = "本機草稿已保留";
        private const string KeptEn = "local draft was kept";

        [TestMethod]
        public void StaleRevisionStopsBeforeWriteAndKeepsLocalDraft()
        {
            var site = new FakeRestSite(isPage: false);
            WordPressRestClient client = site.CreateClient();
            BlogPost local = client.GetPost("1", "42");
            string revision = local.ETag;
            local.Contents = "<p>Writer edit</p>";
            local.Title = "本機標題";

            site.Item["content"]["raw"] = "<p>Edited in wp-admin</p>";
            site.Touch();

            WordPressRestConflictException conflict = ExpectConflict(() => EditThroughInterface(client, local));
            AssertBilingual(conflict, ConflictZh, ConflictEn);
            Assert.AreEqual(0, site.Writes, "No update may be sent after a conflict.");
            Assert.AreEqual("<p>Edited in wp-admin</p>", (string)site.Item["content"]["raw"]);
            Assert.AreEqual("<p>Writer edit</p>", local.Contents);
            Assert.AreEqual("本機標題", local.Title);
            Assert.AreEqual(revision, local.ETag, "The draft must keep its original revision so a later save is still checked.");
        }

        [TestMethod]
        public void ConflictIsNotAProviderErrorSoBlogEditDoesNotFallBackToNewPost()
        {
            var site = new FakeRestSite(isPage: false);
            WordPressRestClient client = site.CreateClient();
            BlogPost local = client.GetPost("1", "42");
            site.Item["title"]["raw"] = "Renamed remotely";

            WordPressRestConflictException conflict = ExpectConflict(() => EditThroughInterface(client, local));
            Assert.IsNotInstanceOfType(conflict, typeof(BlogClientProviderException));
            Assert.IsInstanceOfType(conflict, typeof(BlogClientException));
            Assert.AreEqual("42", conflict.PostId);
            Assert.AreEqual(0, site.Writes);
            Assert.AreEqual(0, site.Creates);
        }

        [TestMethod]
        public void EditableFieldChangesWithinTheSameModifiedSecondAreDetected()
        {
            var mutations = new Dictionary<string, Action<JObject>>
            {
                ["title"] = item => item["title"]["raw"] = "Other title",
                ["content"] = item => item["content"]["raw"] = "<p>Other</p>",
                ["excerpt"] = item => item["excerpt"]["raw"] = "Other excerpt",
                ["status"] = item => item["status"] = "pending",
                ["date_gmt"] = item => item["date_gmt"] = "2026-12-01T00:00:00",
                ["author"] = item => item["author"] = 9,
                ["slug"] = item => item["slug"] = "other-slug",
                ["password"] = item => item["password"] = "secret",
                ["comment_status"] = item => item["comment_status"] = "closed",
                ["ping_status"] = item => item["ping_status"] = "closed",
                ["featured_media"] = item => item["featured_media"] = 77,
                ["categories"] = item => item["categories"] = new JArray(5),
                ["tags"] = item => item["tags"] = new JArray(6),
                ["modified_gmt"] = item => item["modified_gmt"] = "2026-12-14T06:30:01"
            };

            foreach (KeyValuePair<string, Action<JObject>> mutation in mutations)
            {
                var site = new FakeRestSite(isPage: false);
                WordPressRestClient client = site.CreateClient();
                BlogPost local = client.GetPost("1", "42");
                mutation.Value(site.Item);

                ExpectConflict(() => EditThroughInterface(client, local), mutation.Key);
                Assert.AreEqual(0, site.Writes, "Remote change to " + mutation.Key + " must stop the update.");
            }
        }

        [TestMethod]
        public void PageParentAndOrderChangesAreDetected()
        {
            var mutations = new Dictionary<string, Action<JObject>>
            {
                ["parent"] = item => item["parent"] = 8,
                ["menu_order"] = item => item["menu_order"] = 3
            };
            foreach (KeyValuePair<string, Action<JObject>> mutation in mutations)
            {
                var site = new FakeRestSite(isPage: true);
                WordPressRestClient client = site.CreateClient();
                BlogPost local = client.GetPage("1", "42");
                mutation.Value(site.Item);

                ExpectConflict(() => EditPageThroughInterface(client, local), mutation.Key);
                Assert.AreEqual(0, site.Writes);
            }
        }

        [TestMethod]
        public void ForeignOrIncompleteRevisionStopsWithoutAnyRequest()
        {
            foreach (string revision in new[] { null, "", "\"atom-etag\"", "W/\"weak\"", "wp-rest:", "WP-REST:2026" })
            {
                var site = new FakeRestSite(isPage: false);
                WordPressRestClient client = site.CreateClient();
                var local = new BlogPost { Id = "42", Title = "Local", ETag = revision };
                local.SetContents("<p>Local</p>", string.Empty);

                BlogClientException stop = ExpectStop(() => EditThroughInterface(client, local), revision ?? "(null)");
                AssertBilingual(stop, RevisionZh, RevisionEn);
                Assert.AreEqual(0, site.Requests, "A draft without a REST revision must not reach the site: " + revision);
            }
        }

        [TestMethod]
        public void RevisionFromAnotherItemOrCollectionIsRejected()
        {
            var post = new FakeRestSite(isPage: false);
            string postRevision = post.CreateClient().GetPost("1", "42").ETag;

            // Same content and timestamp, different ID.
            var other = new FakeRestSite(isPage: false, id: 43);
            var copy = new BlogPost { Id = "43", Title = "草稿", ETag = postRevision };
            copy.SetContents("<p>Remote</p>", string.Empty);
            ExpectConflict(() => EditThroughInterface(other.CreateClient(), copy));
            Assert.AreEqual(0, other.Writes);

            // Same ID and fields, but a page instead of a post.
            var page = new FakeRestSite(isPage: true);
            var asPage = new BlogPost { Id = "42", IsPage = true, Title = "草稿", ETag = postRevision };
            asPage.SetContents("<p>Remote</p>", string.Empty);
            ExpectConflict(() => EditPageThroughInterface(page.CreateClient(), asPage));
            Assert.AreEqual(0, page.Writes);
        }

        [TestMethod]
        public void EditContextWithoutRawSourceCannotBeVerified()
        {
            var site = new FakeRestSite(isPage: false);
            WordPressRestClient client = site.CreateClient();
            BlogPost local = client.GetPost("1", "42");
            ((JObject)site.Item["content"]).Remove("raw");

            BlogClientException stop = ExpectStop(() => EditThroughInterface(client, local));
            AssertBilingual(stop, "原始內容", "did not return a writable source");
            Assert.AreEqual(0, site.Writes);
        }

        [TestMethod]
        public void DeletedRemoteItemStopsWithoutCreatingANewOne()
        {
            var site = new FakeRestSite(isPage: false);
            WordPressRestClient client = site.CreateClient();
            BlogPost local = client.GetPost("1", "42");
            site.Deleted = true;

            BlogClientException stop = ExpectStop(() => EditThroughInterface(client, local));
            AssertBilingual(stop, "找不到", "could not be found");
            Assert.AreEqual(0, site.Writes);
            Assert.AreEqual(0, site.Creates);
        }

        [TestMethod]
        public void SavedRevisionGuardsASecondStaleCopy()
        {
            var site = new FakeRestSite(isPage: false);
            WordPressRestClient client = site.CreateClient();
            BlogPost first = client.GetPost("1", "42");
            var second = (BlogPost)first.Clone();

            first.Contents = "<p>First window</p>";
            string revision;
            XmlDocument remote;
            Assert.IsTrue(((IBlogClient)client).EditPost("1", first, null, false, out revision, out remote));
            Assert.AreNotEqual(first.ETag, revision);
            Assert.AreEqual(1, site.Writes);

            second.Contents = "<p>Second window</p>";
            ExpectConflict(() => EditThroughInterface(client, second));
            Assert.AreEqual(1, site.Writes);
            Assert.AreEqual("<p>First window</p>", (string)site.Item["content"]["raw"]);

            // The bool overload stores the new revision on success, so the next save from the same window works.
            first.ETag = revision;
            first.Contents = "<p>First window again</p>";
            Assert.IsTrue(client.EditPost("1", first, null, false));
            Assert.AreEqual(2, site.Writes);
            Assert.AreNotEqual(revision, first.ETag);
        }

        [TestMethod]
        public void BoolOverloadKeepsRevisionWhenConflictStopsTheSave()
        {
            var site = new FakeRestSite(isPage: false);
            WordPressRestClient client = site.CreateClient();
            BlogPost local = client.GetPost("1", "42");
            string revision = local.ETag;
            site.Item["slug"] = "changed";

            ExpectConflict(() => client.EditPost("1", local, null, false));
            Assert.AreEqual(revision, local.ETag);
            Assert.AreEqual(0, site.Writes);
        }

        [TestMethod]
        public void ReopenedItemCanBeSavedAfterAConflict()
        {
            var site = new FakeRestSite(isPage: false);
            WordPressRestClient client = site.CreateClient();
            BlogPost local = client.GetPost("1", "42");
            local.Contents = "<p>Writer edit</p>";
            site.Item["content"]["raw"] = "<p>Remote edit</p>";
            site.Touch();
            ExpectConflict(() => EditThroughInterface(client, local));

            BlogPost reopened = client.GetPost("1", "42");
            Assert.AreEqual("<p>Remote edit</p>", reopened.Contents);
            reopened.Contents = "<p>Remote edit</p><p>Writer edit</p>";
            EditThroughInterface(client, reopened);
            Assert.AreEqual(1, site.Writes);
            Assert.AreEqual("<p>Remote edit</p><p>Writer edit</p>", (string)site.Item["content"]["raw"]);
        }

        [TestMethod]
        public void OfflineSnapshotKeepsRevisionAndStaleCacheIsRejected()
        {
            var site = new FakeRestSite(isPage: false);
            WordPressRestClient client = site.CreateClient();
            BlogPost cached = OfflineLibrarySnapshot.Deserialize(OfflineLibrarySnapshot.Serialize(client.GetPost("1", "42")));
            Assert.IsTrue(cached.ETag.StartsWith("wp-rest:", StringComparison.Ordinal));

            site.Item["content"]["raw"] = "<p>Changed after caching</p>";
            site.Touch();
            cached.Contents = "<p>Offline edit</p>";

            WordPressRestConflictException conflict = ExpectConflict(() => EditThroughInterface(client, cached));
            AssertBilingual(conflict, KeptZh, KeptEn);
            Assert.AreEqual(0, site.Writes);
            Assert.AreEqual("<p>Offline edit</p>", cached.Contents);
            Assert.AreEqual("<p>Changed after caching</p>", (string)site.Item["content"]["raw"]);
        }

        [TestMethod]
        public void OfflineSnapshotOfUnchangedItemCanBeSaved()
        {
            var site = new FakeRestSite(isPage: true);
            WordPressRestClient client = site.CreateClient();
            BlogPost cached = OfflineLibrarySnapshot.Deserialize(OfflineLibrarySnapshot.Serialize(client.GetPage("1", "42")));
            cached.Contents = "<p>Offline page edit</p>";

            EditPageThroughInterface(client, cached);
            Assert.AreEqual(1, site.Writes);
            Assert.AreEqual("<p>Offline page edit</p>", (string)site.Item["content"]["raw"]);
        }

        [TestMethod]
        public void ConflictMessagesFormatWithoutPlaceholders()
        {
            foreach (string name in new[] { "RestConflictMessage", "RestRevisionRequiredMessage",
                "RestSourceUnavailableMessage", "RestMissingItemMessage" })
            {
                var exception = new BlogClientException("WordPress", WordPressRestClientMessages(name));
                StringAssert.Contains(exception.Text, "\r\n");
                Assert.IsFalse(exception.Text.Contains("{") || exception.Text.Contains("}"), name);
                StringAssert.Contains(exception.Text, KeptZh);
                StringAssert.Contains(exception.Text, KeptEn);
            }
        }

        private static string WordPressRestClientMessages(string name)
        {
            FieldInfo field = typeof(WordPressRestClient).GetField(name, BindingFlags.Static | BindingFlags.NonPublic | BindingFlags.Public);
            Assert.IsNotNull(field, name);
            return (string)field.GetValue(null);
        }

        private static void EditThroughInterface(IBlogClient client, BlogPost post)
        {
            string etag;
            XmlDocument remote;
            client.EditPost("1", post, null, false, out etag, out remote);
        }

        private static void EditPageThroughInterface(IBlogClient client, BlogPost page)
        {
            string etag;
            XmlDocument remote;
            client.EditPage("1", page, false, out etag, out remote);
        }

        private static WordPressRestConflictException ExpectConflict(Action action, string context = "")
        {
            try
            {
                action();
            }
            catch (WordPressRestConflictException exception)
            {
                return exception;
            }
            Assert.Fail("Expected a WordPress REST conflict. " + context);
            return null;
        }

        // Stops that are not a remote change: no revision, no editable source, or a deleted item.
        private static BlogClientException ExpectStop(Action action, string context = "")
        {
            try
            {
                action();
            }
            catch (BlogClientException exception)
            {
                Assert.IsNotInstanceOfType(exception, typeof(BlogClientProviderException), context);
                Assert.IsNotInstanceOfType(exception, typeof(WordPressRestConflictException), context);
                return exception;
            }
            Assert.Fail("Expected the update to stop. " + context);
            return null;
        }

        private static void AssertBilingual(BlogClientException exception, string chinese, string english)
        {
            StringAssert.Contains(exception.Message, chinese);
            StringAssert.Contains(exception.Message, english);
            StringAssert.Contains(exception.Message, KeptZh);
            StringAssert.Contains(exception.Message, KeptEn);
        }

        // A single WordPress item served through RestOverride. Terms resolve to empty lists, so
        // fetched copies keep a revision; POST applies title and content and moves modified_gmt on.
        private sealed class FakeRestSite
        {
            private readonly bool _isPage;
            private readonly int _id;
            private int _second;

            internal FakeRestSite(bool isPage, int id = 42)
            {
                _isPage = isPage;
                _id = id;
                Item = new JObject
                {
                    ["id"] = id,
                    ["status"] = "draft",
                    ["modified_gmt"] = "2026-12-14T06:30:00",
                    ["date_gmt"] = "2026-12-13T05:00:00",
                    ["author"] = 1,
                    ["slug"] = "draft",
                    ["password"] = "",
                    ["comment_status"] = "open",
                    ["ping_status"] = "open",
                    ["featured_media"] = 0,
                    ["title"] = new JObject { ["raw"] = "草稿", ["rendered"] = "草稿" },
                    ["content"] = new JObject { ["raw"] = "<p>Remote</p>", ["rendered"] = "<p>Remote</p>" },
                    ["excerpt"] = new JObject { ["raw"] = "", ["rendered"] = "" },
                    ["categories"] = new JArray(),
                    ["tags"] = new JArray()
                };
                if (isPage)
                {
                    Item["parent"] = 0;
                    Item["menu_order"] = 0;
                    Item.Remove("categories");
                    Item.Remove("tags");
                }
            }

            internal JObject Item { get; }
            internal bool Deleted { get; set; }
            internal int Requests { get; private set; }
            internal int Writes { get; private set; }
            internal int Creates { get; private set; }

            private string Route
            {
                get { return (_isPage ? "pages/" : "posts/") + _id + "?context=edit"; }
            }

            internal void Touch()
            {
                Item["modified_gmt"] = "2026-12-14T06:" + (31 + _second++).ToString("00") + ":00";
            }

            internal WordPressRestClient CreateClient()
            {
                var client = new WordPressRestClient(new Uri("https://example.test/blog/wp-json/"), null);
                PropertyInfo mock = typeof(WordPressRestClient).GetProperty("RestOverride", BindingFlags.Instance | BindingFlags.NonPublic);
                Assert.IsNotNull(mock);
                mock.SetValue(client, new Func<string, string, JObject, JToken>(Handle), null);
                return client;
            }

            private JToken Handle(string method, string route, JObject body)
            {
                Requests++;
                if (method == "GET" && (route.StartsWith("categories?", StringComparison.Ordinal) ||
                    route.StartsWith("tags?", StringComparison.Ordinal)))
                    return new JArray();

                if (method == "POST" && (route == "posts?context=edit" || route == "pages?context=edit"))
                {
                    Creates++;
                    Assert.Fail("A conflict must never turn into a new item.");
                }

                Assert.AreEqual(Route, route);
                if (Deleted)
                    throw new BlogClientProviderException("rest_post_invalid_id", "Invalid post ID.");

                if (method == "POST")
                {
                    Writes++;
                    Item["title"]["raw"] = (string)body["title"];
                    Item["content"]["raw"] = (string)body["content"];
                    Item["status"] = (string)body["status"];
                    Touch();
                }
                else
                {
                    Assert.AreEqual("GET", method);
                }
                return Item.DeepClone();
            }
        }
    }
}
