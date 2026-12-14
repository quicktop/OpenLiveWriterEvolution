// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Threading;
using Newtonsoft.Json.Linq;
using NUnit.Framework;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.PostEditor;

namespace OpenLiveWriter.Tests.PostEditor
{
    /// <summary>
    /// Background WordPress sync for the offline post library, using local fakes only.
    /// 離線文章中心的背景 WordPress 同步；僅使用本機模擬。
    /// </summary>
    [TestFixture]
    public class RustWordPressTests
    {
        [Test]
        public void Sync_CachesEachPageAsItArrivesAndStopsAtTheLastPage()
        {
            var fetched = new List<int>();
            var cached = new List<int>();
            var reports = new List<RustWordPressSyncResult>();
            var sync = new RustWordPressSync((page, cancel) =>
            {
                fetched.Add(page);
                return Posts(page, page < 3 ? RustWordPressSync.PageSize : 7);
            }, posts => cached.Add(posts.Length));

            RustWordPressSyncResult result = sync.RunAsync(1, 10, new Recorder(reports), CancellationToken.None).GetAwaiter().GetResult();

            Assert.That(fetched, Is.EqualTo(new[] { 1, 2, 3 }));
            Assert.That(cached, Is.EqualTo(new[] { 50, 50, 7 }));
            Assert.That(reports.Select(r => r.PagesRead), Is.EqualTo(new[] { 1, 2, 3 }), "the list is refreshed after every page");
            Assert.That(result.PagesRead, Is.EqualTo(3));
            Assert.That(result.ItemsRead, Is.EqualTo(107));
            Assert.That(result.NextPage, Is.EqualTo(0));
            Assert.That(result.Cancelled, Is.False);
            Assert.That(result.Error, Is.Null);
        }

        [Test]
        public void Sync_UsesServerPaginationEvenForShortPagesAndFullFinalPages()
        {
            var sync = new RustWordPressSync((page, cancel) =>
                new WordPressSyncPage(Posts(page, page == 1 ? 2 : 50).Posts, page == 1), posts => { });
            var result = sync.RunAsync(1, 5, null, CancellationToken.None).GetAwaiter().GetResult();
            Assert.That(result.Error, Is.Null);
            Assert.That(result.ItemsRead, Is.EqualTo(52));
            Assert.That(result.NextPage, Is.Zero);
        }

        [Test]
        public void Sync_StopsAtThePageLimitAndRemembersTheNextPage()
        {
            var sync = new RustWordPressSync((page, cancel) => Posts(page, RustWordPressSync.PageSize), posts => { });
            RustWordPressSyncResult result = sync.RunAsync(4, 2, null, CancellationToken.None).GetAwaiter().GetResult();
            Assert.That(result.PagesRead, Is.EqualTo(2));
            Assert.That(result.NextPage, Is.EqualTo(6));
        }

        [Test]
        public void Sync_StopsOnTheFirstErrorWithoutRetrying()
        {
            int calls = 0;
            int caches = 0;
            var sync = new RustWordPressSync((page, cancel) =>
            {
                calls++;
                if (page == 2)
                    throw new BlogClientAuthenticationException("401", "rejected");
                return Posts(page, RustWordPressSync.PageSize);
            }, posts => caches++);

            RustWordPressSyncResult result = sync.RunAsync(1, 10, null, CancellationToken.None).GetAwaiter().GetResult();

            Assert.That(calls, Is.EqualTo(2));
            Assert.That(caches, Is.EqualTo(1));
            Assert.That(result.Error, Is.InstanceOf<BlogClientAuthenticationException>());
            Assert.That(result.NextPage, Is.EqualTo(2), "the user can resume from the failed page");
        }

        [Test]
        public void Cancel_ReturnsPromptlyAndNeverCachesALatePage()
        {
            int caches = 0;
            var release = new ManualResetEventSlim();
            // Like the C# transport, this fetch ignores the token and finishes later.
            var sync = new RustWordPressSync((page, cancel) =>
            {
                release.Wait(TimeSpan.FromSeconds(10));
                return Posts(page, RustWordPressSync.PageSize);
            }, posts => Interlocked.Increment(ref caches));

            using (var source = new CancellationTokenSource(TimeSpan.FromMilliseconds(100)))
            {
                var watch = System.Diagnostics.Stopwatch.StartNew();
                RustWordPressSyncResult result = sync.RunAsync(1, 5, null, source.Token).GetAwaiter().GetResult();
                Assert.That(watch.Elapsed, Is.LessThan(TimeSpan.FromSeconds(5)));
                Assert.That(result.Cancelled, Is.True);
                Assert.That(result.PagesRead, Is.EqualTo(0));
            }
            release.Set();
            Thread.Sleep(200);
            Assert.That(caches, Is.EqualTo(0));
        }

        [Test]
        public void Cancel_BeforeStartDoesNotFetch()
        {
            var sync = new RustWordPressSync((page, cancel) => { throw new AssertionException("must not connect"); }, posts => { });
            using (var source = new CancellationTokenSource())
            {
                source.Cancel();
                Assert.That(sync.RunAsync(1, 5, null, source.Token).GetAwaiter().GetResult().Cancelled, Is.True);
            }
        }

        [Test]
        public void InvalidArguments_AreRejected()
        {
            Assert.Throws<ArgumentNullException>(() => new RustWordPressSync(null, posts => { }));
            Assert.Throws<ArgumentNullException>(() => new RustWordPressSync((page, cancel) => null, null));
            var sync = new RustWordPressSync((page, cancel) => null, posts => { });
            Assert.Throws<ArgumentOutOfRangeException>(() => sync.RunAsync(0, 1, null, CancellationToken.None).GetAwaiter().GetResult());
            Assert.Throws<ArgumentOutOfRangeException>(() => sync.RunAsync(1, 0, null, CancellationToken.None).GetAwaiter().GetResult());
            Assert.That(sync.RunAsync(1, 3, null, CancellationToken.None).GetAwaiter().GetResult().NextPage, Is.EqualTo(0),
                "a null page is treated as empty");
        }

        [Test]
        public void CreateFetch_IsNullForNonRestAccounts()
        {
            Assert.That(RustWordPressSync.CreateFetch(null), Is.Null, "XML-RPC accounts keep their existing behaviour");
        }

        [Test]
        public void CreateFetch_WithoutTheDll_UsesTheCSharpTransport()
        {
            var routes = new List<string>();
            WordPressRestClient client = CreateClient((method, route, body) =>
            {
                routes.Add(method + " " + route);
                return new JArray();
            });
            Func<int, CancellationToken, WordPressSyncPage> fetch = RustWordPressSync.CreateFetch(client, () => null);
            Assert.That(fetch(1, CancellationToken.None).Posts, Is.Empty);
            Assert.That(routes, Is.EqualTo(new[] { "GET posts?context=edit&status=any&per_page=50&page=1" }));
        }

        [Test]
        public void CreateFetch_WithTheReader_DoesNotUseTheCSharpTransport()
        {
            WordPressRestClient client = CreateClient((method, route, body) =>
            {
                throw new AssertionException("The C# transport must not be used.");
            });
            int loads = 0;
            var reader = new RustWordPressReader((export, input) => System.Text.Encoding.UTF8.GetBytes(
                "{\"page\":1,\"per_page\":50,\"editable\":true,\"items\":[],\"categories\":[],\"tags\":[],\"total_pages\":1,\"has_more\":false}"));
            Func<int, CancellationToken, WordPressSyncPage> fetch = RustWordPressSync.CreateFetch(client, () =>
            {
                loads++;
                return reader;
            });
            Assert.That(loads, Is.EqualTo(0), "the DLL is not loaded until the user asks to read WordPress");
            Assert.That(fetch(1, CancellationToken.None).Posts, Is.Empty);
            Assert.That(loads, Is.EqualTo(1));
        }

        [Test]
        public void Sync_WritesOnlyTheRemoteCacheOfTheOfflineLibrary()
        {
            string root = Path.Combine(Path.GetTempPath(), "Writer-Rust-同步-" + Guid.NewGuid().ToString("N"));
            DirectoryInfo drafts = Directory.CreateDirectory(Path.Combine(root, "Drafts"));
            DirectoryInfo recent = Directory.CreateDirectory(Path.Combine(root, "Recent Posts"));
            try
            {
                var store = new OfflineLibraryStore(Path.Combine(root, "Library.sqlite3"));
                store.RefreshLocal(drafts, recent);
                var sync = new RustWordPressSync((page, cancel) => Posts(page, 2), posts => store.CacheRemotePage("site-1", posts));

                RustWordPressSyncResult result = sync.RunAsync(1, 5, null, CancellationToken.None).GetAwaiter().GetResult();

                Assert.That(result.Error, Is.Null);
                List<OfflineLibraryEntry> entries = store.Search("site-1", "同步", false);
                Assert.That(entries.Select(e => e.Key), Is.EquivalentTo(new[] { "101", "102" }));
                Assert.That(entries.All(e => e.Source == OfflinePostSource.WordPress), Is.True);
                Assert.That(store.Search("site-2", string.Empty, false), Is.Empty);
                Assert.That(drafts.GetFiles(), Is.Empty, "no local draft file is created or changed");
                Assert.That(recent.GetFiles(), Is.Empty);
            }
            catch (DllNotFoundException)
            {
                Assert.Ignore("The Windows system SQLite component is not available.");
            }
            finally
            {
                Directory.Delete(root, true);
            }
        }

        private static WordPressSyncPage Posts(int page, int count)
        {
            return new WordPressSyncPage(Enumerable.Range(1, count).Select(index =>
            {
                var post = new BlogPost
                {
                    Id = (page * 100 + index).ToString(System.Globalization.CultureInfo.InvariantCulture),
                    Title = "同步文章 " + page + "-" + index,
                    DatePublished = new DateTime(2026, 12, 1, 0, 0, 0, DateTimeKind.Utc).AddMinutes(index)
                };
                post.SetContents("<p>內容 " + index + "</p>", string.Empty);
                return post;
            }).ToArray());
        }

        private static WordPressRestClient CreateClient(Func<string, string, JObject, JToken> request)
        {
            var client = new WordPressRestClient(new Uri("https://example.test/blog/wp-json/"), new Credentials());
            PropertyInfo mock = typeof(WordPressRestClient).GetProperty("RestOverride", BindingFlags.Instance | BindingFlags.NonPublic);
            Assert.That(mock, Is.Not.Null);
            mock.SetValue(client, request, null);
            return client;
        }

        private sealed class Recorder : IProgress<RustWordPressSyncResult>
        {
            private readonly List<RustWordPressSyncResult> _reports;

            internal Recorder(List<RustWordPressSyncResult> reports)
            {
                _reports = reports;
            }

            public void Report(RustWordPressSyncResult value)
            {
                _reports.Add(value);
            }
        }

        private sealed class Credentials : OpenLiveWriter.BlogClient.IBlogCredentialsAccessor
        {
            public string Username { get; set; } = "writer";
            public string Password { get; set; } = "app pass";
            public string[] CustomValues { get { return new string[0]; } }
            public string GetCustomValue(string name) { return null; }
            public void SetCustomValue(string name, string value) { }
            public OpenLiveWriter.BlogClient.ICredentialsDomain Domain { get { return null; } }
            public object TransientCredentials { get; set; }
        }
    }
}
