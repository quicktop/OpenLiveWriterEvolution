// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.BlogClient.Clients
{
    // Update guard for WordPress REST items, including items reopened from the offline library.
    //
    // WordPress core does not send ETag headers for posts and pages and ignores If-Match and
    // If-Unmodified-Since on writes, so a conditional request cannot stop a stale update.
    // The client keeps its own revision token (see RestVersion): modified_gmt plus a digest of the
    // editable fields read with context=edit. Every update reads the current item first and stops
    // before sending the write if the token is missing, foreign or different.
    //
    // A short window between that read and the write remains; WordPress offers no atomic check.
    //
    // All errors here are BlogClientException, never BlogClientProviderException: Blog.EditPost
    // retries some provider errors as NewPost, which would create a duplicate instead of stopping.
    // The draft is saved locally before publishing starts, and the post's ETag only changes after
    // a successful write, so the local copy and its revision survive every stop below.
    public partial class WordPressRestClient
    {
        internal const string RestRevisionPrefix = "wp-rest:";

        internal const string RestConflictTitle = "WordPress 內容衝突 / WordPress content conflict";

        internal const string RestConflictMessage =
            "此項目在 WordPress 上已被修改，為避免覆寫站上較新的內容，已停止更新。本機草稿已保留，請從 WordPress 重新開啟此項目並比對您的修改。" +
            "{NL}The item changed on WordPress. The update was stopped so newer content on the site is not overwritten. " +
            "Your local draft was kept. Reopen the remote item and compare it with your local changes.";

        internal const string RestRevisionRequiredMessage =
            "無法確認此項目在 WordPress 上的版本，因此未送出更新。本機草稿已保留，請從 WordPress 重新開啟此項目後再儲存。" +
            "{NL}Reopen the item from WordPress before editing it. A writable source and revision are required. " +
            "No update was sent and your local draft was kept.";

        internal const string RestSourceUnavailableMessage =
            "WordPress 未提供此項目可編輯的原始內容與版本，無法確認是否會覆寫較新的內容，因此未送出更新。本機草稿已保留。" +
            "{NL}WordPress did not return a writable source and revision for this item, so the update was not sent. " +
            "Your local draft was kept.";

        internal const string RestMissingItemMessage =
            "在 WordPress 上找不到此項目，可能已被刪除，因此未送出更新。本機草稿已保留，請從遠端清單重新開啟後再儲存。" +
            "{NL}The item could not be found on WordPress. No update was sent and your local draft was kept. " +
            "Reopen it from the remote list before saving.";

        // Called before any request: rejects drafts without a REST revision, such as view-only
        // copies, drafts from another provider, or cache entries written before this format existed.
        private static void RequireRestRevision(BlogPost post)
        {
            if (!IsRestRevision(post.ETag))
                throw RestWriteError(RestRevisionRequiredMessage);
        }

        // Called with the item just read through context=edit, before the update is sent.
        private void EnsureRestRevisionCurrent(BlogPost post, JObject current, bool isPage)
        {
            string baseline = RestVersion(current, isPage);
            if (!IsRestRevision(baseline))
                throw RestWriteError(RestSourceUnavailableMessage);
            if (!string.Equals(post.ETag, baseline, StringComparison.Ordinal))
                throw new WordPressRestConflictException(post.Id);
        }

        private static BlogClientException RestMissingItemError()
        {
            return RestWriteError(RestMissingItemMessage);
        }

        private static bool IsRestRevision(string revision)
        {
            return !string.IsNullOrEmpty(revision) &&
                revision.StartsWith(RestRevisionPrefix, StringComparison.Ordinal) &&
                revision.Length > RestRevisionPrefix.Length;
        }
    }

    /// <summary>
    /// The WordPress item changed after it was opened or cached, so the update was not sent.
    /// The editor can catch this type to offer reopening the remote item; the local draft is kept.
    /// </summary>
    public sealed class WordPressRestConflictException : BlogClientException
    {
        internal WordPressRestConflictException(string postId)
            : base(WordPressRestClient.RestConflictTitle, WordPressRestClient.RestConflictMessage)
        {
            PostId = postId;
        }

        public string PostId { get; }
    }
}
