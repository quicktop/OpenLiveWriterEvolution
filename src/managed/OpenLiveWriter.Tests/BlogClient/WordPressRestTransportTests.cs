// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Reflection;
using System.Text;
using Newtonsoft.Json.Linq;
using NUnit.Framework;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.Tests.BlogClient
{
    [TestFixture]
    public class WordPressRestTransportTests
    {
        private const BindingFlags StaticPrivate = BindingFlags.Static | BindingFlags.NonPublic;
        private const BindingFlags InstancePrivate = BindingFlags.Instance | BindingFlags.NonPublic;

        [TestCase(" https://EXAMPLE.org/blog/wp-json ", "https://example.org/blog/wp-json/")]
        [TestCase("https://example.org/blog", "https://example.org/blog")]
        [TestCase("https://example.org/blog/custom-api/", "https://example.org/blog/custom-api/")]
        [TestCase("https://example.org/blog/index.php?site=42&rest_route=%2F", "https://example.org/blog/index.php?site=42&rest_route=/")]
        public void NormalizeRestRoot_ValidatesAndPreservesConfiguredAddress(string input, string expected)
        {
            Assert.That(WordPressRestClient.NormalizeRestRoot(input), Is.EqualTo(expected));
        }

        [TestCase("http://example.org/blog/wp-json/")]
        [TestCase("https://user:secret@example.org/blog/wp-json/")]
        [TestCase("https://example.org/blog/wp-json/#fragment")]
        [TestCase("https://example.org/blog/?rest_route=/wp/v2")]
        [TestCase("https://example.org/blog/?rest_route=/&rest_route=/")]
        [TestCase("https://example.org/blog/?%5fmethod=DELETE")]
        public void NormalizeRestRoot_RejectsUnsafeOrNonRootAddresses(string input)
        {
            Assert.Throws<ArgumentException>(() => WordPressRestClient.NormalizeRestRoot(input));
        }

        [TestCase("https://example.org/blog/wp-json/", "posts?context=edit", "https://example.org/blog/wp-json/wp/v2/posts?context=edit")]
        [TestCase("https://example.org/custom/api?site=2", "posts/42?context=edit", "https://example.org/custom/api/wp/v2/posts/42?site=2&context=edit")]
        [TestCase("https://example.org/blog/index.php?site=2&rest_route=/", "media?search=%E4%B8%AD&exclude%5B%5D=4", "https://example.org/blog/index.php?site=2&rest_route=/wp/v2/media&search=%E4%B8%AD&exclude%5B%5D=4")]
        public void BuildRestUri_KeepsSubdirectoryAndMergesQueries(string root, string route, string expected)
        {
            var uri = (Uri)InvokeStatic("BuildRestUri", new Uri(root), route);

            Assert.That(uri.AbsoluteUri, Is.EqualTo(expected));
        }

        [TestCase("https://other.example/posts")]
        [TestCase("//other.example/posts")]
        [TestCase("posts/../users")]
        [TestCase("posts/%2e%2e/users")]
        [TestCase("posts%2fusers")]
        [TestCase("posts\\users")]
        [TestCase("posts#fragment")]
        [TestCase("posts?%72est_route=/users/me")]
        [TestCase("posts?rest_route%5B%5D=/users/me")]
        [TestCase("posts?context=edit;rest_route=/users/me")]
        [TestCase("posts?_method=DELETE")]
        [TestCase("posts?%20_method=DELETE")]
        public void RestRequest_RejectsRouteInjectionBeforeAnyNetworkCall(string route)
        {
            var client = new WordPressRestClient(new Uri("http://example.org/blog/"), null);
            MethodInfo request = typeof(WordPressRestClient).GetMethod("RestRequest", InstancePrivate);

            var ex = Assert.Throws<TargetInvocationException>(() => request.Invoke(client, new object[] { "GET", route, null }));

            Assert.That(ex.InnerException, Is.TypeOf<ArgumentException>());
            Assert.That(ex.InnerException.Message, Does.Not.Contain("complete HTTPS"));
        }

        [TestCase("/blog/custom-api/", "https://example.org/blog/custom-api/")]
        [TestCase("https://example.org/blog/?rest_route=/", "https://example.org/blog/?rest_route=/")]
        [TestCase("https://other.example/blog/wp-json/", null)]
        [TestCase("https://example.org:444/blog/wp-json/", null)]
        [TestCase("http://example.org/blog/wp-json/", null)]
        public void Discovery_UsesOnlyHttpsLinksFromTheConfiguredOrigin(string advertised, string expected)
        {
            var homepage = new Uri("https://example.org/blog/");
            using (var response = new HttpResponseMessage(HttpStatusCode.OK))
            {
                response.Headers.TryAddWithoutValidation("Link", "<" + advertised + ">; rel=\"https://api.w.org/\"");

                var root = (Uri)InvokeStatic("GetAdvertisedRestRoot", homepage, homepage, response);

                Assert.That(root?.AbsoluteUri, Is.EqualTo(expected));
            }
        }

        [TestCase("https://example.invalid/blog/", "https://example.invalid/blog/api/")]
        [TestCase("https://example.invalid/blog/api/", "https://EXAMPLE.invalid/blog/api/")]
        [TestCase("https://example.invalid/blog/", "https://example.invalid/blog/index.php?rest_route=/")]
        public void VerifiedRoot_IsUsedWithoutDiscovery(string configured, string verified)
        {
            var client = new WordPressRestClient(new Uri(configured), null);

            Assert.IsTrue(client.UseVerifiedRestRoot(verified));

            // Reading the site key would contact the site if the root still had to be discovered.
            Assert.That(typeof(WordPressRestClient).GetProperty("RestSiteKey", InstancePrivate).GetValue(client),
                Is.EqualTo(WordPressRestClient.NormalizeRestRoot(verified)));
        }

        [TestCase("https://other.invalid/blog/api/")]
        [TestCase("https://example.invalid:444/blog/api/")]
        [TestCase("http://example.invalid/blog/api/")]
        [TestCase("https://user:secret@example.invalid/blog/api/")]
        [TestCase("not a root")]
        public void VerifiedRoot_MustUseTheConfiguredHttpsOrigin(string verified)
        {
            var client = new WordPressRestClient(new Uri("https://example.invalid/blog/"), null);

            Assert.IsFalse(client.UseVerifiedRestRoot(verified));
            Assert.IsNull(ResolvedRoot(client));
        }

        [Test]
        public void Discovery_ConnectionFailureIsReportedInsteadOfCachingAGuess()
        {
            // Nothing listens on port 1, so discovery fails as it would while the site is offline.
            var client = new WordPressRestClient(new Uri("https://127.0.0.1:1/blog/api/"), null);
            PropertyInfo siteKey = typeof(WordPressRestClient).GetProperty("RestSiteKey", InstancePrivate);

            var ex = Assert.Throws<TargetInvocationException>(() => siteKey.GetValue(client));

            Assert.That(ex.InnerException, Is.TypeOf<BlogClientException>());
            Assert.IsNull(ResolvedRoot(client), "An offline guess such as /blog/api/wp-json/ must not be cached.");
            Assert.IsTrue(client.UseVerifiedRestRoot("https://127.0.0.1:1/blog/api/"));
        }

        [Test]
        public void RestProfile_UsesInjectedTransportAndStableTestSiteKey()
        {
            var client = new WordPressRestClient(new Uri("http://example.org/blog/"), null);
            var profile = new JObject { ["id"] = 7 };
            Func<string, string, JObject, JToken> transport = (method, route, body) =>
            {
                Assert.That(method, Is.EqualTo("GET"));
                Assert.That(route, Is.EqualTo("users/me"));
                Assert.That(body, Is.Null);
                return profile;
            };
            Type clientType = typeof(WordPressRestClient);
            clientType.GetProperty("RestOverride", InstancePrivate).SetValue(client, transport);

            Assert.That(client.RestProfile(), Is.SameAs(profile));
            Assert.That(clientType.GetProperty("RestSiteKey", InstancePrivate).GetValue(client),
                Is.EqualTo("https://wordpress-test.invalid/wp-json/"));
        }

        [Test]
        public void RestUpload_UsesInjectedTransportBeforeReadingFileOrSettings()
        {
            var client = new WordPressRestClient(new Uri("http://example.org/blog/"), null);
            var attachment = new JObject { ["id"] = 12 };
            Func<string, string, string, JToken> transport = (route, path, mimeType) =>
            {
                Assert.That(route, Is.EqualTo("media"));
                Assert.That(path, Is.EqualTo("not-a-file.png"));
                Assert.That(mimeType, Is.EqualTo("image/png"));
                return attachment;
            };
            Type clientType = typeof(WordPressRestClient);
            clientType.GetProperty("UploadOverride", InstancePrivate).SetValue(client, transport);

            var result = clientType.GetMethod("RestUpload", InstancePrivate)
                .Invoke(client, new object[] { "media", "not-a-file.png", "image/png" });

            Assert.That(result, Is.SameAs(attachment));
        }

        [Test]
        public void RestJson_PreservesIsoDateStringsAndUtf8Content()
        {
            using (var content = new StringContent("{\"date_gmt\":\"2026-12-14T07:00:00Z\",\"title\":\"中文草稿\"}", Encoding.UTF8, "application/json"))
            {
                var json = (JToken)InvokeStatic("ReadRestJson", content);

                Assert.That(json["date_gmt"].Type, Is.EqualTo(JTokenType.String));
                Assert.That((string)json["date_gmt"], Is.EqualTo("2026-12-14T07:00:00Z"));
                Assert.That((string)json["title"], Is.EqualTo("中文草稿"));
            }
        }

        [TestCase(HttpStatusCode.Unauthorized, typeof(BlogClientAuthenticationException))]
        [TestCase(HttpStatusCode.Forbidden, typeof(BlogClientAccessDeniedException))]
        [TestCase(HttpStatusCode.BadRequest, typeof(BlogClientProviderException))]
        public void RestErrors_PreserveWordPressCodeWithoutEchoingServerMessage(HttpStatusCode status, Type expected)
        {
            using (var response = new HttpResponseMessage(status))
            {
                response.Content = new StringContent("{\"code\":\"rest_cannot_edit\",\"message\":\"private post content\"}", Encoding.UTF8, "application/json");

                var error = (BlogClientProviderException)InvokeStatic("CreateRestError", response, true);

                Assert.That(error, Is.TypeOf(expected));
                Assert.That(error.ErrorCode, Is.EqualTo("rest_cannot_edit"));
                Assert.That(error.ErrorString, Does.Not.Contain("private post content"));
            }
        }

        [Test]
        public void RestWriteContent_RejectsSecondSerialization()
        {
            Type contentType = typeof(WordPressRestClient).GetNestedType("RestWriteContent", BindingFlags.NonPublic);
            using (var content = (HttpContent)Activator.CreateInstance(contentType, new MemoryStream(Encoding.UTF8.GetBytes("{}"))))
            using (var destination = new MemoryStream())
            {
                content.CopyToAsync(destination).GetAwaiter().GetResult();

                var error = Assert.Throws<HttpRequestException>(() => content.CopyToAsync(destination).GetAwaiter().GetResult());

                Assert.That(error.InnerException, Is.TypeOf<IOException>());
                Assert.That(Encoding.UTF8.GetString(destination.ToArray()), Is.EqualTo("{}"));
            }
        }

        private static Uri ResolvedRoot(WordPressRestClient client)
        {
            return (Uri)typeof(WordPressRestClient).GetField("_resolvedRestRoot", InstancePrivate).GetValue(client);
        }

        private static object InvokeStatic(string method, params object[] args)
        {
            return typeof(WordPressRestClient).GetMethod(method, StaticPrivate).Invoke(null, args);
        }
    }
}
