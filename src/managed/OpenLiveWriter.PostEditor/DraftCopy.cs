using System;
using System.IO;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.PostEditor.SupportingFiles;

namespace OpenLiveWriter.PostEditor
{
    internal static class DraftCopy
    {
        // The supplied context must be freshly loaded from disk/cache, never the open editor.
        internal static IBlogPostEditingContext Create(IBlogPostEditingContext snapshot, DirectoryInfo drafts, string prefix)
        {
            var post = (BlogPost)snapshot.BlogPost.Clone();
            post.Title = prefix + post.Title;
            post.Id = post.Permalink = post.Slug = post.ETag = post.ContentsVersionSignature = String.Empty;
            post.RestDraftKey = Guid.NewGuid();
            post.RestMetaJson = post.RestMetaChangesJson = null;
            post.AtomRemotePost = null;
            post.DatePublished = post.DatePublishedOverride = DateTime.MinValue;
            post.IsTemporary = false;
            post.PingUrlsSent = post.PingUrlsPending = new string[0];

            // Retain the attachment bytes and edits but allocate a separate upload destination.
            var files = (SupportingFileService)snapshot.SupportingFileService;
            foreach (string id in files.GetFileFactoryIds())
                files.GetFileFactory(id).ForgetUploadDestinations();
            foreach (BlogPostImageData image in snapshot.ImageDataList)
                image.UploadInfo = new BlogPostImageServiceUploadInfo();

            return new BlogPostEditingContext(snapshot.BlogId, post, PostEditorFile.CreateNew(drafts),
                null, String.Empty, snapshot.SupportingFileStorage, snapshot.ImageDataList, snapshot.ExtensionDataList, files);
        }
    }
}
