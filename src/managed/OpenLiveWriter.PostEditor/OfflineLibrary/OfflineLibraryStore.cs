// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Xml;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.HtmlParser.Parser;
using OpenLiveWriter.Interop.Com.StructuredStorage;

namespace OpenLiveWriter.PostEditor
{
    internal enum OfflinePostSource
    {
        Draft = 0,
        Recent = 1,
        WordPress = 2
    }

    internal sealed class OfflineLibraryEntry
    {
        internal string Key { get; set; }
        internal bool IsPage { get; set; }
        internal string Title { get; set; }
        internal DateTime DateUtc { get; set; }
        internal OfflinePostSource Source { get; set; }
        internal BlogPostCategory[] Categories { get; set; } = Array.Empty<BlogPostCategory>();

        internal bool MatchesFilters(OfflinePostSource? source, BlogPostCategory category)
        {
            return (!source.HasValue || Source == source.Value) && (category == null ||
                Categories.Any(candidate => BlogPostCategory.Equals(candidate, category, false)));
        }

        /// <summary>
        /// True for a pending draft whose WordPress copy is also cached. The draft takes priority;
        /// the cached remote version can only be viewed, not opened for editing.
        /// </summary>
        internal bool HasRemoteCopy { get; set; }
    }

    internal sealed class OfflineRemoteVersion
    {
        internal string Title { get; set; }
        internal string Preview { get; set; }
        internal DateTime DateUtc { get; set; }
        internal DateTime CachedUtc { get; set; }
    }

    internal sealed class OfflineLibraryStore
    {
        // Paths, titles, full text, categories and snapshots (including post passwords) are protected with DPAPI.
        private const int SchemaVersion = 4;
        private const int PreviewLimit = 16001;
        private const int TitleCacheLimit = 20000;
        private const string ProtectionCheck = "OpenLiveWriter offline library";
        private readonly string _databasePath;
        private readonly Func<FileInfo, PostInfo> _readPost;
        private readonly Func<FileInfo, BlogPostCategory[]> _readCategories;
        private readonly Dictionary<string, string> _titles = new Dictionary<string, string>(StringComparer.Ordinal);

        internal OfflineLibraryStore(string databasePath, Func<FileInfo, PostInfo> readPost = null,
            Func<FileInfo, BlogPostCategory[]> readCategories = null)
        {
            _databasePath = Path.GetFullPath(databasePath);
            _readPost = readPost ?? PostEditorFile.GetPostInfo;
            _readCategories = readCategories ?? ReadLocalCategories;
            Directory.CreateDirectory(Path.GetDirectoryName(_databasePath));
            using (var database = Open())
            {
                bool compact = false;
                database.InTransaction(() =>
                {
                    long oldVersion = database.Query("PRAGMA user_version", row => row.Integer(0))[0];
                    if (oldVersion == 3)
                    {
                        // Keep the protected cache. The next local scan fills in categories, while the remote snapshot
                        // already holds its categories and can be used until that item is refreshed.
                        database.Execute("ALTER TABLE local_posts ADD COLUMN categories_secret TEXT NOT NULL DEFAULT ''");
                        database.Execute("ALTER TABLE remote_posts ADD COLUMN categories_secret TEXT NOT NULL DEFAULT ''");
                    }
                    else if (oldVersion != SchemaVersion)
                    {
                        // Earlier versions kept plain text; the cache is rebuilt rather than converted.
                        compact = database.Query(@"SELECT count(*) FROM sqlite_master
                            WHERE type = 'table' AND name IN ('local_posts', 'remote_posts', 'library_meta')",
                            row => row.Integer(0))[0] > 0;
                        database.Execute("DROP TABLE IF EXISTS local_posts");
                        database.Execute("DROP TABLE IF EXISTS remote_posts");
                        database.Execute("DROP TABLE IF EXISTS library_meta");
                    }
                    database.Execute(@"CREATE TABLE IF NOT EXISTS local_posts (
                        path TEXT PRIMARY KEY NOT NULL, path_secret TEXT NOT NULL, site TEXT NOT NULL, is_page INTEGER NOT NULL,
                        post_id TEXT NOT NULL, pending INTEGER NOT NULL, title_secret TEXT NOT NULL,
                        body_secret TEXT NOT NULL, date_ticks INTEGER NOT NULL, file_size INTEGER NOT NULL,
                        categories_secret TEXT NOT NULL)");
                    database.Execute(@"CREATE INDEX IF NOT EXISTS local_site_identity
                        ON local_posts(site, is_page, post_id, pending)");
                    database.Execute(@"CREATE TABLE IF NOT EXISTS remote_posts (
                        site TEXT NOT NULL, is_page INTEGER NOT NULL, post_id TEXT NOT NULL,
                        title_secret TEXT NOT NULL, body_secret TEXT NOT NULL, date_ticks INTEGER NOT NULL,
                        cached_ticks INTEGER NOT NULL, payload_secret TEXT NOT NULL, categories_secret TEXT NOT NULL,
                        PRIMARY KEY (site, is_page, post_id))");
                    database.Execute(@"CREATE TABLE IF NOT EXISTS library_meta (
                        name TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)");
                    database.Execute("PRAGMA user_version = " + SchemaVersion);

                    // A cache copied from another Windows account or computer cannot be decrypted; discard it.
                    List<string> check = database.Query("SELECT value FROM library_meta WHERE name = 'protection'",
                        row => row.Text(0));
                    string text;
                    if (check.Count == 1 && OfflineLibraryProtector.TryUnprotect(check[0], out text) && text == ProtectionCheck)
                        return;
                    if (check.Count == 1)
                    {
                        DeleteCachedRows(database);
                        compact = true;
                    }
                    database.Execute("INSERT OR REPLACE INTO library_meta (name, value) VALUES ('protection', ?)",
                        OfflineLibraryProtector.Protect(ProtectionCheck));
                });
                if (compact)
                    database.Execute("VACUUM");
            }
        }

        internal int RefreshLocal(DirectoryInfo drafts, DirectoryInfo recent)
        {
            int skipped = 0;
            using (var database = Open())
            {
                database.InTransaction(() =>
                {
                    var previous = new Dictionary<string, LocalFileStamp>(StringComparer.Ordinal);
                    var stamps = database.Query(@"SELECT path, date_ticks, file_size, pending, categories_secret <> ''
                        FROM local_posts", row => new LocalFileStamp(row.Text(0), row.Integer(1), row.Integer(2),
                        row.Integer(3) != 0, row.Integer(4) != 0));
                    foreach (LocalFileStamp stamp in stamps)
                        previous.Add(stamp.Path, stamp);

                    skipped += IndexDirectory(database, drafts, true, previous);
                    skipped += IndexDirectory(database, recent, false, previous);
                    foreach (string deletedPath in previous.Keys)
                        database.Execute("DELETE FROM local_posts WHERE path = ?", deletedPath);
                });
            }
            return skipped;
        }

        // Draft filenames often contain the entire title. Index by a digest, never by plaintext.
        private static string PathKey(string path)
        {
            using (var hash = System.Security.Cryptography.SHA256.Create())
                return Convert.ToBase64String(hash.ComputeHash(System.Text.Encoding.UTF8.GetBytes(path)));
        }

        private int IndexDirectory(OfflineLibraryDatabase database, DirectoryInfo directory, bool pending,
            Dictionary<string, LocalFileStamp> previous)
        {
            int skipped = 0;
            FileInfo[] files;
            try
            {
                files = directory.GetFiles("*" + PostEditorFile.Extension, SearchOption.TopDirectoryOnly);
            }
            catch (DirectoryNotFoundException)
            {
                return 0;
            }
            foreach (FileInfo file in files)
            {
                if (!string.Equals(file.Extension, PostEditorFile.Extension, StringComparison.OrdinalIgnoreCase))
                    continue;
                LocalFileStamp oldStamp;
                string key = PathKey(file.FullName);
                previous.TryGetValue(key, out oldStamp);
                previous.Remove(key);
                long ticks;
                long size;
                PostInfo post;
                BlogPostCategory[] categories;
                try
                {
                    ticks = file.LastWriteTimeUtc.Ticks;
                    size = file.Length;
                    if (oldStamp != null && oldStamp.Ticks == ticks && oldStamp.Size == size && oldStamp.Pending == pending &&
                        oldStamp.HasCategories)
                        continue;
                    // Read metadata and body without opening the editor or extracting supporting files.
                    post = _readPost(file);
                    categories = _readCategories(file);
                }
                catch (Exception error) when (error is PostEditorStorageException || error is IOException ||
                    error is UnauthorizedAccessException || error is StorageException)
                {
                    // Keep the last good index entry while a file is locked or unreadable.
                    skipped++;
                    continue;
                }
                database.Execute(@"INSERT OR REPLACE INTO local_posts
                    (path, path_secret, site, is_page, post_id, pending, title_secret, body_secret, date_ticks, file_size,
                        categories_secret)
                    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
                    key, OfflineLibraryProtector.Protect(file.FullName), post.BlogId ?? string.Empty, post.IsPage, post.BlogPostId ?? string.Empty,
                    pending, OfflineLibraryProtector.Protect(post.Title ?? string.Empty),
                    OfflineLibraryProtector.Protect(ToSearchText(post.Contents)), ticks, size, ProtectCategories(categories));
            }
            return skipped;
        }

        internal void CacheRemotePage(string siteId, BlogPost[] posts)
        {
            if (string.IsNullOrEmpty(siteId))
                throw new ArgumentException("A WordPress site ID is required.", nameof(siteId));
            if (posts == null)
                throw new ArgumentNullException(nameof(posts));

            long cached = DateTime.UtcNow.Ticks;
            using (var database = Open())
            {
                database.InTransaction(() =>
                {
                    foreach (BlogPost post in posts)
                    {
                        if (post == null || string.IsNullOrEmpty(post.Id) || post.IsTemporary)
                            continue;
                        long date = post.DatePublished == DateTime.MinValue
                            ? 0 : post.DatePublished.ToUniversalTime().Ticks;
                        // The remote copy is kept even when a pending local draft has priority, so it can be compared.
                        database.Execute(@"INSERT OR REPLACE INTO remote_posts
                            (site, is_page, post_id, title_secret, body_secret, date_ticks, cached_ticks, payload_secret,
                                categories_secret)
                            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)", siteId, post.IsPage, post.Id,
                            OfflineLibraryProtector.Protect(post.Title ?? string.Empty),
                            OfflineLibraryProtector.Protect(ToSearchText(post.Contents)), date, cached,
                            OfflineLibraryProtector.Protect(OfflineLibrarySnapshot.Serialize(post)),
                            ProtectCategories(post.Categories));
                    }
                });
            }
        }

        internal List<OfflineLibraryEntry> Search(string siteId, string query, bool pendingOnly)
        {
            string[] terms = (query ?? string.Empty).Split((char[])null, StringSplitOptions.RemoveEmptyEntries);
            List<SearchRow> rows;
            using (var database = Open())
                rows = database.Query(@"
                    WITH entries AS (
                        SELECT path_secret AS entry_key, is_page, date_ticks,
                            CASE pending WHEN 1 THEN 0 ELSE 1 END AS source, title_secret, body_secret,
                            categories_secret, '' AS legacy_payload,
                            CASE WHEN pending = 1 AND post_id <> '' AND EXISTS (
                                SELECT 1 FROM remote_posts AS remote
                                WHERE remote.site = local.site AND remote.is_page = local.is_page
                                    AND remote.post_id = local.post_id) THEN 1 ELSE 0 END AS has_remote
                        FROM local_posts AS local
                        WHERE site = ?1 AND (pending = 1 OR post_id = '' OR NOT EXISTS (
                            SELECT 1 FROM local_posts AS draft
                            WHERE draft.site = local.site AND draft.is_page = local.is_page
                                AND draft.post_id = local.post_id AND draft.pending = 1))
                        UNION ALL
                        SELECT post_id, is_page, date_ticks, 2, title_secret, body_secret, categories_secret,
                            CASE WHEN categories_secret = '' THEN payload_secret ELSE '' END, 0
                        FROM remote_posts AS remote
                        WHERE site = ?1 AND NOT EXISTS (
                            SELECT 1 FROM local_posts AS draft
                            WHERE draft.site = remote.site AND draft.is_page = remote.is_page
                                AND draft.post_id = remote.post_id AND draft.pending = 1)
                    )
                    SELECT entry_key, is_page, date_ticks, source, title_secret,
                        CASE WHEN ?3 = 1 THEN body_secret ELSE '' END, has_remote,
                        categories_secret, legacy_payload
                    FROM entries
                    WHERE (?2 = 0 OR source = 0)",
                    row => new SearchRow
                    {
                        Entry = new OfflineLibraryEntry
                        {
                            IsPage = row.Integer(1) != 0,
                            DateUtc = new DateTime(row.Integer(2), DateTimeKind.Utc),
                            Source = (OfflinePostSource)row.Integer(3),
                            HasRemoteCopy = row.Integer(6) != 0
                        },
                        Key = row.Text(0),
                        TitleSecret = row.Text(4),
                        BodySecret = row.Text(5),
                        CategoriesSecret = row.Text(7),
                        LegacyPayload = row.Text(8)
                    }, siteId ?? string.Empty, pendingOnly, terms.Length > 0);

            // Text is decrypted in memory only; the body is decrypted only when the title does not match.
            var results = new List<OfflineLibraryEntry>();
            foreach (SearchRow row in rows)
            {
                string title = DecryptTitle(row.TitleSecret);
                if (title == null)
                    continue;
                row.Entry.Title = title;
                if (!terms.All(term => ContainsTerm(title, term)))
                {
                    string body;
                    if (!OfflineLibraryProtector.TryUnprotect(row.BodySecret, out body) ||
                        !terms.All(term => ContainsTerm(title, term) || ContainsTerm(body, term)))
                        continue;
                }
                string key = row.Key;
                if (row.Entry.Source != OfflinePostSource.WordPress && !OfflineLibraryProtector.TryUnprotect(row.Key, out key))
                    continue;
                row.Entry.Key = key;
                row.Entry.Categories = ReadCategories(row);
                results.Add(row.Entry);
            }
            results.Sort(CompareEntries);
            return results;
        }

        internal string GetPreview(string siteId, OfflineLibraryEntry entry)
        {
            using (var database = Open())
            {
                var rows = entry.Source == OfflinePostSource.WordPress
                    ? database.Query(@"SELECT body_secret FROM remote_posts
                        WHERE site = ? AND is_page = ? AND post_id = ?", row => row.Text(0),
                        siteId, entry.IsPage, entry.Key)
                    : database.Query("SELECT body_secret FROM local_posts WHERE site = ? AND path = ?",
                        row => row.Text(0), siteId, PathKey(entry.Key));
                return rows.Count == 0 ? string.Empty : Limit(OfflineLibraryProtector.Unprotect(rows[0]));
            }
        }

        /// <summary>
        /// Returns the cached WordPress version behind a pending local draft for read-only comparison,
        /// or null when no remote copy has been cached. Never connects to the site.
        /// </summary>
        internal OfflineRemoteVersion GetRemoteVersion(string siteId, OfflineLibraryEntry draft)
        {
            if (draft == null || draft.Source != OfflinePostSource.Draft)
                return null;
            using (var database = Open())
            {
                var rows = database.Query(@"SELECT remote.title_secret, remote.body_secret, remote.date_ticks,
                        remote.cached_ticks
                    FROM local_posts AS local JOIN remote_posts AS remote
                        ON remote.site = local.site AND remote.is_page = local.is_page AND remote.post_id = local.post_id
                    WHERE local.site = ? AND local.path = ? AND local.pending = 1 AND local.post_id <> ''",
                    row => new OfflineRemoteVersion
                    {
                        Title = OfflineLibraryProtector.Unprotect(row.Text(0)),
                        Preview = Limit(OfflineLibraryProtector.Unprotect(row.Text(1))),
                        DateUtc = new DateTime(row.Integer(2), DateTimeKind.Utc),
                        CachedUtc = new DateTime(row.Integer(3), DateTimeKind.Utc)
                    }, siteId ?? string.Empty, PathKey(draft.Key));
                return rows.Count == 0 ? null : rows[0];
            }
        }

        internal BlogPost GetRemotePost(string siteId, OfflineLibraryEntry entry)
        {
            if (entry.Source != OfflinePostSource.WordPress)
                throw new ArgumentException("The entry is not a cached WordPress post.", nameof(entry));
            using (var database = Open())
            {
                // A pending local draft has priority: its cached remote copy cannot be opened for editing.
                var rows = database.Query(@"SELECT payload_secret FROM remote_posts AS remote
                    WHERE site = ? AND is_page = ? AND post_id = ? AND NOT EXISTS (
                        SELECT 1 FROM local_posts AS draft
                        WHERE draft.site = remote.site AND draft.is_page = remote.is_page
                            AND draft.post_id = remote.post_id AND draft.pending = 1)",
                    row => row.Text(0), siteId, entry.IsPage, entry.Key);
                return rows.Count == 0
                    ? null
                    : OfflineLibrarySnapshot.Deserialize(OfflineLibraryProtector.Unprotect(rows[0]));
            }
        }

        /// <summary>
        /// Removes every cached title, body and WordPress snapshot for all sites. Local draft files are not touched.
        /// </summary>
        internal void ClearCache()
        {
            using (var database = Open())
            {
                database.InTransaction(() => DeleteCachedRows(database));
                // Rebuild the file so freed pages do not keep old ciphertext around.
                database.Execute("VACUUM");
            }
            lock (_titles)
                _titles.Clear();
        }

        private static void DeleteCachedRows(OfflineLibraryDatabase database)
        {
            database.Execute("DELETE FROM local_posts");
            database.Execute("DELETE FROM remote_posts");
        }

        private string DecryptTitle(string secret)
        {
            string title;
            lock (_titles)
            {
                if (_titles.TryGetValue(secret, out title))
                    return title;
            }
            if (!OfflineLibraryProtector.TryUnprotect(secret, out title))
                return null;
            lock (_titles)
            {
                if (_titles.Count >= TitleCacheLimit)
                    _titles.Clear();
                _titles[secret] = title;
            }
            return title;
        }

        private static int CompareEntries(OfflineLibraryEntry left, OfflineLibraryEntry right)
        {
            int result = (right.Source == OfflinePostSource.Draft).CompareTo(left.Source == OfflinePostSource.Draft);
            if (result == 0)
                result = right.DateUtc.Ticks.CompareTo(left.DateUtc.Ticks);
            if (result == 0)
                result = string.CompareOrdinal(left.Title, right.Title);
            if (result == 0)
                result = left.Source.CompareTo(right.Source);
            if (result == 0)
                result = string.CompareOrdinal(left.Key, right.Key);
            return result;
        }

        private static string Limit(string preview)
        {
            return preview.Length > PreviewLimit ? preview.Substring(0, PreviewLimit) : preview;
        }

        private static bool ContainsTerm(string text, string term)
        {
            return text.IndexOf(term, StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static string ToSearchText(string html)
        {
            return HtmlUtils.HTMLToPlainText(html ?? string.Empty) ?? string.Empty;
        }

        private static BlogPostCategory[] ReadLocalCategories(FileInfo file)
        {
            var categories = new List<BlogPostCategory>();
            using (var storage = new Storage(file.FullName, StorageMode.Open, false))
            {
                // Read only category metadata from the .wpost. Loading the post extracts attachments.
                ReadLocalCategories(storage, "Categories", categories);
                ReadLocalCategories(storage, "NewCategories", categories);
            }
            return categories.ToArray();
        }

        private static void ReadLocalCategories(Storage storage, string streamName, List<BlogPostCategory> categories)
        {
            try
            {
                using (Stream stream = storage.OpenStream(streamName, StorageMode.Open, false))
                using (XmlReader reader = XmlReader.Create(stream, new XmlReaderSettings { DtdProcessing = DtdProcessing.Prohibit }))
                {
                    while (reader.Read())
                    {
                        if (reader.NodeType == XmlNodeType.Element && reader.LocalName == "Category")
                            categories.Add(new BlogPostCategory(reader.GetAttribute("Id") ?? string.Empty,
                                reader.GetAttribute("Name") ?? string.Empty, reader.GetAttribute("Parent") ?? string.Empty));
                    }
                }
            }
            catch (StorageFileNotFoundException)
            {
                // Older .wpost files can omit category streams.
            }
            catch (XmlException)
            {
                // A damaged category stream should not hide an otherwise readable local draft.
            }
        }

        private static string ProtectCategories(BlogPostCategory[] categories)
        {
            var json = new JArray(categories.Where(category => category != null && !string.IsNullOrWhiteSpace(category.Name) &&
                !(category is BlogPostCategoryNone)).Select(category => new JObject
                {
                    ["id"] = category.Id,
                    ["name"] = category.Name,
                    ["parent"] = category.Parent
                }));
            return OfflineLibraryProtector.Protect(json.ToString(Newtonsoft.Json.Formatting.None));
        }

        private static BlogPostCategory[] ReadCategories(SearchRow row)
        {
            JToken categories;
            string text;
            if (OfflineLibraryProtector.TryUnprotect(row.CategoriesSecret, out text))
                categories = JArray.Parse(text);
            else if (OfflineLibraryProtector.TryUnprotect(row.LegacyPayload, out text))
                categories = JObject.Parse(text)["categories"];
            else
                categories = null;
            return categories == null ? Array.Empty<BlogPostCategory>() : categories.Select(category =>
                new BlogPostCategory(category.Value<string>("id") ?? string.Empty,
                    category.Value<string>("name") ?? string.Empty, category.Value<string>("parent") ?? string.Empty))
                .Where(category => !string.IsNullOrWhiteSpace(category.Name) && !BlogPostCategoryNone.IsCategoryNone(category)).ToArray();
        }

        private OfflineLibraryDatabase Open()
        {
            var database = new OfflineLibraryDatabase(_databasePath);
            try
            {
                // Overwrite deleted content instead of leaving it in free pages. Returns the new setting as a row.
                database.Query("PRAGMA secure_delete = ON", row => row.Integer(0));
                return database;
            }
            catch
            {
                database.Dispose();
                throw;
            }
        }

        private sealed class SearchRow
        {
            internal OfflineLibraryEntry Entry;
            internal string Key;
            internal string TitleSecret;
            internal string BodySecret;
            internal string CategoriesSecret;
            internal string LegacyPayload;
        }

        private sealed class LocalFileStamp
        {
            internal LocalFileStamp(string path, long ticks, long size, bool pending, bool hasCategories)
            {
                Path = path;
                Ticks = ticks;
                Size = size;
                Pending = pending;
                HasCategories = hasCategories;
            }

            internal string Path { get; }
            internal long Ticks { get; }
            internal long Size { get; }
            internal bool Pending { get; }
            internal bool HasCategories { get; }
        }
    }
}
