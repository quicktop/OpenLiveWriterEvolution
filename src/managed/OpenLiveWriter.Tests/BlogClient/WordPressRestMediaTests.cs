// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.IO;
using System.Reflection;
using Newtonsoft.Json.Linq;
using NUnit.Framework;
using OpenLiveWriter.Api;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.PostEditor;

namespace OpenLiveWriter.Tests.BlogClient
{
    [TestFixture]
    public class WordPressRestMediaTests
    {
        [Test]
        public void SearchesImagesWithLookaheadAndUsesOriginalUrlForMarkup()
        {
            var client = CreateClient((method, route, body) =>
            {
                Assert.That(method, Is.EqualTo("GET"));
                Assert.That(body, Is.Null);
                Assert.That(route, Is.EqualTo("media?media_type=image&orderby=id&order=desc&offset=2&per_page=3&search=%E8%B2%93%20%26%20%E7%8B%97"));
                JObject item = Media(7);
                item["source_url"] = "https://cdn.example.test/cat.png?a=1&b=2";
                item["alt_text"] = "Kitten \"&\" dog";
                item["media_details"] = new JObject
                {
                    ["sizes"] = new JObject
                    {
                        ["medium"] = new JObject { ["source_url"] = "https://cdn.example.test/cat-small.png" }
                    }
                };
                return new JArray(item, Media(6), Media(5));
            });

            WordPressMediaPage page = client.GetMediaPage(" 貓 & 狗 ", 2, 2);

            Assert.That(page.HasNextPage, Is.True);
            Assert.That(page.Items.Count, Is.EqualTo(2));
            Assert.That(page.Items[0].Title, Is.EqualTo("Cats & dogs"));
            Assert.That(page.Items[0].PreviewUrl.AbsoluteUri, Is.EqualTo("https://cdn.example.test/cat-small.png"));
            Assert.That(page.Items[0].ToImageHtml(), Is.EqualTo("<img src=\"https://cdn.example.test/cat.png?a=1&amp;b=2\" alt=\"Kitten &quot;&amp;&quot; dog\" />"));
        }

        [Test]
        public void LastPageSkipsUnusableSourceAndFallsBackToOriginalPreview()
        {
            JObject local = Media(7);
            local["source_url"] = "file:///C:/private.png";
            JObject image = Media(6);
            image["media_details"] = new JObject
            {
                ["sizes"] = new JObject
                {
                    ["medium"] = new JObject { ["source_url"] = "https://user:password@cdn.example.test/preview.png" }
                }
            };
            var client = CreateClient((method, route, body) => new JArray(local, image));

            WordPressMediaPage page = client.GetMediaPage(null, 1, 2);

            Assert.That(page.HasNextPage, Is.False);
            Assert.That(page.Items.Count, Is.EqualTo(1));
            Assert.That(page.Items[0].PreviewUrl, Is.EqualTo(page.Items[0].SourceUrl));
        }

        [Test]
        public void PublishingRetryReusesUploadsWhoseResponsesSucceededOrWereLost()
        {
            string directory = Path.Combine(Path.GetTempPath(), Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(directory);
            try
            {
                string first = Path.Combine(directory, "first.png");
                string second = Path.Combine(directory, "second.webp");
                File.WriteAllText(first, "first upload bytes");
                File.WriteAllText(second, "second upload bytes");
                var stored = new Dictionary<string, JObject>();
                int uploads = 0;

                Func<string, string, JObject, JToken> lookup = (method, route, body) =>
                {
                    Assert.That(method, Is.EqualTo("GET"));
                    Assert.That(route, Does.Match("^media\\?slug=olw-[a-f0-9]{64}$"));
                    return stored.TryGetValue(route, out JObject attachment) ? new JArray(attachment) : new JArray();
                };
                Func<string, string, string, JToken> upload = (route, path, mime) =>
                {
                    Assert.That(mime, Is.EqualTo(path == first ? "image/png" : "image/webp"));
                    JObject item = Media(++uploads);
                    item["slug"] = route.Substring("media?slug=".Length);
                    stored.Add(route, item);
                    if (path == second)
                        throw new IOException("The upload response was lost after WordPress created the attachment.");
                    return item;
                };

                var initial = CreateClient(lookup, upload);
                var firstContext = new UploadContext(first);
                var secondContext = new UploadContext(second);
                Assert.That(initial.DoBeforePublishUploadWork(firstContext), Is.EqualTo("https://cdn.example.test/1.png"));
                Assert.That(firstContext.Settings.GetInt("WordPressRestMediaId", 0), Is.EqualTo(1));
                Assert.Throws<IOException>(() => initial.DoBeforePublishUploadWork(secondContext));

                string unpackedPath = Path.Combine(directory, "second-2.webp");
                File.Move(second, unpackedPath);
                secondContext = new UploadContext(unpackedPath, "second.webp");
                var retry = CreateClient(lookup, upload);
                Assert.That(retry.DoBeforePublishUploadWork(firstContext), Is.EqualTo("https://cdn.example.test/1.png"));
                Assert.That(retry.DoBeforePublishUploadWork(secondContext), Is.EqualTo("https://cdn.example.test/2.png"));
                Assert.That(secondContext.Settings.GetInt("WordPressRestMediaId", 0), Is.EqualTo(2));
                Assert.That(uploads, Is.EqualTo(2));
            }
            finally
            {
                foreach (string path in Directory.GetFiles(directory))
                    File.Delete(path);
                Directory.Delete(directory);
            }
        }

        [Test]
        public void RetryUploadsWhenTheFirstRequestNeverCreatedTheAttachment()
        {
            string file = Path.GetTempFileName();
            try
            {
                int attempts = 0;
                string firstRoute = null;
                var client = CreateClient((method, route, body) => new JArray(), (route, path, mime) =>
                {
                    if (attempts++ == 0)
                    {
                        firstRoute = route;
                        throw new IOException("Upload disconnected before creation.");
                    }
                    Assert.That(route, Is.EqualTo(firstRoute));
                    return Media(4);
                });

                Assert.Throws<IOException>(() => client.UploadMedia(file));
                Assert.That(client.UploadMedia(file).Id, Is.EqualTo(4));
                Assert.That(attempts, Is.EqualTo(2));
            }
            finally
            {
                File.Delete(file);
            }
        }

        [Test]
        public void LookupFailurePreventsAnUploadWithUnknownPriorState()
        {
            string file = Path.GetTempFileName();
            try
            {
                var client = CreateClient((method, route, body) => new JObject(), (route, path, mime) =>
                {
                    Assert.Fail("The upload must wait for a successful lookup.");
                    return null;
                });

                Assert.Throws<BlogClientInvalidServerResponseException>(() => client.UploadMedia(file));
            }
            finally
            {
                File.Delete(file);
            }
        }

        private static WordPressRestClient CreateClient(Func<string, string, JObject, JToken> request,
            Func<string, string, string, JToken> upload = null)
        {
            var client = new WordPressRestClient(new Uri("https://example.test/wp-json/"), null);
            const BindingFlags flags = BindingFlags.Instance | BindingFlags.NonPublic;
            typeof(WordPressRestClient).GetProperty("RestOverride", flags).SetValue(client, request);
            typeof(WordPressRestClient).GetProperty("UploadOverride", flags).SetValue(client, upload);
            return client;
        }

        private static JObject Media(int id)
        {
            return new JObject
            {
                ["id"] = id,
                ["title"] = new JObject { ["rendered"] = "Cats &amp; dogs" },
                ["source_url"] = "https://cdn.example.test/" + id + ".png",
                ["media_type"] = "image",
                ["mime_type"] = "image/png"
            };
        }

        private sealed class UploadContext : IFileUploadContext
        {
            private readonly string _path;

            public UploadContext(string path, string preferredFileName = null)
            {
                _path = path;
                PreferredFileName = preferredFileName ?? Path.GetFileName(path);
            }

            public string BlogId => "test";
            public string PostId => null;
            public string PreferredFileName { get; }
            public FileUploadRole Role => FileUploadRole.InlineImage;
            public IProperties Settings { get; } = new BlogPostSettingsBag();
            public bool ForceDirectImageLink => false;
            public Stream GetContents() => File.OpenRead(_path);
            public string GetContentsLocalFilePath() => _path;
            public string FormatFileName(string fileName) => fileName;
        }
    }
}
