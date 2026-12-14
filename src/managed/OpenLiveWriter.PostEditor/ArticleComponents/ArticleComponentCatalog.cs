// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System.Collections.Generic;
using static OpenLiveWriter.PostEditor.ArticleComponentText;

namespace OpenLiveWriter.PostEditor
{
    internal static class ArticleComponentCatalog
    {
        internal static IReadOnlyList<ArticleComponentTemplate> CreateBuiltIns()
        {
            string software = Get("Software information", "軟體資訊");
            string download = Get("Download", "下載");
            string related = Get("Related reading", "延伸閱讀");
            string faq = Get("FAQ", "常見問題");
            string tip = Get("Tip", "小技巧");
            string warning = Get("Warning", "注意事項");
            const string cell = "style=\"border:1px solid #d0d7de;padding:0.45em 0.7em;text-align:left\"";
            return new[]
            {
                new ArticleComponentTemplate(software,
                    "<section class=\"writer-software-info\">\n<h2>" + software + "</h2>\n" +
                    "<dl>\n<dt>" + Get("Software", "軟體名稱") + "</dt><dd>{{softwareName}}</dd>\n" +
                    "<dt>" + Get("Version", "版本") + "</dt><dd>{{version}}</dd>\n" +
                    "<dt>" + Get("License", "授權") + "</dt><dd>{{license}}</dd>\n" +
                    "<dt>" + Get("Operating system", "作業系統") + "</dt><dd>{{operatingSystem}}</dd>\n" +
                    "<dt>" + Get("Website", "官方網站") + "</dt><dd><a href=\"{{website}}\">{{website}}</a></dd>\n" +
                    "<dt>" + download + "</dt><dd><a href=\"{{downloadUrl}}\">" + download + "</a></dd>\n</dl>\n</section>"),
                new ArticleComponentTemplate(Get("Download button", "下載按鈕"),
                    "<p class=\"writer-download\"><a href=\"{{downloadUrl}}\" " +
                    "style=\"display:inline-block;padding:0.55em 1em;border-radius:0.35em;background:#1858a8;color:#fff\">" +
                    "{{buttonText}}</a></p>"),
                new ArticleComponentTemplate(tip, Callout("tip", tip, "#e9f5ff", "#2666a5")),
                new ArticleComponentTemplate(warning, Callout("warning", warning, "#fff4d7", "#a45d06")),
                new ArticleComponentTemplate(Get("Instruction step", "操作步驟"),
                    "<section class=\"writer-step\">\n<h3>" + Get("Step {{stepNumber}}", "步驟 {{stepNumber}}") +
                    " · {{heading}}</h3>\n<p>{{selectedText}}</p>\n</section>"),
                new ArticleComponentTemplate(Get("Illustrated step", "圖解步驟"),
                    "<section class=\"writer-step\">\n<h3>" + Get("Step {{stepNumber}}", "步驟 {{stepNumber}}") +
                    " · {{heading}}</h3>\n<p>{{selectedText}}</p>\n<figure><img src=\"{{imageUrl}}\" alt=\"{{imageDescription}}\" " +
                    "style=\"max-width:100%;height:auto\"><figcaption>{{imageDescription}}</figcaption></figure>\n</section>"),
                new ArticleComponentTemplate(related,
                    "<section class=\"writer-related-reading\">\n<h2>" + related + "</h2>\n" +
                    "<ul><li><a href=\"{{articleUrl}}\">{{articleTitle}}</a></li></ul>\n</section>"),
                new ArticleComponentTemplate(Get("Comparison table", "比較表"),
                    "<table class=\"writer-comparison\" style=\"border-collapse:collapse;width:100%\">\n" +
                    "<caption>{{caption}}</caption>\n<thead><tr><th scope=\"col\" " + cell + ">" + Get("Feature", "項目") +
                    "</th><th scope=\"col\" " + cell + ">{{optionA}}</th><th scope=\"col\" " + cell + ">{{optionB}}</th></tr></thead>\n" +
                    "<tbody>\n<tr><th scope=\"row\" " + cell + ">{{feature1}}</th><td " + cell + ">{{optionA1}}</td><td " + cell +
                    ">{{optionB1}}</td></tr>\n<tr><th scope=\"row\" " + cell + ">{{feature2}}</th><td " + cell + ">{{optionA2}}</td><td " +
                    cell + ">{{optionB2}}</td></tr>\n</tbody>\n</table>"),
                new ArticleComponentTemplate(faq,
                    "<section class=\"writer-faq\">\n<h2>" + faq + "</h2>\n<h3>{{question}}</h3>\n<p>{{selectedText}}</p>\n</section>")
            };
        }

        internal static string FieldLabel(string field)
        {
            switch (field)
            {
                case ArticleComponentTemplate.SelectionField: return Get("Text (from selection)", "文字（帶入選取內容）");
                case "softwareName": return Get("Software name", "軟體名稱");
                case "version": return Get("Version", "版本");
                case "license": return Get("License", "授權");
                case "operatingSystem": return Get("Operating system", "作業系統");
                case "website": return Get("Website", "官方網站");
                case "downloadUrl": return Get("Download URL", "下載網址");
                case "buttonText": return Get("Button text", "按鈕文字");
                case "stepNumber": return Get("Step number", "步驟編號");
                case "heading": return Get("Heading", "標題");
                case "imageUrl": return Get("Image URL", "圖片網址");
                case "imageDescription": return Get("Image description", "圖片說明");
                case "articleUrl": return Get("Article URL", "文章網址");
                case "articleTitle": return Get("Article title", "文章標題");
                case "caption": return Get("Caption", "表格標題");
                case "optionA": return Get("Option A", "選項 A");
                case "optionB": return Get("Option B", "選項 B");
                case "feature1": return Get("Feature 1", "項目 1");
                case "feature2": return Get("Feature 2", "項目 2");
                case "optionA1": return Get("Option A, row 1", "選項 A，第一列");
                case "optionB1": return Get("Option B, row 1", "選項 B，第一列");
                case "optionA2": return Get("Option A, row 2", "選項 A，第二列");
                case "optionB2": return Get("Option B, row 2", "選項 B，第二列");
                case "question": return Get("Question", "問題");
                default: return field;
            }
        }

        internal static string DefaultValue(string field)
        {
            switch (field)
            {
                case "buttonText": return Get("Download", "下載");
                case "stepNumber": return "1";
                default: return string.Empty;
            }
        }

        private static string Callout(string cssName, string heading, string background, string border)
        {
            return "<aside class=\"writer-" + cssName + "\" style=\"margin:1em 0;padding:0.75em 1em;border-left:4px solid " +
                border + ";background:" + background + "\">\n<p><strong>" + heading + "</strong></p>\n<p>{{selectedText}}</p>\n</aside>";
        }
    }
}
