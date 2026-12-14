// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading;
using Newtonsoft.Json.Linq;
using NUnit.Framework;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.Tests.BlogClient
{
    /// <summary>
    /// Local tests for the Rust WordPress reader wiring. A fake invoker stands in for olw_wordpress.dll,
    /// so nothing here contacts a real site. 以假的呼叫器模擬 DLL，不連線到真實網站。
    /// </summary>
    [TestFixture]
    public class RustWordPressTests
    {
        private const string SiteKey = "https://wordpress-test.invalid/wp-json/";

        [Test]
        public void RustPage_MapsExactlyLikeTheCSharpTransport()
        {
            JArray items = Posts();
            JArray categories = new JArray(new JObject { ["id"] = 5, ["name"] = "軟體 &amp; 硬體", ["parent"] = 0 },
                new JObject { ["id"] = 7, ["name"] = "AI", ["parent"] = 5 });
            JArray tags = new JArray(new JObject { ["id"] = 9, ["name"] = "標籤" });

            WordPressRestClient csharp = CreateClient((method, route, body) =>
            {
                Assert.That(method, Is.EqualTo("GET"));
                if (route.StartsWith("posts?", StringComparison.Ordinal))
                    return items.DeepClone();
                if (route.StartsWith("categories?", StringComparison.Ordinal))
                    return categories.DeepClone();
                if (route.StartsWith("tags?", StringComparison.Ordinal))
                    return tags.DeepClone();
                throw new AssertionException("Unexpected route " + route);
            });
            BlogPost[] expected = csharp.FetchRestPage(1);

            WordPressRestClient rust = CreateClient(NoTransport);
            var reader = new RustWordPressReader((export, input) => export == RustWordPressReader.FetchExportName
                ? Page(1, true, items, categories, tags) : Ok());
            BlogPost[] actual = rust.FetchRestPage(1, reader, CancellationToken.None);

            Assert.That(actual.Length, Is.EqualTo(expected.Length));
            for (int i = 0; i < expected.Length; i++)
            {
                Assert.That(actual[i].Id, Is.EqualTo(expected[i].Id));
                Assert.That(actual[i].Title, Is.EqualTo(expected[i].Title));
                Assert.That(actual[i].Contents, Is.EqualTo(expected[i].Contents));
                Assert.That(actual[i].ETag, Is.EqualTo(expected[i].ETag), "the revision drives conflict checks and must match");
                Assert.That(actual[i].ETag, Is.Not.Empty);
                Assert.That(actual[i].Keywords, Is.EqualTo(expected[i].Keywords));
                Assert.That(actual[i].RestMetaJson, Is.EqualTo(expected[i].RestMetaJson));
                Assert.That(actual[i].Categories.Select(c => c.Id + "/" + c.Name + "/" + c.Parent),
                    Is.EqualTo(expected[i].Categories.Select(c => c.Id + "/" + c.Name + "/" + c.Parent)));
                Assert.That(actual[i].DatePublished, Is.EqualTo(expected[i].DatePublished));
            }
            Assert.That(actual[0].Categories[0].Name, Is.EqualTo("軟體 & 硬體"));
        }

        [Test]
        public void RustRequest_CarriesOnlyReadParametersAndStrippedApplicationPassword()
        {
            JObject sent = null;
            WordPressRestClient client = CreateClient(NoTransport, new Credentials("writer", "abcd efgh ijkl"));
            var reader = new RustWordPressReader((export, input) =>
            {
                Assert.That(export, Is.EqualTo(RustWordPressReader.FetchExportName));
                sent = JObject.Parse(Encoding.UTF8.GetString(input));
                return Page(3, false, new JArray(), new JArray(), new JArray());
            });

            Assert.That(client.FetchRestPage(3, reader, CancellationToken.None), Is.Empty);
            Assert.That(sent.Properties().Select(p => p.Name), Is.EquivalentTo(new[] { "root", "username", "password", "page", "ticket" }));
            Assert.That((string)sent["root"], Is.EqualTo(SiteKey));
            Assert.That((string)sent["username"], Is.EqualTo("writer"));
            Assert.That((string)sent["password"], Is.EqualTo("abcdefghijkl"));
            Assert.That((int)sent["page"], Is.EqualTo(3));
            Assert.That((long)sent["ticket"], Is.GreaterThan(0));
        }

        [Test]
        public void RustRequest_ClearsTheSerializedPasswordAfterTheCall()
        {
            byte[] seen = null;
            WordPressRestClient client = CreateClient(NoTransport);
            var reader = new RustWordPressReader((export, input) =>
            {
                seen = input;
                return Page(1, true, new JArray(), new JArray(), new JArray());
            });
            client.FetchRestPage(1, reader, CancellationToken.None);
            Assert.That(seen.All(b => b == 0), Is.True, "the UTF-8 request buffer holds the application password");
        }

        [Test]
        public void MissingCredentials_FailBeforeTheReaderIsCalled()
        {
            var client = CreateClient(NoTransport, null);
            var reader = new RustWordPressReader((export, input) => { throw new AssertionException("must not connect"); });
            Assert.Throws<BlogClientAuthenticationException>(() => client.FetchRestPage(1, reader, CancellationToken.None));
        }

        [Test]
        public void NoReader_FallsBackToTheCSharpTransport()
        {
            var routes = new List<string>();
            WordPressRestClient client = CreateClient((method, route, body) =>
            {
                routes.Add(method + " " + route);
                return new JArray();
            });
            Assert.That(client.FetchRestPage(2, null, CancellationToken.None), Is.Empty);
            Assert.That(routes, Is.EqualTo(new[] { "GET posts?context=edit&status=any&per_page=50&page=2" }));
        }

        [TestCase(6, typeof(BlogClientAuthenticationException))]
        [TestCase(7, typeof(BlogClientAccessDeniedException))]
        [TestCase(8, typeof(BlogClientProviderException))]
        [TestCase(9, typeof(BlogClientProviderException))]
        [TestCase(10, typeof(BlogClientProviderException))]
        [TestCase(3, typeof(BlogClientException))]
        [TestCase(4, typeof(BlogClientException))]
        [TestCase(12, typeof(BlogClientException))]
        [TestCase(14, typeof(OperationCanceledException))]
        [TestCase(-2, typeof(BlogClientException))]
        public void NativeStatusCodes_BecomeTransportExceptions(int code, Type expected)
        {
            WordPressRestClient client = CreateClient(NoTransport);
            var reader = new RustWordPressReader((export, input) => { throw new RustWordPressException(code); });
            Exception error = Assert.Catch(() => client.FetchRestPage(1, reader, CancellationToken.None));
            Assert.That(error, Is.InstanceOf(expected));
            Assert.That(error.Message, Does.Not.Contain("secret"));
        }

        [Test]
        public void Cancellation_ReturnsPromptlyAndSignalsTheSameTicket()
        {
            var cancelled = new ManualResetEventSlim();
            long fetchTicket = 0, cancelTicket = 0;
            var reader = new RustWordPressReader((export, input) =>
            {
                JObject request = JObject.Parse(Encoding.UTF8.GetString(input));
                if (export == RustWordPressReader.CancelExportName)
                {
                    cancelTicket = (long)request["ticket"];
                    cancelled.Set();
                    return Ok();
                }
                fetchTicket = (long)request["ticket"];
                cancelled.Wait(TimeSpan.FromSeconds(10));
                throw new RustWordPressException(14);
            });
            WordPressRestClient client = CreateClient(NoTransport);
            using (var source = new CancellationTokenSource(TimeSpan.FromMilliseconds(100)))
            {
                var watch = System.Diagnostics.Stopwatch.StartNew();
                Assert.Catch<OperationCanceledException>(() => client.FetchRestPage(1, reader, source.Token));
                Assert.That(watch.Elapsed, Is.LessThan(TimeSpan.FromSeconds(5)));
            }
            Assert.That(cancelled.Wait(TimeSpan.FromSeconds(5)), Is.True);
            Assert.That(cancelTicket, Is.EqualTo(fetchTicket));
        }

        [Test]
        public void AlreadyCancelled_NeverCallsTheReader()
        {
            var reader = new RustWordPressReader((export, input) => { throw new AssertionException("must not connect"); });
            using (var source = new CancellationTokenSource())
            {
                source.Cancel();
                Assert.Catch<OperationCanceledException>(() => CreateClient(NoTransport).FetchRestPage(1, reader, source.Token));
            }
        }

        [TestCase("not json")]
        [TestCase("[]")]
        [TestCase("{\"page\":1,\"editable\":true,\"items\":{},\"categories\":[],\"tags\":[]}")]
        [TestCase("{\"page\":2,\"editable\":true,\"items\":[],\"categories\":[],\"tags\":[]}")]
        [TestCase("{\"page\":1,\"editable\":\"yes\",\"items\":[],\"categories\":[],\"tags\":[]}")]
        [TestCase("{\"page\":1,\"editable\":true,\"items\":[1],\"categories\":[],\"tags\":[]}")]
        public void UnexpectedReaderOutput_IsRejected(string output)
        {
            var reader = new RustWordPressReader((export, input) => Encoding.UTF8.GetBytes(output));
            Assert.Catch<BlogClientException>(() => CreateClient(NoTransport).FetchRestPage(1, reader, CancellationToken.None));
        }

        [Test]
        public void TryLoad_ReturnsNullWithoutAUsableLibrary()
        {
            string folder = Path.Combine(Path.GetTempPath(), "Writer-Rust-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(folder);
            try
            {
                Assert.That(RustWordPressReader.TryLoad(folder), Is.Null, "missing DLL");
                Assert.That(RustWordPressReader.TryLoad(null), Is.Null);
                File.WriteAllBytes(Path.Combine(folder, RustWordPressReader.LibraryName), Encoding.ASCII.GetBytes("MZ not a library"));
                Assert.That(RustWordPressReader.TryLoad(folder), Is.Null, "invalid DLL");
            }
            finally
            {
                Directory.Delete(folder, true);
            }
        }

        [Test]
        public void DeployedLibrary_WhenPresent_ReportsTheReadOnlyAbi()
        {
            string folder = Path.GetDirectoryName(typeof(RustWordPressReader).Assembly.Location);
            if (IntPtr.Size != 4 || !File.Exists(Path.Combine(folder, RustWordPressReader.LibraryName)))
                Assert.Ignore("olw_wordpress.dll is not deployed next to the x86 test assembly.");
            RustWordPressReader reader = RustWordPressReader.TryLoad(folder);
            Assert.That(reader, Is.Not.Null);
            // An insecure address is rejected inside the DLL before any connection is attempted.
            Assert.Catch<BlogClientException>(() =>
                reader.FetchPage("http://example.test/wp-json/", "writer", "pw", 1, CancellationToken.None));
            Assert.Catch<BlogClientException>(() =>
                reader.FetchPage("https://user:pw@example.test/wp-json/", "writer", "pw", 1, CancellationToken.None));
        }

        private static JArray Posts()
        {
            return new JArray(Post(42, "<!-- wp:html --><p>內容</p><!-- /wp:html --><!--more--><p>更多</p>", new[] { 5, 7 }, new[] { 9 }),
                Post(43, "<p>Second</p>", new[] { 7 }, new int[0]));
        }

        private static JObject Post(int id, string content, int[] categories, int[] tags)
        {
            return new JObject
            {
                ["id"] = id,
                ["status"] = "draft",
                ["date_gmt"] = "2026-12-13T05:00:00",
                ["modified_gmt"] = "2026-12-14T06:30:00",
                ["modified"] = "2026-12-14T14:30:00",
                ["slug"] = "post-" + id,
                ["link"] = "https://wordpress-test.invalid/?p=" + id,
                ["title"] = new JObject { ["raw"] = "草稿 &amp; 文章 " + id, ["rendered"] = "x" },
                ["content"] = new JObject { ["raw"] = content, ["rendered"] = "<p>Rendered only</p>" },
                ["excerpt"] = new JObject { ["raw"] = "", ["rendered"] = "" },
                ["categories"] = new JArray(categories),
                ["tags"] = new JArray(tags),
                ["meta"] = new JObject { ["seo_title"] = "SEO" },
                ["featured_media"] = 0,
                ["author"] = 1,
                ["comment_status"] = "open",
                ["ping_status"] = "closed"
            };
        }

        private static byte[] Page(int page, bool editable, JArray items, JArray categories, JArray tags)
        {
            return Encoding.UTF8.GetBytes(new JObject
            {
                ["page"] = page,
                ["per_page"] = 50,
                ["editable"] = editable,
                ["items"] = items.DeepClone(),
                ["categories"] = categories.DeepClone(),
                ["tags"] = tags.DeepClone(),
                ["total_pages"] = null,
                ["has_more"] = false
            }.ToString());
        }

        private static byte[] Ok()
        {
            return Encoding.UTF8.GetBytes("{\"cancelled\":true}");
        }

        private static JToken NoTransport(string method, string route, JObject body)
        {
            throw new AssertionException("The C# transport must not be used: " + method + " " + route);
        }

        private static WordPressRestClient CreateClient(Func<string, string, JObject, JToken> request)
        {
            return CreateClient(request, new Credentials("writer", "secret pass"));
        }

        private static WordPressRestClient CreateClient(Func<string, string, JObject, JToken> request, IBlogCredentialsAccessor credentials)
        {
            var client = new WordPressRestClient(new Uri("https://example.test/blog/wp-json/"), credentials);
            PropertyInfo mock = typeof(WordPressRestClient).GetProperty("RestOverride", BindingFlags.Instance | BindingFlags.NonPublic);
            Assert.That(mock, Is.Not.Null);
            mock.SetValue(client, request, null);
            return client;
        }

        private sealed class Credentials : IBlogCredentialsAccessor
        {
            internal Credentials(string username, string password)
            {
                Username = username;
                Password = password;
            }

            public string Username { get; set; }
            public string Password { get; set; }
            public string[] CustomValues { get { return new string[0]; } }
            public string GetCustomValue(string name) { return null; }
            public void SetCustomValue(string name, string value) { }
            public ICredentialsDomain Domain { get { return null; } }
            public object TransientCredentials { get; set; }
        }
    }
}
