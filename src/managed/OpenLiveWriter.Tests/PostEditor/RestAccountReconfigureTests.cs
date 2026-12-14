// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Threading;
using System.Windows.Forms;
using NUnit.Framework;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.Extensibility.BlogClient;
using OpenLiveWriter.PostEditor.Configuration;
using OpenLiveWriter.PostEditor.Configuration.Settings;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture]
    public class RestAccountReconfigureTests
    {
        private const string SiteRoot = "https://example.invalid/wp-json/";
        private const string OtherRoot = "https://moved.invalid/wp-json/";
        private const string StoredPassword = "abcd EFGH ijkl MNOP qrst UVWX";
        private const string NewPassword = "zzzz yyyy xxxx wwww vvvv uuuu";

        private sealed class Call
        {
            public Uri Root;
            public string Username;
            public string Password;
            public object Transient;
        }

        private List<Call> _calls;

        [SetUp]
        public void SetUp()
        {
            _calls = new List<Call>();
        }

        [Test]
        public void OnlyRestAccountsUseTheRestReconfigureEntry()
        {
            Assert.IsTrue(RestAccountReconfigurer.IsRestAccount(RestAccount()));
            Assert.IsFalse(RestAccountReconfigurer.IsRestAccount(XmlRpcAccount()));
            Assert.IsFalse(RestAccountReconfigurer.IsRestAccount(null));
        }

        [Test]
        public void BlankPasswordReverifiesWithTheSavedPasswordAtTheSavedAddress()
        {
            TemporaryBlogSettings account = RestAccount();

            RestAccountReconfigureResult result = Reconfigurer(SiteRoot).Verify(account, " " + SiteRoot + " ", "writer", "");

            Assert.IsTrue(result.Succeeded);
            Assert.IsTrue(result.ReusedStoredPassword);
            Assert.AreEqual(1, _calls.Count);
            Assert.AreEqual(new Uri(SiteRoot), _calls[0].Root);
            Assert.AreEqual("writer", _calls[0].Username);
            Assert.AreEqual(StoredPassword, _calls[0].Password);
        }

        [TestCase("https://moved.invalid/wp-json/", "writer")]
        [TestCase("https://example.invalid/blog/wp-json/", "writer")]
        [TestCase("https://example.invalid/?rest_route=/", "writer")]
        [TestCase(SiteRoot, "editor")]
        public void SavedPasswordIsNeverSentToAChangedAddressOrUser(string address, string username)
        {
            TemporaryBlogSettings account = RestAccount();

            Assert.IsFalse(RestAccountReconfigurer.CanReuseStoredPassword(account, address, username));
            RestAccountReconfigureResult result = Reconfigurer(SiteRoot).Verify(account, address, username, "   ");

            Assert.AreEqual(RestAccountReconfigureStatus.PasswordRequired, result.Status);
            Assert.IsEmpty(_calls, "No request may be made with the saved password.");
            AssertUnchanged(account);
        }

        [Test]
        public void NewAddressOfTheSameSiteIsVerifiedWithOnlyTheNewPasswordAndKeepsIdentity()
        {
            TemporaryBlogSettings account = RestAccount();
            string id = account.Id;
            const string address = "https://example.invalid/index.php?rest_route=/";

            RestAccountReconfigureResult result = Reconfigurer(SiteRoot).Verify(account, address, "writer", NewPassword);
            Assert.IsTrue(result.Succeeded);
            Assert.IsFalse(result.ReusedStoredPassword);
            Assert.AreEqual(NewPassword, _calls[0].Password);
            AssertUnchanged(account);

            RestAccountReconfigurer.Apply(account, result);

            Assert.AreEqual(id, account.Id);
            Assert.AreEqual(SiteRoot, account.HostBlogId);
            Assert.AreEqual(BlogClientManager.WordPressRestClientType, account.ClientType);
            Assert.AreEqual("WordPress REST API", account.ServiceName);
            Assert.AreEqual("Example", account.BlogName);
            Assert.AreEqual("https://example.invalid/", account.HomepageUrl);
            Assert.AreEqual(SiteRoot, account.PostApiUrl, "The endpoint WordPress accepted is stored, not the entered address.");
            Assert.AreEqual("writer", account.Credentials.Username);
            Assert.AreEqual(NewPassword, account.Credentials.Password);
            Assert.AreEqual(true, account.SavePassword);
            Assert.IsNull(result.Password, "Applying a result must release its copy of the password.");
        }

        [Test]
        public void HomepageAddressStoresTheVerifiedCustomRoot()
        {
            const string customRoot = "https://example.invalid/blog/api/";
            TemporaryBlogSettings account = RestAccount();
            account.HostBlogId = customRoot;

            RestAccountReconfigureResult result = Reconfigurer(customRoot).Verify(account, "https://example.invalid/blog/", "writer", NewPassword);
            Assert.IsTrue(result.Succeeded);
            Assert.AreEqual(customRoot, result.RestRoot);

            RestAccountReconfigurer.Apply(account, result);

            Assert.AreEqual(customRoot, account.PostApiUrl);
            Assert.AreEqual(customRoot, account.HostBlogId);
        }

        [Test]
        public void VerifiedRootOnAnotherOriginIsNotStored()
        {
            const string movedRoot = "https://moved.invalid/wp-json/";
            TemporaryBlogSettings account = RestAccount();
            account.HostBlogId = movedRoot;

            RestAccountReconfigureResult result = Reconfigurer(movedRoot).Verify(account, SiteRoot, "writer", NewPassword);

            Assert.AreEqual(RestAccountReconfigureStatus.ConnectionFailed, result.Status);
            Assert.AreEqual(SiteRoot, account.PostApiUrl);
        }

        [Test]
        public void DifferentSiteIsRejectedAndTheAccountIsUnchanged()
        {
            TemporaryBlogSettings account = RestAccount();

            RestAccountReconfigureResult result = Reconfigurer(OtherRoot).Verify(account, OtherRoot, "writer", NewPassword);

            Assert.AreEqual(RestAccountReconfigureStatus.SiteMismatch, result.Status);
            Assert.Throws<InvalidOperationException>(() => RestAccountReconfigurer.Apply(account, result));
            AssertUnchanged(account);
        }

        [Test]
        public void AuthenticationFailureIsReportedWithoutChangingTheAccount()
        {
            TemporaryBlogSettings account = RestAccount();
            var reconfigurer = new RestAccountReconfigurer((root, credentials) =>
            {
                throw new BlogClientAuthenticationException("401", "rest_not_logged_in");
            });

            RestAccountReconfigureResult result = reconfigurer.Verify(account, SiteRoot, "writer", NewPassword);

            Assert.AreEqual(RestAccountReconfigureStatus.AuthenticationFailed, result.Status);
            AssertUnchanged(account);
        }

        [Test]
        public void ServerErrorTextIsNotShownToTheUser()
        {
            TemporaryBlogSettings account = RestAccount();
            var reconfigurer = new RestAccountReconfigurer((root, credentials) =>
            {
                throw new InvalidOperationException("secret-response https://attacker.invalid/");
            });

            RestAccountReconfigureResult result = reconfigurer.Verify(account, SiteRoot, "writer", NewPassword);

            Assert.AreEqual(RestAccountReconfigureStatus.ConnectionFailed, result.Status);
            foreach (bool chinese in new[] { false, true })
                StringAssert.DoesNotContain("attacker", RestAccountReconfigurer.Message(result.Status, chinese));
            AssertUnchanged(account);
        }

        [Test]
        public void XmlRpcAccountsAreNeverContactedOrRewritten()
        {
            TemporaryBlogSettings account = XmlRpcAccount();

            RestAccountReconfigureResult result = Reconfigurer(SiteRoot).Verify(account, SiteRoot, "writer", NewPassword);
            Assert.AreEqual(RestAccountReconfigureStatus.NotRestAccount, result.Status);
            Assert.IsEmpty(_calls);

            RestAccountReconfigureResult verified = Reconfigurer(SiteRoot).Verify(RestAccount(), SiteRoot, "writer", NewPassword);
            Assert.Throws<InvalidOperationException>(() => RestAccountReconfigurer.Apply(account, verified));
            Assert.AreEqual("WordPress", account.ClientType);
            Assert.AreEqual("https://example.invalid/xmlrpc.php", account.PostApiUrl);
            Assert.AreEqual("xmlrpc-password", account.Credentials.Password);
        }

        [Test]
        public void AResultCannotBeAppliedToAnotherAccount()
        {
            TemporaryBlogSettings first = RestAccount();
            TemporaryBlogSettings second = RestAccount();

            RestAccountReconfigureResult result = Reconfigurer(SiteRoot).Verify(first, SiteRoot, "writer", NewPassword);

            Assert.Throws<InvalidOperationException>(() => RestAccountReconfigurer.Apply(second, result));
            AssertUnchanged(second);
        }

        [Test]
        public void VerificationIgnoresAndApplyClearsTheAccountsCachedCredentials()
        {
            TemporaryBlogSettings account = RestAccount();
            var cached = new BlogCredentialsAccessor(account.Id, account.Credentials);
            cached.TransientCredentials = new TransientCredentials("writer", "old-cached-password", null);
            try
            {
                RestAccountReconfigureResult result = Reconfigurer(SiteRoot).Verify(account, SiteRoot, "writer", NewPassword);

                Assert.IsNull(_calls[0].Transient, "Verification must not see the account's cached credentials.");
                Assert.IsNotNull(cached.TransientCredentials);

                RestAccountReconfigurer.Apply(account, result);
                Assert.IsNull(cached.TransientCredentials);
            }
            finally
            {
                cached.TransientCredentials = null;
            }
        }

        [Test]
        public void PasswordBoxShowsAFixedMaskInsteadOfTheSecret()
        {
            Assert.AreEqual(string.Empty, RestAccountReconfigurer.MaskedPassword(null));
            Assert.AreEqual(string.Empty, RestAccountReconfigurer.MaskedPassword(string.Empty));
            Assert.AreEqual(RestAccountReconfigurer.MaskedPassword("a"), RestAccountReconfigurer.MaskedPassword(StoredPassword));
            StringAssert.DoesNotContain("abcd", RestAccountReconfigurer.MaskedPassword(StoredPassword));
        }

        [Test]
        public void EveryStatusHasEnglishAndChineseText()
        {
            foreach (RestAccountReconfigureStatus status in Enum.GetValues(typeof(RestAccountReconfigureStatus)))
            {
                string english = RestAccountReconfigurer.Message(status, false);
                string chinese = RestAccountReconfigurer.Message(status, true);
                Assert.IsNotEmpty(english, status.ToString());
                Assert.IsNotEmpty(chinese, status.ToString());
                Assert.AreNotEqual(english, chinese, status.ToString());
            }
        }

        [Test]
        public void SiteIdentityComparisonUsesTheNormalizedRestRoot()
        {
            Assert.IsTrue(RestAccountReconfigurer.IsSameSite(SiteRoot, "https://EXAMPLE.invalid/wp-json"));
            Assert.IsFalse(RestAccountReconfigurer.IsSameSite(SiteRoot, OtherRoot));
            Assert.IsFalse(RestAccountReconfigurer.IsSameSite(string.Empty, SiteRoot));
            Assert.IsFalse(RestAccountReconfigurer.IsSameSite(SiteRoot, null));
        }

        [Test, Apartment(ApartmentState.STA)]
        public void DialogNeverPlacesTheSavedPasswordInAControl()
        {
            TemporaryBlogSettings account = RestAccount();
            using (var dialog = new RestAccountReconfigureDialog(account, Reconfigurer(SiteRoot)))
            {
                dialog.CreateControl();
                foreach (Control control in AllControls(dialog))
                    StringAssert.DoesNotContain(StoredPassword, control.Text ?? string.Empty, control.GetType().Name);
                Assert.IsNotEmpty(dialog.PasswordHint);
            }
            Assert.IsEmpty(_calls);
        }

        private RestAccountReconfigurer Reconfigurer(string verifiedSiteId)
        {
            return new RestAccountReconfigurer((root, credentials) =>
            {
                _calls.Add(new Call
                {
                    Root = root,
                    Username = credentials.Username,
                    Password = credentials.Password,
                    Transient = credentials.TransientCredentials
                });
                return new[] { new BlogInfo(verifiedSiteId, "example.invalid", verifiedSiteId) };
            });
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
            settings.Credentials.Password = StoredPassword;
            settings.SavePassword = true;
            return settings;
        }

        private static TemporaryBlogSettings XmlRpcAccount()
        {
            TemporaryBlogSettings settings = TemporaryBlogSettings.CreateNew();
            settings.IsNewWeblog = false;
            settings.BlogName = "Legacy";
            settings.HostBlogId = "1";
            settings.HomepageUrl = "https://example.invalid/";
            settings.SetProvider("wordpress", "WordPress", "https://example.invalid/xmlrpc.php", "WordPress");
            settings.Credentials.Username = "writer";
            settings.Credentials.Password = "xmlrpc-password";
            settings.SavePassword = true;
            return settings;
        }

        private static void AssertUnchanged(TemporaryBlogSettings account)
        {
            Assert.AreEqual(SiteRoot, account.PostApiUrl);
            Assert.AreEqual(SiteRoot, account.HostBlogId);
            Assert.AreEqual(BlogClientManager.WordPressRestClientType, account.ClientType);
            Assert.AreEqual("writer", account.Credentials.Username);
            Assert.AreEqual(StoredPassword, account.Credentials.Password);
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
