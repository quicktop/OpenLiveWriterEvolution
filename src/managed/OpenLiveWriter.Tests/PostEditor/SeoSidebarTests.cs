// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Concurrent;
using System.Diagnostics;
using System.Globalization;
using System.Threading;
using System.Windows.Forms;
using Newtonsoft.Json.Linq;
using NUnit.Framework;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.PostEditor;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture, Apartment(ApartmentState.STA)]
    public class SeoSidebarTests
    {
        [Test]
        public void SavesTypedChangesAndRestoresOnlyTheSelectedField()
        {
            using (var panel = new SeoPanel())
            using (var ui = new UiCallbacks())
            {
                const string original = "{\"_yoast_wpseo_title\":\"Original\",\"featured\":true,\"unregistered\":\"hidden\"}";
                var post = new BlogPost { RestMetaJson = original, RestMetaChangesJson = "{\"featured\":false}" };
                int changes = 0;
                panel.Bind(post, () => @"{
                    ""_yoast_wpseo_title"": {""type"":""string""}, ""featured"": {""type"":""boolean""},
                    ""amount"": {""type"":""number""}, ""priority"": {""type"":""integer""}
                }", () => changes++);
                ui.RunUntil(() => Find<ListBox>(panel, "SeoFields").Items.Count > 0);

                var fields = Find<ListBox>(panel, "SeoFields");
                var text = Find<TextBox>(panel, "SeoValue");
                Assert.That(fields.Items.Count, Is.EqualTo(4));
                Assert.That(text.Text, Is.EqualTo("Original"));
                Assert.That(changes, Is.Zero);

                text.Text = "2026-12-15T00:00:00Z";
                Assert.That((string)Changes(post)["_yoast_wpseo_title"], Is.EqualTo(text.Text));
                Find<Button>(panel, "SeoRestore").PerformClick();
                Assert.That(text.Text, Is.EqualTo("Original"));
                Assert.That(Changes(post)["_yoast_wpseo_title"], Is.Null);
                Assert.That((bool)Changes(post)["featured"], Is.False);

                Find<TextBox>(panel, "SeoSearch").Text = "amount";
                text.Text = "1.25";
                Assert.That(Changes(post)["amount"].Type, Is.EqualTo(JTokenType.Float));
                Assert.That((double)Changes(post)["amount"], Is.EqualTo(1.25));
                Find<TextBox>(panel, "SeoSearch").Text = "priority";
                text.Text = "9007199254740993";
                Assert.That((long)Changes(post)["priority"], Is.EqualTo(9007199254740993L));

                Find<TextBox>(panel, "SeoSearch").Text = "featured";
                var boolean = Find<ComboBox>(panel, "SeoBoolean");
                Assert.That(boolean.SelectedIndex, Is.EqualTo(1));
                boolean.SelectedIndex = 0;
                Assert.That(Changes(post)["featured"], Is.Null);
                Assert.That(post.RestMetaJson, Is.EqualTo(original));
                Assert.That(changes, Is.EqualTo(5));
            }
        }

        [Test]
        public void InvalidAndReadOnlyInputsKeepTheLastValidDraft()
        {
            using (var panel = new SeoPanel())
            using (var ui = new UiCallbacks())
            {
                var post = new BlogPost { RestMetaJson = "{\"score\":2,\"locked\":\"original\"}" };
                int changes = 0;
                panel.Bind(post, () => @"{
                    ""score"": {""type"":""integer"",""minimum"":0,""maximum"":9},
                    ""locked"": {""type"":""string"",""readOnly"":true},
                    ""mode"": {""type"":""string"",""enum"":[""short"",""long""]},
                    ""negative"": {""type"":""number"",""maximum"":0}
                }", () => changes++);
                ui.RunUntil(() => Find<ListBox>(panel, "SeoFields").Items.Count > 0);

                var search = Find<TextBox>(panel, "SeoSearch");
                var text = Find<TextBox>(panel, "SeoValue");
                Assert.That(text.ReadOnly, Is.True);
                text.Text = "rejected";
                Assert.That(post.RestMetaChangesJson, Is.Null);

                search.Text = "score";
                text.Text = "3";
                text.Text = "3.5";
                text.Text = "10";
                Assert.That((int)Changes(post)["score"], Is.EqualTo(3));
                Assert.That(changes, Is.EqualTo(1));

                search.Text = "mode";
                text.Text = "invalid";
                Assert.That(Changes(post)["mode"], Is.Null);
                text.Text = "short";
                Assert.That((string)Changes(post)["mode"], Is.EqualTo("short"));

                search.Text = "negative";
                text.Text = "1e-30";
                Assert.That(Changes(post)["negative"], Is.Null);
            }
        }

        [Test]
        public void LateSchemaFromPreviousPostCannotReplaceTheCurrentBinding()
        {
            using (var panel = new SeoPanel())
            using (var ui = new UiCallbacks())
            using (var firstStarted = new ManualResetEventSlim())
            using (var releaseFirst = new ManualResetEventSlim())
            {
                var first = new BlogPost();
                var second = new BlogPost();
                int firstChanges = 0;
                int secondChanges = 0;

                panel.Bind(first, () =>
                {
                    firstStarted.Set();
                    releaseFirst.Wait();
                    return "{\"old_key\":{\"type\":\"string\"}}";
                }, () => firstChanges++);

                try
                {
                    Assert.That(firstStarted.Wait(TimeSpan.FromSeconds(5)), Is.True);
                    panel.Bind(second, () => "{\"new_key\":{\"type\":\"string\"}}", () => secondChanges++);
                    ui.RunUntil(() => Find<TextBox>(panel, "SeoValue").AccessibleName == "new_key");
                    Assert.That(Find<TextBox>(panel, "SeoValue").AccessibleName, Is.EqualTo("new_key"));
                }
                finally
                {
                    releaseFirst.Set();
                }

                ui.RunNext();
                var text = Find<TextBox>(panel, "SeoValue");
                Assert.That(text.AccessibleName, Is.EqualTo("new_key"));
                text.Text = "only on second";
                Assert.That(first.RestMetaChangesJson, Is.Null);
                Assert.That(firstChanges, Is.Zero);
                Assert.That((string)Changes(second)["new_key"], Is.EqualTo("only on second"));
                Assert.That(secondChanges, Is.EqualTo(1));
            }
        }

        [Test]
        public void RetriesSchemaAndPreviewsOnlyActualFieldsInChinese()
        {
            var previous = Thread.CurrentThread.CurrentUICulture;
            Thread.CurrentThread.CurrentUICulture = CultureInfo.GetCultureInfo("zh-TW");
            try
            {
                using (var panel = new SeoPanel())
                using (var ui = new UiCallbacks())
                {
                    int attempts = 0;
                    int closes = 0;
                    var post = new BlogPost { RestMetaJson = "{\"rank_math_title\":\"文章🌿\"}" };
                    panel.CloseRequested += (sender, args) => closes++;
                    panel.Bind(post, () => Interlocked.Increment(ref attempts) == 1
                        ? "[]" : "{\"rank_math_title\":{\"type\":\"string\"}}", null);
                    ui.RunUntil(() => Find<Button>(panel, "SeoRetry").Visible);

                    var retry = Find<Button>(panel, "SeoRetry");
                    Assert.That(retry.Visible, Is.True);
                    Assert.That(Find<ListBox>(panel, "SeoFields").Items.Count, Is.Zero);
                    retry.PerformClick();
                    ui.RunUntil(() => Find<ListBox>(panel, "SeoFields").Items.Count > 0);

                    Assert.That(Find<Label>(panel, "SeoPreviewTitle").Text, Does.Contain("3 字").And.Contain("文章🌿"));
                    Assert.That(Find<Label>(panel, "SeoPreviewDescription").Visible, Is.False);
                    Assert.That(Find<TextBox>(panel, "SeoValue").AccessibleName, Does.Contain("rank_math_title"));
                    Assert.That(post.RestMetaChangesJson, Is.Null);
                    Find<Button>(panel, "SeoClose").PerformClick();
                    Assert.That(closes, Is.EqualTo(1));
                }
            }
            finally
            {
                Thread.CurrentThread.CurrentUICulture = previous;
            }
        }

        private static JObject Changes(BlogPost post)
        {
            return SeoMetaEdits.ReadObject(post.RestMetaChangesJson);
        }

        private static T Find<T>(Control root, string name) where T : Control
        {
            return (T)root.Controls.Find(name, true)[0];
        }

        private sealed class UiCallbacks : SynchronizationContext, IDisposable
        {
            private readonly SynchronizationContext _previous = Current;
            private readonly BlockingCollection<Action> _callbacks = new BlockingCollection<Action>();

            internal UiCallbacks()
            {
                SetSynchronizationContext(this);
            }

            public override void Post(SendOrPostCallback callback, object state)
            {
                _callbacks.Add(() => callback(state));
            }

            internal void RunNext()
            {
                Action callback;
                Assert.That(_callbacks.TryTake(out callback, TimeSpan.FromSeconds(5)), Is.True, "Expected a UI continuation.");
                callback();
            }

            internal void RunUntil(Func<bool> ready)
            {
                var timer = Stopwatch.StartNew();
                while (!ready() && timer.Elapsed < TimeSpan.FromSeconds(5))
                    RunNext();
                Assert.That(ready(), Is.True);
            }

            public void Dispose()
            {
                SetSynchronizationContext(_previous);
            }
        }
    }
}
