// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System.Xml;
using NUnit.Framework;
using OpenLiveWriter.Localization;
using OpenLiveWriter.PostEditor;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture]
    public class RibbonMenuTests
    {
        [Test, SetUICulture("zh-TW")]
        public void PictureToolsUseLocalizedLabelsForMarkupAndRuntimeCommands()
        {
            var xml = new XmlDocument();
            using (var stream = typeof(RibbonMenuTests).Assembly.GetManifestResourceStream("Ribbon.zh-TW.xml"))
                xml.Load(stream);

            Assert.AreEqual("圖片格式", Res.GetProp("Command.FormatImageTab.LabelTitle"));
            var group = xml.SelectSingleNode("//*[@CommandName='cmdImageContextTabGroup']");
            foreach (XmlNode item in group.SelectNodes("descendant-or-self::*[@CommandName]"))
            {
                var name = item.Attributes["CommandName"].Value;
                var command = xml.SelectSingleNode("//*[@Name='" + name + "']");
                var id = (CommandId)int.Parse(command.Attributes["Id"].Value);
                var label = Res.GetProp("Command." + id + ".LabelTitle");
                Assert.AreEqual(command.Attributes["LabelTitle"].Value, label, name);
                StringAssert.IsMatch("[一-鿿]", label, name);
            }
        }

        [TestCase("Ribbon.zh-TW.xml")]
        [TestCase("Ribbon.en-US.xml")]
        public void FileMenuRequestsTitlesFromRecentItemCommands(string resource)
        {
            var xml = new XmlDocument();
            using (var stream = typeof(RibbonMenuTests).Assembly.GetManifestResourceStream(resource))
                xml.Load(stream);

            var ns = new XmlNamespaceManager(xml.NameTable);
            ns.AddNamespace("r", xml.DocumentElement.NamespaceURI);
            foreach (string prefix in new[] { "cmdOpenDraft", "cmdOpenPost" })
            {
                Assert.NotNull(xml.SelectSingleNode(
                    "//r:ApplicationMenu//r:SplitButtonGallery[@CommandName='" + prefix + "Split']", ns));
                for (int i = 0; i < PostListCache.MaxItems; i++)
                {
                    string name = prefix + "MRU" + i;
                    var row = xml.SelectSingleNode("//r:Command[@Name='" + name + "']", ns);
                    Assert.NotNull(row, name);
                    Assert.IsNull(row.Attributes["LabelTitle"], name + " must use the runtime title");
                }
            }
        }
    }
}
