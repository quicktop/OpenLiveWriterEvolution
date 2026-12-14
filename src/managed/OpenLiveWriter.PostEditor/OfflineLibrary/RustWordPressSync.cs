// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Threading;
using System.Threading.Tasks;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class WordPressSyncPage
    {
        internal readonly BlogPost[] Posts;
        internal readonly bool HasMore;

        internal WordPressSyncPage(BlogPost[] posts, bool? hasMore = null)
        {
            Posts = posts ?? Array.Empty<BlogPost>();
            HasMore = hasMore ?? (Posts.Length >= RustWordPressSync.PageSize);
        }
    }

    /// <summary>Progress or outcome of a WordPress cache sync. WordPress 快取同步的進度或結果。</summary>
    internal sealed class RustWordPressSyncResult
    {
        internal int PagesRead { get; set; }
        internal int ItemsRead { get; set; }

        /// <summary>The next page to read, or 0 when the last page was reached.</summary>
        internal int NextPage { get; set; }

        internal bool Cancelled { get; set; }
        internal Exception Error { get; set; }

        internal RustWordPressSyncResult Copy()
        {
            return (RustWordPressSyncResult)MemberwiseClone();
        }
    }

    /// <summary>
    /// Reads WordPress pages in the background and stores each one in the offline cache as soon as it arrives.
    /// Only started by an explicit user command; reads only; stops on the first error without retrying;
    /// and never writes to the cache after cancellation. Pending local drafts keep priority over the cache.
    /// 使用者明確操作才於背景逐頁讀取並更新離線快取；僅讀取、遇錯即停不重試、取消後不再寫入快取；本機待同步草稿優先。
    /// </summary>
    internal sealed class RustWordPressSync
    {
        internal const int PageSize = RustWordPressReader.PageSize;
        internal const int DefaultMaxPages = 20;

        private readonly Func<int, CancellationToken, WordPressSyncPage> _fetch;
        private readonly Action<BlogPost[]> _cache;

        internal RustWordPressSync(Func<int, CancellationToken, WordPressSyncPage> fetch, Action<BlogPost[]> cache)
        {
            if (fetch == null)
                throw new ArgumentNullException(nameof(fetch));
            if (cache == null)
                throw new ArgumentNullException(nameof(cache));
            _fetch = fetch;
            _cache = cache;
        }

        /// <summary>
        /// Creates the page reader for a WordPress REST account, or null for other accounts (XML-RPC and other
        /// platforms keep their existing behavior). olw_wordpress.dll is loaded from the application directory on
        /// first use; without it the C# REST transport reads the same page.
        /// </summary>
        internal static Func<int, CancellationToken, WordPressSyncPage> CreateFetch(WordPressRestClient client,
            Func<RustWordPressReader> reader = null)
        {
            if (client == null)
                return null;
            Func<RustWordPressReader> load = reader ?? (() => RustWordPressReader.Shared);
            return (page, cancel) =>
            {
                bool? hasMore;
                var posts = client.FetchRestPage(page, load(), cancel, out hasMore);
                return new WordPressSyncPage(posts, hasMore);
            };
        }

        internal async Task<RustWordPressSyncResult> RunAsync(int firstPage, int maxPages,
            IProgress<RustWordPressSyncResult> progress, CancellationToken cancel)
        {
            if (firstPage < 1)
                throw new ArgumentOutOfRangeException(nameof(firstPage));
            if (maxPages < 1)
                throw new ArgumentOutOfRangeException(nameof(maxPages));

            var result = new RustWordPressSyncResult { NextPage = firstPage };
            try
            {
                for (int offset = 0; offset < maxPages; offset++)
                {
                    int page = firstPage + offset;
                    cancel.ThrowIfCancellationRequested();
                    var batch = await WaitAsync(Task.Run(() => _fetch(page, cancel), cancel), cancel).ConfigureAwait(true)
                        ?? new WordPressSyncPage(null);
                    BlogPost[] posts = batch.Posts;
                    // A page that arrives after cancellation is discarded rather than cached.
                    cancel.ThrowIfCancellationRequested();
                    // The cache write itself is not interrupted, so a page is stored completely or not at all.
                    await Task.Run(() => _cache(posts), cancel).ConfigureAwait(true);
                    result.PagesRead++;
                    result.ItemsRead += posts.Length;
                    result.NextPage = batch.HasMore ? page + 1 : 0;
                    if (progress != null)
                        progress.Report(result.Copy());
                    cancel.ThrowIfCancellationRequested();
                    if (result.NextPage == 0)
                        break;
                }
            }
            catch (OperationCanceledException) when (cancel.IsCancellationRequested)
            {
                result.Cancelled = true;
            }
            catch (Exception error)
            {
                result.Error = error;
            }
            return result;
        }

        /// <summary>
        /// Returns as soon as <paramref name="cancel"/> fires. The C# transport cannot be interrupted, so its
        /// request finishes in the background and its result is ignored.
        /// </summary>
        private static async Task<T> WaitAsync<T>(Task<T> task, CancellationToken cancel)
        {
            var cancelled = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            using (cancel.Register(() => cancelled.TrySetResult(true)))
            {
                if (await Task.WhenAny(task, cancelled.Task).ConfigureAwait(true) != task)
                {
                    _ = task.ContinueWith(t => t.Exception, TaskContinuationOptions.OnlyOnFaulted);
                    throw new OperationCanceledException(cancel);
                }
            }
            return await task.ConfigureAwait(true);
        }
    }
}
