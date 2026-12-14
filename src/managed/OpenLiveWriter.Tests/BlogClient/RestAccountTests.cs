// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Reflection;
using NUnit.Framework;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.Tests.BlogClient
{
    [TestFixture]
    public class RestAccountTests
    {
        [TestCase(BlogClientManager.WordPressRestClientType, "https://example.invalid/wp-json/", typeof(WordPressRestClient))]
        [TestCase("WordPress", "https://example.invalid/xmlrpc.php", typeof(WordPressClient))]
        public void AccountTypeSelectsTheConfiguredProtocol(string clientType, string apiUrl, Type expectedType)
        {
            var account = new BlogAccount("WordPress", clientType, apiUrl, "test-site");
            var credentials = new BlogCredentialsAccessor(Guid.NewGuid().ToString(), null);

            Assert.IsTrue(BlogClientManager.IsValidClientType(account.ClientType));
            IBlogClient client = BlogClientManager.CreateClient(account, credentials);

            Assert.That(client, Is.TypeOf(expectedType));
            Assert.AreEqual(clientType, client.ProtocolName);
        }

        [TestCase("https://example.invalid/blog/api/", "https://example.invalid/blog/api/")]
        [TestCase("https://other.invalid/blog/api/", null)]
        [TestCase("http://example.invalid/blog/api/", null)]
        [TestCase("test-site", null)]
        public void RestAccountUsesItsVerifiedSiteRootOnTheSameHttpsOrigin(string siteId, string expectedRoot)
        {
            var account = new BlogAccount("WordPress REST API", BlogClientManager.WordPressRestClientType,
                "https://example.invalid/blog/", siteId);
            var credentials = new BlogCredentialsAccessor(Guid.NewGuid().ToString(), null);

            IBlogClient client = BlogClientManager.CreateClient(account, credentials);

            var root = (Uri)typeof(WordPressRestClient)
                .GetField("_resolvedRestRoot", BindingFlags.Instance | BindingFlags.NonPublic).GetValue(client);
            Assert.AreEqual(expectedRoot, root?.AbsoluteUri);
        }
    }
}
