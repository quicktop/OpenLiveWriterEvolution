using System;
using System.IO;
using NUnit.Framework;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.PostEditor;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture]
    public class DraftCopyTests
    {
        [TestCase(false)]
        [TestCase(true)]
        public void CopyPreservesContentButCannotUpdateOrScheduleTheOriginal(bool page)
        {
            new RestDraftTests().PrepareIsolatedEnvironment();
            var original = new BlogPost { Title = "草稿", Id = "123", Slug = "initial", IsPage = page,
                ETag = "version", RestFeaturedMediaId = 42, Permalink = "https://example.invalid/initial",
                DatePublishedOverride = DateTime.UtcNow.AddDays(1), Contents = "<P>test</P>\r\n<!--more--><p>end</p>" };
            var drafts = new DirectoryInfo(Path.GetTempPath());
            var source = new BlogPostEditingContext("site", original, PostEditorFile.CreateNew(drafts), null, "old",
                null, null, null, null);
            var copy = DraftCopy.Create(source, drafts, "副本 ");
            Assert.AreNotSame(source.LocalFile, copy.LocalFile);
            Assert.IsTrue(copy.BlogPost.IsNew);
            Assert.AreEqual(page, copy.BlogPost.IsPage);
            Assert.AreEqual(original.Contents, copy.BlogPost.Contents);
            Assert.AreEqual("副本 草稿", copy.BlogPost.Title);
            Assert.AreEqual(42, copy.BlogPost.RestFeaturedMediaId);
            Assert.AreNotEqual(original.RestDraftKey, copy.BlogPost.RestDraftKey);
            Assert.IsEmpty(copy.BlogPost.ETag);
            Assert.IsEmpty(copy.BlogPost.Slug);
            Assert.IsEmpty(copy.ServerSupportingFileDirectory);
            Assert.IsFalse(copy.BlogPost.HasDatePublishedOverride);
            Assert.IsTrue(original.HasDatePublishedOverride);
            Assert.AreEqual("123", original.Id);
        }
    }
}
