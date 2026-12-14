// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Linq;
using System.Threading;
using System.Windows.Forms;
using NUnit.Framework;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.PostEditor;
using OpenLiveWriter.PostEditor.Configuration;
using OpenLiveWriter.PostEditor.Configuration.Settings;

namespace OpenLiveWriter.Tests.PostEditor
{
    /// <summary>
    /// WordPress REST accounts can publish pictures with the existing FTP setting. Offline only:
    /// no network, no registry, no real credentials (the FTP password is never set, so DPAPI is not used).
    /// </summary>
    [TestFixture]
    public class RestFtpUploadTests
    {
        private const string SiteRoot = "https://example.invalid/wp-json/";
        private const string AppPassword = "abcd EFGH ijkl MNOP qrst UVWX";

        [TestCase(SiteRoot)]                              // WordPress REST account
        [TestCase("1")]                                   // XML-RPC account: unchanged behavior
        public void FtpChoiceUsesTheFtpUploaderWhateverTheProtocol(string hostBlogId)
        {
            TemporaryFileUploadSettings ftp = FtpSettings();
            BlogFileUploader uploader = BlogFileUploader.CreateFileUploader(
                Guid.NewGuid().ToString(), hostBlogId, FileUploadSupport.FTP, ftp, "post");
            try
            {
                Assert.That(uploader, Is.TypeOf<FTPBlogFileUploader>());
                Assert.That(uploader, Is.Not.InstanceOf<WeblogBlogFileUploader>());
                Assert.AreEqual("ftp://ftpuser@ftp.example.invalid/images/", uploader.DestinationContext);
            }
            finally
            {
                uploader.Dispose();
            }
        }

        [Test]
        public void ReverifyingARestAccountKeepsItsFtpPictureSetting()
        {
            TemporaryBlogSettings account = RestAccount();
            account.FileUploadSupport = FileUploadSupport.FTP;
            FtpUploaderSettings.Copy(FtpSettings(), account.FileUploadSettings);

            var reconfigurer = new RestAccountReconfigurer((root, credentials) =>
                new[] { new BlogInfo(SiteRoot, "example.invalid", SiteRoot) });
            RestAccountReconfigureResult result = reconfigurer.Verify(account, SiteRoot, "writer", "new pass word");
            Assert.IsTrue(result.Succeeded);
            RestAccountReconfigurer.Apply(account, result);

            AssertFtp(account);
            Assert.AreEqual(BlogClientManager.WordPressRestClientType, account.ClientType);
        }

        [Test]
        public void SettingsCopiesKeepTheFtpChoiceOfARestAccount()
        {
            TemporaryBlogSettings account = RestAccount();
            account.FileUploadSupport = FileUploadSupport.FTP;
            FtpUploaderSettings.Copy(FtpSettings(), account.FileUploadSettings);

            // The settings dialog edits a clone and copies it back (WeblogSettingsPanel/AccountPanel).
            var target = RestAccount();
            target.CopyFrom((TemporaryBlogSettings)account.Clone());

            AssertFtp(target);
            Assert.AreEqual(BlogClientManager.WordPressRestClientType, target.ClientType);
        }

        [Test, Apartment(ApartmentState.STA)]
        public void PicturesPanelOffersFtpForRestAccountsAndNamesTheMediaLibrary()
        {
            TemporaryBlogSettings account = RestAccount();
            account.FileUploadSupport = FileUploadSupport.FTP;
            FtpUploaderSettings.Copy(FtpSettings(), account.FileUploadSettings);

            using (var panel = new ImagesPanel(account, (TemporaryBlogSettings)account.Clone()))
            {
                panel.CreateControl();
                List<Control> controls = AllControls(panel).ToList();
                var ftp = (RadioButton)controls.Single(c => c.Name == "radioButtonFtp");
                var weblog = (RadioButton)controls.Single(c => c.Name == "radioButtonWeblog");
                Control configure = controls.Single(c => c.Name == "buttonConfigureFtp");

                Assert.IsTrue(ftp.Checked);
                Assert.IsFalse(weblog.Checked);
                Assert.IsTrue(configure.Enabled);
                StringAssert.Contains("WordPress", weblog.Text);
                foreach (Control control in controls)
                    StringAssert.DoesNotContain(AppPassword, control.Text ?? string.Empty, control.Name);
            }
        }

        [Test, Apartment(ApartmentState.STA)]
        public void PicturesPanelKeepsTheOriginalWordingForXmlRpcAccounts()
        {
            TemporaryBlogSettings account = TemporaryBlogSettings.CreateNew();
            account.SetProvider("wordpress", "WordPress", "https://example.invalid/xmlrpc.php", "WordPress");

            using (var panel = new ImagesPanel(account, (TemporaryBlogSettings)account.Clone()))
            {
                var weblog = (RadioButton)AllControls(panel).Single(c => c.Name == "radioButtonWeblog");
                Assert.AreNotEqual(ImagesPanel.RestMediaLibraryOption(false), weblog.Text);
                Assert.AreNotEqual(ImagesPanel.RestMediaLibraryOption(true), weblog.Text);
                Assert.IsTrue(weblog.Checked);
            }
        }

        [TestCase(true)]
        [TestCase(false)]
        public void RestWordingNamesBothDestinations(bool chinese)
        {
            string text = ImagesPanel.RestUploadDescription(chinese);
            StringAssert.Contains("WordPress", text);
            StringAssert.Contains("FTP", text);
            StringAssert.Contains("&", ImagesPanel.RestMediaLibraryOption(chinese));
        }

        private static void AssertFtp(TemporaryBlogSettings account)
        {
            Assert.AreEqual(FileUploadSupport.FTP, account.FileUploadSupport);
            var ftp = new FtpUploaderSettings(account.FileUploadSettings);
            Assert.AreEqual("ftp.example.invalid", ftp.FtpServer);
            Assert.AreEqual("/images/", ftp.PublishPath);
            Assert.AreEqual("https://cdn.example.invalid/images/", ftp.UrlMapping);
            Assert.AreEqual("ftpuser", ftp.Username);
        }

        private static TemporaryFileUploadSettings FtpSettings()
        {
            var settings = new TemporaryFileUploadSettings();
            var ftp = new FtpUploaderSettings(settings);
            ftp.FtpServer = "ftp.example.invalid";
            ftp.PublishPath = "/images/";
            ftp.UrlMapping = "https://cdn.example.invalid/images/";
            ftp.Username = "ftpuser";
            return settings;
        }

        private static TemporaryBlogSettings RestAccount()
        {
            TemporaryBlogSettings settings = TemporaryBlogSettings.CreateNew();
            settings.IsNewWeblog = false;
            settings.BlogName = "Example";
            settings.HostBlogId = SiteRoot;
            settings.HomepageUrl = "https://example.invalid/";
            settings.SetProvider(string.Empty, "WordPress REST API", SiteRoot, BlogClientManager.WordPressRestClientType);
            settings.Credentials.Username = "writer";
            settings.Credentials.Password = AppPassword;
            settings.SavePassword = true;
            return settings;
        }

        private static IEnumerable<Control> AllControls(Control parent)
        {
            foreach (Control child in parent.Controls)
            {
                yield return child;
                foreach (Control descendant in AllControls(child))
                    yield return descendant;
            }
        }
    }
}
