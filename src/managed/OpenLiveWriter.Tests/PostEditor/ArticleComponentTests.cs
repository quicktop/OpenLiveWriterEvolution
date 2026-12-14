// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Threading;
using System.Windows.Forms;
using Newtonsoft.Json;
using NUnit.Framework;
using OpenLiveWriter.PostEditor;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture]
    public class ArticleComponentTests
    {
        [Test]
        public void RepeatedFieldsAndSelectedTextAreEncodedWithoutChangingTemplateMarkup()
        {
            var template = new ArticleComponentTemplate("Example",
                "<P title='Before {{topic}}'><strong>{{ topic }}</strong> {{selectedText}}</P><!--more-->");
            var fields = new Dictionary<string, string> { ["topic"] = "\"&'{{selectedText}}" };

            CollectionAssert.AreEqual(new[] { "topic", "selectedText" }, template.Fields.Select(field => field.Name));
            Assert.AreEqual("<P title='Before &quot;&amp;&#39;{{selectedText}}'><strong>&quot;&amp;&#39;{{selectedText}}</strong>" +
                " &lt;sample&gt; 中文</P><!--more-->", template.Render(fields, "<sample> 中文"));

            fields["selectedText"] = "Replacement & text";
            StringAssert.Contains("Replacement &amp; text", template.Render(fields, "original"));
        }

        [Test]
        public void UrlFieldsAreValidatedAndEscapedWhereverTheyAppear()
        {
            const string url = "https://example.invalid/下載?a=1&b=2#detail";
            var template = new ArticleComponentTemplate("Link",
                "<A title='link' HREF = '{{url}}'>{{url}}</A><img alt=\"{{caption}}\" src=\"{{image}}\">");
            var fields = new Dictionary<string, string>
            {
                ["url"] = url,
                ["image"] = "http://example.invalid/image.png",
                ["caption"] = "\"<圖>\""
            };

            CollectionAssert.AreEqual(new[] { true, false, true }, template.Fields.Select(field => field.IsUrl));
            Assert.AreEqual("<A title='link' HREF = 'https://example.invalid/下載?a=1&amp;b=2#detail'>" +
                "https://example.invalid/下載?a=1&amp;b=2#detail</A><img alt=\"&quot;&lt;圖&gt;&quot;\" src=\"http://example.invalid/image.png\">",
                template.Render(fields, null));
        }

        [TestCase("")]
        [TestCase("//example.invalid")]
        [TestCase("/download")]
        [TestCase("javascript:example")]
        [TestCase("data:text/plain,example")]
        [TestCase("file:///C:/temp/example")]
        [TestCase("https://user@example.invalid")]
        [TestCase("https://example.invalid\\example")]
        [TestCase("https://example.invalid/\nexample")]
        public void RejectsInvalidOrNonWebUrls(string value)
        {
            var template = new ArticleComponentTemplate("Link", "<a href=\"{{url}}\">Link</a>");
            Assert.Throws<ArgumentException>(() => template.Render(new Dictionary<string, string> { ["url"] = value }, null));
        }

        [TestCase("<a href={{link}}>Link</a>")]
        [TestCase("<a href=\"https://example.invalid/{{path}}\">Link</a>")]
        [TestCase("<img onerror=\"{{value}}\">")]
        [TestCase("<p style=\"{{style}}\">Text</p>")]
        [TestCase("<script>{{value}}</script>")]
        [TestCase("<style>{{value}}</style>")]
        [TestCase("<iframe src=\"{{url}}\"></iframe>")]
        [TestCase("<{{name}}>Text</{{name}}>")]
        [TestCase("<!-- {{value}} -->")]
        [TestCase("<p>{{invalid field}}</p>")]
        public void RejectsUnsupportedPlaceholderPositionsAndNames(string markup)
        {
            Assert.Throws<ArgumentException>(() => new ArticleComponentTemplate("Example", markup));
        }

        [TestCase("en-US", "Software information", "Download", "FAQ")]
        [TestCase("zh-TW", "軟體資訊", "下載", "常見問題")]
        public void BuiltInCatalogRendersInBothLanguages(string culture, string software, string download, string faq)
        {
            CultureInfo previous = CultureInfo.CurrentUICulture;
            try
            {
                CultureInfo.CurrentUICulture = CultureInfo.GetCultureInfo(culture);
                IReadOnlyList<ArticleComponentTemplate> templates = ArticleComponentCatalog.CreateBuiltIns();
                Assert.AreEqual(9, templates.Count);
                Assert.AreEqual(software, templates[0].Name);
                Assert.AreEqual(faq, templates[8].Name);
                Assert.AreEqual(download, ArticleComponentCatalog.DefaultValue("buttonText"));
                foreach (ArticleComponentTemplate template in templates)
                {
                    var values = template.Fields.Where(field => field.IsUrl)
                        .ToDictionary(field => field.Name, field => "https://example.invalid/");
                    Assert.IsNotEmpty(template.Render(values, "Selected text"));
                }
            }
            finally
            {
                CultureInfo.CurrentUICulture = previous;
            }
        }

        [Test]
        public void LibraryRoundTripsUnicodeAndReplacesThePreviousFile()
        {
            string path = NewFilePath();
            try
            {
                Assert.IsEmpty(ArticleComponentStore.Load(path));
                const string html = "<P>下載 &amp; {{產品}}</P>\r\n<!--more-->";
                ArticleComponentStore.Write(path, new[] { new ArticleComponentTemplate("自訂元件", html) });
                ArticleComponentTemplate saved = ArticleComponentStore.Read(path).Single();
                Assert.AreEqual("自訂元件", saved.Name);
                Assert.AreEqual(html, saved.Html);

                ArticleComponentStore.Write(path, new[] { new ArticleComponentTemplate("2026-01-01", "<strong>Other</strong>") });
                Assert.AreEqual("2026-01-01", ArticleComponentStore.Load(path).Single().Name);
            }
            finally
            {
                File.Delete(path);
            }
        }

        [Test]
        public void ImportKeepsExistingTemplatesAndAssignsNamesToConflicts()
        {
            var existing = new ArticleComponentTemplate("Note", "<p>Original</p>");
            var imported = new ArticleComponentTemplate("note", "<p>Imported</p>");

            List<ArticleComponentTemplate> merged = ArticleComponentStore.Merge(new[] { existing }, new[] { imported });
            Assert.AreSame(existing, merged[0]);
            Assert.AreEqual("note (2)", merged[1].Name);
            Assert.AreEqual(imported.Html, merged[1].Html);
            CollectionAssert.AreEqual(merged, ArticleComponentStore.Merge(merged, new[] { imported }));
        }

        [TestCase("{\"version\":2,\"templates\":[]}")]
        [TestCase("{\"version\":1,\"templates\":[{\"name\":3,\"html\":\"<p>x</p>\"}]}")]
        [TestCase("{\"version\":1,\"templates\":[{\"name\":\"One\",\"html\":\"x\"},{\"name\":\" one \",\"html\":\"y\"}]}")]
        [TestCase("{\"version\":1,\"templates\":[]} {}")]
        public void RejectsInvalidLibraryJson(string json)
        {
            string path = NewFilePath();
            try
            {
                File.WriteAllText(path, json);
                Exception error = Assert.Catch(() => ArticleComponentStore.Read(path));
                Assert.That(error, Is.InstanceOf<InvalidDataException>().Or.InstanceOf<JsonException>());
            }
            finally
            {
                File.Delete(path);
            }
        }

        [Test, Apartment(ApartmentState.STA)]
        public void InsertReturnsTheEncodedHtmlFromTheDialog()
        {
            string path = NewFilePath();
            try
            {
                ArticleComponentStore.Write(path, new[] { new ArticleComponentTemplate("Test", "<p>{{selectedText}}</p>") });
                using (var dialog = new ArticleComponentDialog("Selected <text>", path))
                {
                    ListBox templates = Descendants(dialog).OfType<ListBox>().Single();
                    dialog.Shown += (sender, args) =>
                    {
                        templates.SelectedIndex = templates.Items.Count - 1;
                        if (((Control)dialog.AcceptButton).Enabled)
                            dialog.AcceptButton.PerformClick();
                        else
                            dialog.DialogResult = DialogResult.Cancel;
                    };
                    Assert.AreEqual(DialogResult.OK, dialog.ShowDialog());
                    Assert.AreEqual("<p>Selected &lt;text&gt;</p>", dialog.ResultHtml);
                }
            }
            finally
            {
                File.Delete(path);
            }
        }

        private static string NewFilePath()
        {
            return Path.Combine(Path.GetTempPath(), "olw-article-components-" + Guid.NewGuid().ToString("N") + ".json");
        }

        private static IEnumerable<Control> Descendants(Control root)
        {
            foreach (Control child in root.Controls)
            {
                yield return child;
                foreach (Control descendant in Descendants(child))
                    yield return descendant;
            }
        }
    }
}
