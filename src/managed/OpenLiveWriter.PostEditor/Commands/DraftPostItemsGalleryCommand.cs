// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using OpenLiveWriter.ApplicationFramework;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.Localization;

namespace OpenLiveWriter.PostEditor.Commands
{
    public sealed class DraftPostItemsGalleryCommand : DynamicCommandGallery
    {
        private readonly bool _isPost;
        private readonly Command[] _commands = new Command[PostListCache.MaxItems];
        private PostInfo[] _posts = new PostInfo[0];

        public DraftPostItemsGalleryCommand(CommandManager manager, bool isPost, Action<PostInfo> openPost)
            : base(isPost ? CommandId.OpenPostSplit : CommandId.OpenDraftSplit)
        {
            _isPost = isPost;
            var first = isPost ? CommandId.OpenPostMRU0 : CommandId.OpenDraftMRU0;
            for (int i = 0; i < _commands.Length; i++)
            {
                int index = i;
                var command = new Command(first + i);
                command.Execute += delegate
                {
                    if (index < _posts.Length)
                        openPost(_posts[index]);
                };
                _commands[i] = command;
            }

            // The array overload subscribes to StateChanged for title changes after a save.
            manager.Add(_commands);
            manager.Add(this);
        }

        public override void LoadItems()
        {
            items.Clear();
            selectedIndex = INVALID_INDEX;
            _posts = _isPost ? PostListCache.RecentPosts : PostListCache.Drafts;
            for (int i = 0; i < _commands.Length; i++)
            {
                Command command = _commands[i];
                command.Enabled = i < _posts.Length;
                if (!command.Enabled)
                    continue;

                PostInfo post = _posts[i];
                command.LabelTitle = post.Title;
                command.LabelDescription = post.BlogName;
                command.TooltipTitle = post.Title;
                command.TooltipDescription = post.BlogName;

                bool wordPress = false;
                Guid blogId;
                if (Guid.TryParse(post.BlogId, out blogId))
                {
                    using (var settings = BlogSettings.ForBlogId(post.BlogId))
                        wordPress = (settings.ClientType ?? String.Empty).Contains("WordPress");
                }
                command.LargeImage = wordPress ? Images.WordPressPost_LargeImage : Images.OtherBlogPost_LargeImage;
                items.Add(new GalleryItem(post.Title, null, command));
            }
            base.LoadItems();
        }
    }
}
