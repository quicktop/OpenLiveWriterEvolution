// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Reflection;
using System.Text;
using System.Threading;
using NUnit.Framework;
using OpenLiveWriter.BlogClient.Providers;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.PostEditor;

namespace OpenLiveWriter.Tests.PostEditor
{
    /// <summary>
    /// Covers BlogPost.RestFeaturedMediaId through cloning, cross-site reset and real
    /// .wpost files. Every file lives in a fresh temp folder; settings stay in memory.
    /// </summary>
    [TestFixture]
    public class RestDraftTests
    {
        private const string FeaturedStream = "RestFeaturedMediaId";
        private const string SourceBlogId = "rest-site-a";
        private static readonly Encoding Ucs16 = new UnicodeEncoding(false, true);

        private string _root;
        private int _fileCounter;

        [OneTimeSetUp]
        public void PrepareIsolatedEnvironment()
        {
            // PostEditorFile reads PostEditorPreferences, which needs ApplicationEnvironment.
            // ApplicationEnvironment.Initialize would write UserData next to the binaries and
            // redirect Trace into the Documents log, so only the fields we need are set, in memory.
            Assembly core = ReferencedAssembly("OpenLiveWriter.CoreServices");
            Type environment = core.GetType("OpenLiveWriter.CoreServices.ApplicationEnvironment", true);
            PropertyInfo settingsRoot = environment.GetProperty("PreferencesSettingsRoot", BindingFlags.Public | BindingFlags.Static);
            if (settingsRoot.GetValue(null) == null)
            {
                string isolatedInstall = Path.Combine(Path.GetTempPath(), "WriterRestDraftEnv-" + Guid.NewGuid().ToString("N"));
                object persister = Activator.CreateInstance(core.GetType("OpenLiveWriter.CoreServices.Settings.MemorySettingsPersister", true));
                object helper = Activator.CreateInstance(core.GetType("OpenLiveWriter.CoreServices.Settings.SettingsPersisterHelper", true), persister);
                SetStaticField(environment, "_preferencesSettingsRoot", helper);
                SetStaticField(environment, "_installationDirectory", isolatedInstall);
                SetStaticField(environment, "_myWeblogPostsFolder", Path.Combine(isolatedInstall, "My Weblog Posts"));
            }
        }

        [SetUp]
        public void SetUp()
        {
            _root = Path.Combine(Path.GetTempPath(), "WriterRestDraft-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_root);
            _fileCounter = 0;
        }

        [TearDown]
        public void TearDown()
        {
            try
            {
                if (Directory.Exists(_root))
                    Directory.Delete(_root, true);
            }
            catch (Exception e) when (e is IOException || e is UnauthorizedAccessException)
            {
                // a structured-storage handle can linger briefly; temp cleanup is best effort
            }
        }

        #region In-memory copy and reset

        [Test]
        public void MetaSurvivesDraftAndCacheAndClearsOnSiteChange()
        {
            var post = NewPost(0);
            post.RestMetaJson = "{\"title\":\"原文\"}";
            post.RestMetaChangesJson = "{\"title\":\"新標題\"}";
            var loaded = Load(Save(post)).BlogPost;
            var cached = OfflineLibrarySnapshot.Deserialize(OfflineLibrarySnapshot.Serialize(loaded));
            foreach (var item in new[] { loaded, cached, (BlogPost)post.Clone() })
            {
                Assert.AreEqual(post.RestMetaJson, item.RestMetaJson);
                Assert.AreEqual(post.RestMetaChangesJson, item.RestMetaChangesJson);
                item.ResetPostForNewBlog(new BlogClientOptions { SupportsPages = true });
                Assert.IsNull(item.RestMetaJson);
                Assert.IsNull(item.RestMetaChangesJson);
            }
        }

        [TestCase(null)]
        [TestCase("0")]
        [TestCase("42")]
        public void CloneAndCopyFromCarryFeaturedMediaId(string value)
        {
            int? id = ParseId(value);
            BlogPost source = NewPost(id);

            BlogPost clone = (BlogPost)source.Clone();
            Assert.That(clone.RestFeaturedMediaId, Is.EqualTo(id));

            BlogPost target = NewPost(99);
            target.CopyFrom(source);
            Assert.That(target.RestFeaturedMediaId, Is.EqualTo(id), "CopyFrom must also overwrite a stale target value, including null.");

            source.RestFeaturedMediaId = 7;
            Assert.That(clone.RestFeaturedMediaId, Is.EqualTo(id), "Clone must not alias the source post.");
        }

        [TestCase("0")]
        [TestCase("42")]
        public void ResetForNewBlogClearsFeaturedMediaButKeepsWriting(string value)
        {
            BlogPost post = NewPost(ParseId(value));
            post.Id = "123";
            post.ETag = "\"rest-version\"";
            post.Categories = new[] { new BlogPostCategory("5", "Site A only") };

            post.ResetPostForNewBlog(new BlogClientOptions { SupportsPages = true });

            Assert.That(post.RestFeaturedMediaId, Is.Null, "Media ids belong to the old site and must not be sent to the new one.");
            Assert.That(post.Id, Is.Empty);
            Assert.That(post.ETag, Is.Empty);
            Assert.That(post.Title, Is.EqualTo("草稿 Featured"));
            Assert.That(post.Contents, Does.Contain("台北"));
        }

        #endregion

        #region Real .wpost files

        [TestCase(null)]
        [TestCase("0")]
        [TestCase("42")]
        [TestCase("2147483647")]
        public void SaveAndReopenKeepsFeaturedMediaId(string value)
        {
            int? id = ParseId(value);
            BlogPost post = NewPost(id);
            post.Id = "321";
            post.ETag = "\"v1\"";
            string path = Save(post);

            Assert.That(PostEditorFile.IsValid(path), Is.True, "The file format CLSID must stay readable by existing Writer builds.");

            IBlogPostEditingContext loaded = Load(path);
            Assert.That(loaded.BlogId, Is.EqualTo(SourceBlogId));
            Assert.That(loaded.BlogPost.RestFeaturedMediaId, Is.EqualTo(id));
            Assert.That(loaded.BlogPost.Id, Is.EqualTo("321"));
            Assert.That(loaded.BlogPost.ETag, Is.EqualTo("\"v1\""));
            Assert.That(loaded.BlogPost.Title, Is.EqualTo(post.Title));
            Assert.That(loaded.BlogPost.Contents, Is.EqualTo(post.Contents));
        }

        [Test]
        public void ExplicitRemovalSurvivesRepeatedSaveAndReopen()
        {
            string path = Save(NewPost(0));

            IBlogPostEditingContext first = Load(path);
            first.LocalFile.SaveContentEditorFile(first, path, false);
            IBlogPostEditingContext second = Load(path);

            Assert.That(second.BlogPost.RestFeaturedMediaId, Is.EqualTo(0), "Zero means remove on the server and must not decay into null (leave untouched).");
        }

        [Test]
        public void CrossSiteResetOverwritesStoredFeaturedMediaInSameFile()
        {
            BlogPost post = NewPost(42);
            post.Id = "77";
            post.ETag = "\"site-a\"";
            string path = Save(post);

            IBlogPostEditingContext loaded = Load(path);
            loaded.BlogPost.ResetPostForNewBlog(new BlogClientOptions { SupportsPages = true });
            loaded.LocalFile.SaveContentEditorFile(loaded, path, false);

            IBlogPostEditingContext reopened = Load(path);
            Assert.That(reopened.BlogPost.RestFeaturedMediaId, Is.Null, "A stale media id from the old site must not come back from the existing stream.");
            Assert.That(reopened.BlogPost.Id, Is.Empty);
            Assert.That(reopened.BlogPost.ETag, Is.Empty);
            Assert.That(reopened.BlogPost.Contents, Is.EqualTo(post.Contents));
        }

        [Test]
        public void LegacyFileWithoutFeaturedStreamOpensAsUntouchedAndResaves()
        {
            BlogPost post = NewPost(42);
            string path = Save(post);
            WithStorage(path, (storage, type) => Invoke(type, storage, "DeleteElement", FeaturedStream));
            Assert.That(StreamExists(path, FeaturedStream), Is.False, "Test setup must produce a file shaped like one saved before this change.");

            IBlogPostEditingContext legacy = Load(path);
            Assert.That(legacy.BlogPost.RestFeaturedMediaId, Is.Null);
            Assert.That(legacy.BlogPost.Title, Is.EqualTo(post.Title));
            Assert.That(legacy.BlogPost.Contents, Is.EqualTo(post.Contents));

            legacy.LocalFile.SaveContentEditorFile(legacy, path, false);
            Assert.That(StreamExists(path, FeaturedStream), Is.True);
            Assert.That(Load(path).BlogPost.RestFeaturedMediaId, Is.Null);
        }

        [TestCase("")]
        [TestCase("abc")]
        [TestCase("-5")]
        [TestCase("99999999999")]
        [TestCase("4 2")]
        public void UnreadableStoredValueOpensAsUntouchedWithoutLosingPost(string raw)
        {
            BlogPost post = NewPost(42);
            string path = Save(post);
            WriteRawStream(path, FeaturedStream, raw);

            IBlogPostEditingContext loaded = null;
            Assert.DoesNotThrow(() => loaded = Load(path));
            Assert.That(loaded.BlogPost.RestFeaturedMediaId, Is.Null);
            Assert.That(loaded.BlogPost.Title, Is.EqualTo(post.Title));
            Assert.That(loaded.BlogPost.Contents, Is.EqualTo(post.Contents));
        }

        [TestCase("fa-IR")]
        [TestCase("ar-SA")]
        [TestCase("tr-TR")]
        public void SaveAndReopenIgnoresCurrentCulture(string cultureName)
        {
            CultureInfo previous = Thread.CurrentThread.CurrentCulture;
            try
            {
                Thread.CurrentThread.CurrentCulture = new CultureInfo(cultureName);
                string path = Save(NewPost(1234567));
                Assert.That(ReadRawStream(path, FeaturedStream), Is.EqualTo("1234567"));
                Assert.That(Load(path).BlogPost.RestFeaturedMediaId, Is.EqualTo(1234567));
            }
            finally
            {
                Thread.CurrentThread.CurrentCulture = previous;
            }
        }

        #endregion

        #region Helpers

        private static int? ParseId(string value)
        {
            return value == null ? (int?)null : int.Parse(value, CultureInfo.InvariantCulture);
        }

        private static BlogPost NewPost(int? featuredMediaId)
        {
            BlogPost post = new BlogPost();
            post.Title = "草稿 Featured";
            post.Contents = "<p>台北 &amp; O'Reilly</p><!--more--><p>延伸內容</p>";
            post.RestFeaturedMediaId = featuredMediaId;
            return post;
        }

        private string Save(BlogPost post)
        {
            string path = Path.Combine(_root, "draft" + (++_fileCounter).ToString(CultureInfo.InvariantCulture) + ".wpost");
            PostEditorFile file = PostEditorFile.CreateNew(new DirectoryInfo(_root));
            var context = new BlogPostEditingContext(SourceBlogId, post, file, null, string.Empty, null, null, null, null);
            file.SaveContentEditorFile(context, path, false);
            Assert.That(File.Exists(path), Is.True);
            return path;
        }

        private static IBlogPostEditingContext Load(string path)
        {
            // false keeps the shell recent-documents list untouched
            return PostEditorFile.GetExisting(new FileInfo(path)).Load(false);
        }

        private static Assembly ReferencedAssembly(string name)
        {
            AssemblyName reference = typeof(PostEditorFile).Assembly.GetReferencedAssemblies().First(a => a.Name == name);
            return Assembly.Load(reference);
        }

        private static void SetStaticField(Type type, string name, object value)
        {
            FieldInfo field = type.GetField(name, BindingFlags.NonPublic | BindingFlags.Static);
            Assert.That(field, Is.Not.Null, "Missing field " + type.Name + "." + name);
            field.SetValue(null, value);
        }

        private static object Invoke(Type type, object target, string method, params object[] args)
        {
            MethodInfo info = type.GetMethod(method, args.Select(a => a.GetType()).ToArray());
            Assert.That(info, Is.Not.Null, "Missing method " + type.Name + "." + method);
            try
            {
                return info.Invoke(target, args);
            }
            catch (TargetInvocationException e)
            {
                throw e.InnerException;
            }
        }

        private static void WithStorage(string path, Action<object, Type> action)
        {
            Assembly interop = ReferencedAssembly("OpenLiveWriter.Interop");
            Type storageType = interop.GetType("OpenLiveWriter.Interop.Com.StructuredStorage.Storage", true);
            Type modeType = interop.GetType("OpenLiveWriter.Interop.Com.StructuredStorage.StorageMode", true);
            object storage = Activator.CreateInstance(storageType, path, Enum.Parse(modeType, "Open"), true);
            try
            {
                action(storage, storageType);
                Invoke(storageType, storage, "Commit");
            }
            finally
            {
                ((IDisposable)storage).Dispose();
            }
        }

        private static Stream OpenStream(object storage, Type storageType, string name, string mode, bool writable)
        {
            Type modeType = storageType.Assembly.GetType("OpenLiveWriter.Interop.Com.StructuredStorage.StorageMode", true);
            MethodInfo open = storageType.GetMethod("OpenStream", new[] { typeof(string), modeType, typeof(bool) });
            try
            {
                return (Stream)open.Invoke(storage, new object[] { name, Enum.Parse(modeType, mode), writable });
            }
            catch (TargetInvocationException e)
            {
                throw e.InnerException;
            }
        }

        private static void WriteRawStream(string path, string name, string value)
        {
            WithStorage(path, (storage, type) =>
            {
                using (var writer = new StreamWriter(OpenStream(storage, type, name, "Create", true), Ucs16))
                    writer.Write(value);
            });
        }

        private static string ReadRawStream(string path, string name)
        {
            string value = null;
            WithStorage(path, (storage, type) =>
            {
                using (var reader = new StreamReader(OpenStream(storage, type, name, "Open", false), Ucs16))
                    value = reader.ReadToEnd();
            });
            return value;
        }

        private static bool StreamExists(string path, string name)
        {
            try
            {
                ReadRawStream(path, name);
                return true;
            }
            catch (Exception e) when (!(e is AssertionException))
            {
                return false;
            }
        }

        #endregion
    }
}
