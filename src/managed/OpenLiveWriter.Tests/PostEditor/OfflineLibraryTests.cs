// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using NUnit.Framework;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.PostEditor;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture]
    public class OfflineLibraryTests
    {
        private string _root;
        private string _database;
        private DirectoryInfo _drafts;
        private DirectoryInfo _recent;
        private Dictionary<string, PostInfo> _metadata;
        private Dictionary<string, BlogPostCategory[]> _categories;
        private OfflineLibraryStore _store;
        private int _readCount;

        [SetUp]
        public void SetUp()
        {
            _root = Path.Combine(Path.GetTempPath(), "Writer-文章庫-" + Guid.NewGuid().ToString("N"));
            _drafts = Directory.CreateDirectory(Path.Combine(_root, "Drafts"));
            _recent = Directory.CreateDirectory(Path.Combine(_root, "Recent Posts"));
            _database = Path.Combine(_root, "Index.sqlite3");
            _metadata = new Dictionary<string, PostInfo>();
            _categories = new Dictionary<string, BlogPostCategory[]>();
            _readCount = 0;
            _store = new OfflineLibraryStore(_database, file =>
            {
                _readCount++;
                PostInfo post;
                if (!_metadata.TryGetValue(file.FullName, out post))
                    throw new IOException("Test file is unreadable.");
                return post;
            }, file => _categories[file.FullName]);
        }

        [TearDown]
        public void TearDown()
        {
            Directory.Delete(_root, true);
        }

        [Test]
        public void LocalIndexReadsOnlyChangedFilesAndRemovesDeletedFiles()
        {
            string draftPath = WriteLocal(_drafts, "離線草稿", "site", "", false, "<p>台北 %_ O'Reilly</p>");
            string publishedPath = WriteLocal(_recent, "Published", "site", "42", false, "<p>Archived</p>");
            WriteLocal(_drafts, "Another site", "other", "", false, "<p>台北</p>");

            Assert.That(_store.RefreshLocal(_drafts, _recent), Is.EqualTo(0));
            Assert.That(_readCount, Is.EqualTo(3));
            Assert.That(_store.Search("site", "台北 %_ o'reilly", false).Single().Key, Is.EqualTo(draftPath));
            Assert.That(_store.Search("site", "%_missing", false), Is.Empty);
            Assert.That(_store.Search("site", "", true).Single().Source, Is.EqualTo(OfflinePostSource.Draft));
            Assert.That(_store.Search("site", "archived", false).Single().Source, Is.EqualTo(OfflinePostSource.Recent));

            _store.RefreshLocal(_drafts, _recent);
            Assert.That(_readCount, Is.EqualTo(3));

            File.AppendAllText(draftPath, "Changed length");
            _metadata[draftPath].Contents = "<p>Updated text</p>";
            File.Delete(publishedPath);
            _store.RefreshLocal(_drafts, _recent);

            Assert.That(_readCount, Is.EqualTo(4));
            Assert.That(_store.Search("site", "updated text", false).Single().Key, Is.EqualTo(draftPath));
            Assert.That(_store.Search("site", "archived", false), Is.Empty);
            Assert.That(File.ReadAllText(draftPath), Is.EqualTo("Original fileChanged length"));
        }

        [Test]
        public void RemoteRefreshPreservesPendingDraftAndScopesIdentityBySiteAndType()
        {
            string pending = WriteLocal(_drafts, "Unsynced", "site", "42", false, "<p>Local edits</p>");
            WriteLocal(_recent, "Published copy", "site", "42", false, "<p>Previously uploaded</p>");
            _store.CacheRemotePage("site", new[] { Remote("42", "First server copy") });
            OfflineLibraryEntry beforeDraft = _store.Search("site", "", false).Single();

            _store.RefreshLocal(_drafts, _recent);
            _store.CacheRemotePage("site", new[] { Remote("42", "New server copy"), Remote("42", "Server page", true) });
            _store.CacheRemotePage("other", new[] { Remote("42", "Other site") });

            Assert.That(_store.GetRemotePost("site", beforeDraft), Is.Null);
            Assert.That(_store.Search("site", "", false).Select(entry => entry.Title),
                Is.EquivalentTo(new[] { "Unsynced", "Server page" }));
            Assert.That(_store.Search("other", "", false).Single().Title, Is.EqualTo("Other site"));
            Assert.That(File.ReadAllText(pending), Is.EqualTo("Original file"));

            File.Delete(pending);
            _store.RefreshLocal(_drafts, _recent);
            OfflineLibraryEntry refreshed = _store.Search("site", "new server", false).Single();
            Assert.That(_store.GetRemotePost("site", refreshed).Title, Is.EqualTo("New server copy"));
        }

        [Test]
        public void FullTextSearchMatchesKeywordsAcrossTitleAndBodyBeyondThePreview()
        {
            string padding = new string('a', 17000);
            string path = WriteLocal(_drafts, "Local origin", "site", "", false, "<p>" + padding + "</p><p>台南速報 %_</p>");
            BlogPost server = Remote("12", "Server origin");
            server.SetContents("<p>" + padding + "</p>", "<p>台南速報 %_</p><script>ignored-script</script>");
            _store.RefreshLocal(_drafts, _recent);
            _store.CacheRemotePage("site", new[] { server });

            List<OfflineLibraryEntry> results = _store.Search("site", "台南速報 ORIGIN %_", false);
            Assert.That(results.Select(entry => entry.Key), Is.EquivalentTo(new[] { path, "12" }));
            foreach (OfflineLibraryEntry entry in results)
                Assert.That(_store.GetPreview("site", entry), Does.Not.Contain("台南速報"));
            Assert.That(_store.Search("site", "ignored-script origin", false), Is.Empty);
            Assert.That(_store.Search("other", "台南速報 origin", false), Is.Empty);
        }

        [Test]
        public void CategoryAndSourceFiltersUseVisibleCopiesAndKeepCategoryNamesEncrypted()
        {
            var draftCategory = new BlogPostCategory("3", "CategorySecret-本機");
            var serverCategory = new BlogPostCategory("5", "CategorySecret-遠端");
            var sameNameDifferentId = new BlogPostCategory("31", draftCategory.Name);
            string draft = WriteLocal(_drafts, "Local draft", "site", "41", false, "Local text", draftCategory);
            string published = WriteLocal(_recent, "Recent post", "site", "42", false, "Published text", sameNameDifferentId);
            BlogPost protectedRemote = Remote("41", "Server copy");
            protectedRemote.Categories = new[] { serverCategory };
            BlogPost availableRemote = Remote("43", "Another server post");
            availableRemote.Categories = new[] { serverCategory };
            _store.RefreshLocal(_drafts, _recent);
            _store.CacheRemotePage("site", new[] { protectedRemote, availableRemote });

            List<OfflineLibraryEntry> results = new OfflineLibraryStore(_database).Search("site", "", false);
            Assert.That(results.Where(entry => entry.MatchesFilters(OfflinePostSource.Draft, draftCategory))
                .Select(entry => entry.Key), Is.EqualTo(new[] { draft }));
            Assert.That(results.Where(entry => entry.MatchesFilters(null, sameNameDifferentId))
                .Select(entry => entry.Key), Is.EqualTo(new[] { published }));
            Assert.That(results.Where(entry => entry.MatchesFilters(null, serverCategory))
                .Select(entry => entry.Key), Is.EqualTo(new[] { "43" }));
            Assert.That(results.Where(entry => entry.MatchesFilters(OfflinePostSource.WordPress, draftCategory)), Is.Empty);
            AssertDatabaseDoesNotContain(_database, draftCategory.Name, serverCategory.Name, "CategorySecret");
        }

        [Test]
        public void LocalCategoriesAreReadFromSavedPostFiles()
        {
            new RestDraftTests().PrepareIsolatedEnvironment();
            var category = new BlogPostCategory("4", "已設定 & 分類", "2");
            var newCategory = new BlogPostCategory("新分類");
            var post = new BlogPost
            {
                Title = "Offline draft", Contents = "<p>Body</p>", Categories = new[] { category }, NewCategories = new[] { newCategory }
            };
            var localFile = PostEditorFile.CreateNew(_drafts);
            var context = new BlogPostEditingContext("site", post, localFile, null, string.Empty, null, null, null, null);
            string path = Path.Combine(_drafts.FullName, "saved.wpost");
            localFile.SaveContentEditorFile(context, path, false);
            var store = new OfflineLibraryStore(_database);

            Assert.That(store.RefreshLocal(_drafts, _recent), Is.Zero);
            OfflineLibraryEntry entry = store.Search("site", "body", false).Single();
            Assert.That(entry.Key, Is.EqualTo(path));
            Assert.That(entry.MatchesFilters(OfflinePostSource.Draft, category), Is.True);
            Assert.That(entry.MatchesFilters(OfflinePostSource.Draft, newCategory), Is.True);
        }

        [Test]
        public void RemoteSnapshotReopensWithHtmlAndMetadataWhilePreviewIsPlainText()
        {
            BlogPost post = Remote("42", "繁體文章 🌿", true);
            post.SetContents("<p>第一段 &amp; 內容</p><script>hiddenScript</script><img src='https://example.test/image'>", "<p>延伸閱讀</p>");
            post.DatePublished = new DateTime(2026, 12, 14, 10, 15, 0, DateTimeKind.Utc);
            post.DatePublishedOverride = post.DatePublished;
            post.PageParent = new PostIdAndNameField("17", "Parent page");
            post.Author = new PostIdAndNameField("7", "Author");
            post.Categories = new[] { new BlogPostCategory("3", "分類", "1") };
            post.PingUrlsSent = new[] { "https://example.test/ping" };
            post.RestFeaturedMediaId = 29;
            post.ETag = "\"test\"";
            post.Slug = "example";
            post.Password = "post-password";
            _store.CacheRemotePage("site", new[] { post });

            var reopenedLibrary = new OfflineLibraryStore(_database);
            OfflineLibraryEntry entry = reopenedLibrary.Search("site", "延伸閱讀", false).Single();
            string preview = reopenedLibrary.GetPreview("site", entry);
            Assert.That(preview, Does.Contain("第一段 & 內容").And.Contain("延伸閱讀"));
            Assert.That(preview, Does.Not.Contain("hiddenScript").And.Not.Contain("https://"));

            BlogPost reopened = reopenedLibrary.GetRemotePost("site", entry);
            Assert.That(reopened.Id, Is.EqualTo(post.Id));
            Assert.That(reopened.Title, Is.EqualTo(post.Title));
            Assert.That(reopened.MainContents, Is.EqualTo(post.MainContents));
            Assert.That(reopened.ExtendedContents, Is.EqualTo(post.ExtendedContents));
            Assert.That(reopened.DatePublished, Is.EqualTo(post.DatePublished));
            Assert.That(reopened.DatePublished.Kind, Is.EqualTo(DateTimeKind.Utc));
            Assert.That(reopened.DatePublishedOverride, Is.EqualTo(post.DatePublishedOverride));
            Assert.That(reopened.IsPage, Is.True);
            Assert.That(reopened.PageParent.Id, Is.EqualTo("17"));
            Assert.That(reopened.Author.Id, Is.EqualTo("7"));
            Assert.That(reopened.Categories.Single().Parent, Is.EqualTo("1"));
            Assert.That(reopened.PingUrlsSent, Is.EqualTo(post.PingUrlsSent));
            Assert.That(reopened.RestFeaturedMediaId, Is.EqualTo(post.RestFeaturedMediaId));
            Assert.That(reopened.ETag, Is.EqualTo(post.ETag));
            Assert.That(reopened.Slug, Is.EqualTo(post.Slug));
            Assert.That(reopened.Password, Is.EqualTo(post.Password));
        }

        [Test]
        public void LockedFileKeepsItsPreviousPendingEntryUntilItCanBeIndexed()
        {
            string path = WriteLocal(_drafts, "Pending draft", "site", "42", false, "<p>Local edits</p>");
            _store.RefreshLocal(_drafts, _recent);
            _metadata.Remove(path);
            File.AppendAllText(path, "Changed but locked");
            _store.CacheRemotePage("site", new[] { Remote("42", "Server copy") });

            Assert.That(_store.RefreshLocal(_drafts, _recent), Is.EqualTo(1));
            Assert.That(_store.Search("site", "", false).Single().Title, Is.EqualTo("Pending draft"));
        }

        [Test]
        public void FailedTransactionRollsBackAllWrites()
        {
            using (var database = new OfflineLibraryDatabase(_database))
            {
                database.Execute("CREATE TABLE transaction_test (value TEXT NOT NULL)");
                Assert.Throws<IOException>(() => database.InTransaction(() =>
                {
                    database.Execute("INSERT INTO transaction_test VALUES (?)", "will roll back");
                    database.Execute("INSERT INTO missing_table VALUES (?)", "error");
                }));
                Assert.That(database.Query("SELECT value FROM transaction_test", row => row.Text(0)), Is.Empty);
            }
        }

        [Test]
        public void CacheStoresTitlesTextAndPasswordsOnlyAsDpapiCiphertext()
        {
            WriteLocal(_drafts, "LocalTitleSecret", "site", "", false, "<p>LocalBodySecret 草稿內文</p>");
            BlogPost post = Remote("77", "RemoteTitleSecret 標題");
            post.SetContents("<p>RemoteBodySecret 遠端內文</p>", "<p>RemoteExtendedSecret</p>");
            post.Password = "PasswordSecret-密碼";
            _store.RefreshLocal(_drafts, _recent);
            _store.CacheRemotePage("site", new[] { post });

            AssertDatabaseDoesNotContain(_database, "LocalTitleSecret", "LocalBodySecret", "草稿內文", "RemoteTitleSecret",
                "RemoteBodySecret", "遠端內文", "RemoteExtendedSecret", "PasswordSecret", "密碼");

            Assert.That(_store.Search("site", "localbodysecret", false).Single().Title, Is.EqualTo("LocalTitleSecret"));
            OfflineLibraryEntry remote = _store.Search("site", "遠端內文", false).Single();
            Assert.That(remote.Title, Is.EqualTo("RemoteTitleSecret 標題"));
            Assert.That(_store.GetPreview("site", remote), Does.Contain("RemoteBodySecret"));
            Assert.That(new OfflineLibraryStore(_database).GetRemotePost("site", remote).Password,
                Is.EqualTo("PasswordSecret-密碼"));
        }

        [Test]
        public void ProtectorRoundTripsUnicodeAndRejectsTamperedValues()
        {
            foreach (string value in new[] { string.Empty, "繁體 🌿 text" })
            {
                string protectedValue = OfflineLibraryProtector.Protect(value);
                Assert.That(protectedValue, Does.Not.Contain("繁體"));
                Assert.That(OfflineLibraryProtector.Unprotect(protectedValue), Is.EqualTo(value));
            }
            Assert.That(OfflineLibraryProtector.Protect("same"), Is.Not.EqualTo(OfflineLibraryProtector.Protect("same")));

            byte[] tampered = Convert.FromBase64String(OfflineLibraryProtector.Protect("value"));
            tampered[tampered.Length - 1] ^= 0xFF;
            Assert.Throws<CryptographicException>(() => OfflineLibraryProtector.Unprotect(Convert.ToBase64String(tampered)));
            Assert.Throws<CryptographicException>(() => OfflineLibraryProtector.Unprotect("not base64!"));
            string ignored;
            Assert.That(OfflineLibraryProtector.TryUnprotect(string.Empty, out ignored), Is.False);
        }

        [Test]
        public void ClearCacheRemovesEveryCachedEntryButKeepsLocalFiles()
        {
            string draft = WriteLocal(_drafts, "Draft", "site", "42", false, "<p>Local edits</p>");
            _store.RefreshLocal(_drafts, _recent);
            _store.CacheRemotePage("site", new[] { Remote("42", "Server copy"), Remote("43", "Other server post") });
            _store.CacheRemotePage("other", new[] { Remote("1", "Other site post") });
            OfflineLibraryEntry remote = _store.Search("site", "other server", false).Single();

            _store.ClearCache();

            Assert.That(_store.Search("site", "", false), Is.Empty);
            Assert.That(_store.Search("other", "", false), Is.Empty);
            Assert.That(_store.GetRemotePost("site", remote), Is.Null);
            Assert.That(File.ReadAllText(draft), Is.EqualTo("Original file"));

            int reads = _readCount;
            _store.RefreshLocal(_drafts, _recent);
            Assert.That(_readCount, Is.EqualTo(reads + 1));
            Assert.That(_store.Search("site", "", false).Single().Key, Is.EqualTo(draft));
        }

        [Test]
        public void PendingDraftHasPriorityWhileCachedRemoteVersionStaysViewable()
        {
            string conflicted = WriteLocal(_drafts, "Local draft", "site", "42", false, "<p>Local edits</p>");
            string standalone = WriteLocal(_drafts, "New draft", "site", "", false, "<p>Not published</p>");
            WriteLocal(_recent, "Recent copy", "site", "50", false, "<p>Published</p>");
            _store.RefreshLocal(_drafts, _recent);
            DateTime before = DateTime.UtcNow.AddMinutes(-1);
            BlogPost server = Remote("42", "Server title");
            server.SetContents("<p>Server edits</p>", string.Empty);
            _store.CacheRemotePage("site", new[] { server, Remote("50", "Server 50") });

            List<OfflineLibraryEntry> entries = _store.Search("site", "", false);
            OfflineLibraryEntry draft = entries.Single(entry => entry.Key == conflicted);
            Assert.That(entries.Take(2).All(entry => entry.Source == OfflinePostSource.Draft), Is.True);
            Assert.That(entries.Any(entry => entry.Source == OfflinePostSource.WordPress && entry.Key == "42"), Is.False);
            Assert.That(draft.HasRemoteCopy, Is.True);
            Assert.That(entries.Single(entry => entry.Key == standalone).HasRemoteCopy, Is.False);
            Assert.That(entries.Where(entry => entry.Source != OfflinePostSource.Draft).All(entry => !entry.HasRemoteCopy), Is.True);
            Assert.That(_store.Search("site", "", true).Select(entry => entry.Key), Is.EquivalentTo(new[] { conflicted, standalone }));

            Assert.That(_store.GetPreview("site", draft), Does.Contain("Local edits"));
            OfflineRemoteVersion remote = _store.GetRemoteVersion("site", draft);
            Assert.That(remote.Title, Is.EqualTo("Server title"));
            Assert.That(remote.Preview, Does.Contain("Server edits").And.Not.Contain("Local edits"));
            Assert.That(remote.CachedUtc, Is.GreaterThan(before).And.LessThanOrEqualTo(DateTime.UtcNow));
            Assert.That(_store.GetRemoteVersion("other", draft), Is.Null);
            Assert.That(_store.GetRemoteVersion("site", entries.Single(entry => entry.Key == standalone)), Is.Null);

            var remoteEntry = new OfflineLibraryEntry { Key = "42", Source = OfflinePostSource.WordPress };
            Assert.That(_store.GetRemotePost("site", remoteEntry), Is.Null, "A pending draft blocks editing the remote copy.");
        }

        [Test]
        public void LegacyPlaintextCacheIsDiscardedAndCompacted()
        {
            string legacy = Path.Combine(_root, "Legacy.sqlite3");
            using (var database = new OfflineLibraryDatabase(legacy))
            {
                database.Execute(@"CREATE TABLE remote_posts (site TEXT NOT NULL, is_page INTEGER NOT NULL,
                    post_id TEXT NOT NULL, title TEXT NOT NULL, preview TEXT NOT NULL, search_text TEXT NOT NULL,
                    date_ticks INTEGER NOT NULL, payload TEXT NOT NULL, PRIMARY KEY (site, is_page, post_id))");
                database.Execute("INSERT INTO remote_posts VALUES ('site', 0, '9', ?, ?, ?, 0, ?)",
                    "LegacyTitleSecret", "LegacyBodySecret", "LEGACYBODYSECRET", "{\"password\":\"LegacyPasswordSecret\"}");
            }

            var store = new OfflineLibraryStore(legacy);

            Assert.That(store.Search("site", "", false), Is.Empty);
            AssertDatabaseDoesNotContain(legacy, "LegacyTitleSecret", "LegacyBodySecret", "LEGACYBODYSECRET", "LegacyPasswordSecret");
            store.CacheRemotePage("site", new[] { Remote("9", "Rebuilt") });
            Assert.That(new OfflineLibraryStore(legacy).Search("site", "", false).Single().Title, Is.EqualTo("Rebuilt"));
        }

        [Test]
        public void VersionThreeProtectedCacheKeepsRemoteTextAndCategoriesDuringUpgrade()
        {
            string original = Path.Combine(_root, "VersionThree.sqlite3");
            var category = new BlogPostCategory("9", "LegacyCategorySecret");
            BlogPost post = Remote("14", "Existing cache");
            post.Categories = new[] { category };
            using (var database = new OfflineLibraryDatabase(original))
            {
                database.Execute(@"CREATE TABLE local_posts (path TEXT PRIMARY KEY NOT NULL, path_secret TEXT NOT NULL,
                    site TEXT NOT NULL, is_page INTEGER NOT NULL, post_id TEXT NOT NULL, pending INTEGER NOT NULL,
                    title_secret TEXT NOT NULL, body_secret TEXT NOT NULL, date_ticks INTEGER NOT NULL, file_size INTEGER NOT NULL)");
                database.Execute(@"CREATE TABLE remote_posts (site TEXT NOT NULL, is_page INTEGER NOT NULL, post_id TEXT NOT NULL,
                    title_secret TEXT NOT NULL, body_secret TEXT NOT NULL, date_ticks INTEGER NOT NULL, cached_ticks INTEGER NOT NULL,
                    payload_secret TEXT NOT NULL, PRIMARY KEY (site, is_page, post_id))");
                database.Execute("CREATE TABLE library_meta (name TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)");
                database.Execute("INSERT INTO library_meta VALUES ('protection', ?)",
                    OfflineLibraryProtector.Protect("OpenLiveWriter offline library"));
                database.Execute("INSERT INTO remote_posts VALUES ('site', 0, '14', ?, ?, 0, 0, ?)",
                    OfflineLibraryProtector.Protect(post.Title), OfflineLibraryProtector.Protect("Existing text"),
                    OfflineLibraryProtector.Protect(OfflineLibrarySnapshot.Serialize(post)));
                database.Execute("PRAGMA user_version = 3");
            }

            var store = new OfflineLibraryStore(original);
            OfflineLibraryEntry entry = store.Search("site", "existing text", false).Single();
            Assert.That(entry.MatchesFilters(OfflinePostSource.WordPress, category), Is.True);
            Assert.That(store.GetRemotePost("site", entry).Title, Is.EqualTo(post.Title));
            AssertDatabaseDoesNotContain(original, category.Name, post.Title, "Existing text");
        }

        [Test]
        public void CacheThatCannotBeDecryptedByThisUserIsDiscarded()
        {
            _store.CacheRemotePage("site", new[] { Remote("1", "Copied from another account") });
            using (var database = new OfflineLibraryDatabase(_database))
                database.Execute("UPDATE library_meta SET value = ? WHERE name = 'protection'",
                    Convert.ToBase64String(Encoding.UTF8.GetBytes("foreign DPAPI blob")));

            var reopened = new OfflineLibraryStore(_database);

            Assert.That(reopened.Search("site", "", false), Is.Empty);
            reopened.CacheRemotePage("site", new[] { Remote("2", "Fresh copy") });
            Assert.That(new OfflineLibraryStore(_database).Search("site", "", false).Single().Title, Is.EqualTo("Fresh copy"));
        }

        private static void AssertDatabaseDoesNotContain(string path, params string[] values)
        {
            byte[] bytes;
            using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
            using (var copy = new MemoryStream())
            {
                stream.CopyTo(copy);
                bytes = copy.ToArray();
            }
            foreach (string value in values)
            {
                foreach (Encoding encoding in new[] { Encoding.UTF8, Encoding.Unicode })
                    Assert.That(IndexOf(bytes, encoding.GetBytes(value)), Is.EqualTo(-1),
                        "Plain text found in the cache: " + value + " (" + encoding.WebName + ")");
            }
        }

        private static int IndexOf(byte[] haystack, byte[] needle)
        {
            for (int i = 0; i <= haystack.Length - needle.Length; i++)
            {
                int j = 0;
                while (j < needle.Length && haystack[i + j] == needle[j])
                    j++;
                if (j == needle.Length)
                    return i;
            }
            return -1;
        }

        private string WriteLocal(DirectoryInfo directory, string title, string site, string id, bool isPage, string html,
            params BlogPostCategory[] categories)
        {
            string path = Path.Combine(directory.FullName, title + ".wpost");
            File.WriteAllText(path, "Original file");
            _metadata[path] = new PostInfo { Id = path, Title = title, BlogId = site, BlogPostId = id, IsPage = isPage, Contents = html };
            _categories[path] = categories;
            return path;
        }

        private static BlogPost Remote(string id, string title, bool isPage = false)
        {
            return new BlogPost { Id = id, Title = title, IsPage = isPage, Contents = "<p>Remote body</p>" };
        }
    }
}
