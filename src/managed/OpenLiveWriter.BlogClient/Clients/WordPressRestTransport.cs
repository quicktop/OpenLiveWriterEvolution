// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Net.Security;
using System.Security.Authentication;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.BlogClient.Clients
{
    public partial class WordPressRestClient : WordPressClient
    {
        private const string RestNamespace = "wp/v2";
        private const string RestRouteParameter = "rest_route";
        private const string RestApiRelation = "https://api.w.org/";
        private const string RestErrorTitle = "WordPress REST API";
        private const string RestCheckBeforeRetry = " Check WordPress before repeating this change.";

        private static readonly Regex RestRoutePathPattern = new Regex(@"\A[A-Za-z0-9_-]+(?:/[A-Za-z0-9_-]+)*/?\z");
        private static readonly Regex RestQueryNamePattern = new Regex(@"\A[A-Za-z0-9_]+(?:\[[A-Za-z0-9_]*\])*\z");
        private static readonly Regex RestErrorCodePattern = new Regex(@"\A[A-Za-z0-9_-]{1,96}\z");
        private static readonly Regex RestDiscoveryLinkPattern = new Regex(
            @"<(?<url>[^<>]+)>\s*;\s*rel\s*=\s*(?:""(?<rel>[^""]+)""|(?<rel>[^,;\s]+))",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        private readonly Uri _restPostApiUrl;
        private readonly object _restRootLock = new object();
        private Uri _resolvedRestRoot;

        public WordPressRestClient(Uri postApiUrl, IBlogCredentialsAccessor credentials)
            : base(postApiUrl, credentials)
        {
            _restPostApiUrl = postApiUrl;
        }

        internal Func<string, string, JObject, JToken> RestOverride { get; set; }
        internal Func<string, string, string, JToken> UploadOverride { get; set; }

        private string RestSiteKey
        {
            get
            {
                return RestOverride != null || UploadOverride != null
                    ? "https://wordpress-test.invalid/wp-json/"
                    : ResolveRestRoot().AbsoluteUri;
            }
        }

        /// <summary>
        /// Validates an HTTPS site address or REST root without contacting the site.
        /// An unmarked path can be a homepage or a custom root, so resolution happens on first use.
        /// </summary>
        public static string NormalizeRestRoot(string value)
        {
            Uri root;
            if (!Uri.TryCreate(value == null ? null : value.Trim(), UriKind.Absolute, out root) ||
                !root.IsWellFormedOriginalString() || root.Scheme != Uri.UriSchemeHttps ||
                string.IsNullOrEmpty(root.Host) || !string.IsNullOrEmpty(root.UserInfo) ||
                !string.IsNullOrEmpty(root.Fragment))
            {
                throw new ArgumentException("Enter a complete HTTPS WordPress address without credentials or a fragment.", nameof(value));
            }

            int restRouteIndex;
            List<string> query = ReadRestQuery(root.Query.TrimStart('?'), true, out restRouteIndex);
            if (restRouteIndex >= 0)
                query[restRouteIndex] = RestRouteParameter + "=/";

            string path = root.GetLeftPart(UriPartial.Path);
            if (restRouteIndex < 0 && IsPrettyRestRoot(root.AbsolutePath) && !path.EndsWith("/", StringComparison.Ordinal))
                path += "/";

            return query.Count == 0 ? path : path + "?" + string.Join("&", query);
        }

        /// <summary>
        /// Uses a REST root that WordPress already accepted for this account (its site ID), so a
        /// custom root is not rediscovered or replaced by a guess. The root must be an HTTPS address
        /// on the same origin as the configured address; otherwise it is ignored and false is returned.
        /// </summary>
        public bool UseVerifiedRestRoot(string verifiedRoot)
        {
            Uri configured, verified;
            try
            {
                configured = new Uri(NormalizeRestRoot(_restPostApiUrl?.OriginalString));
                verified = new Uri(NormalizeRestRoot(verifiedRoot));
            }
            catch (ArgumentException)
            {
                return false;
            }

            if (!IsSameRestOrigin(configured, verified))
                return false;

            lock (_restRootLock)
            {
                if (_resolvedRestRoot == null)
                    _resolvedRestRoot = verified;
                return _resolvedRestRoot == verified;
            }
        }

        public JToken RestProfile()
        {
            return RestRequest("GET", "users/me");
        }

        private JToken RestRequest(string method, string route, JObject body = null)
        {
            var send = RestOverride;
            if (send != null)
                return send(method, route, body);

            using (var request = CreateRestRequest(new HttpMethod(method), route))
            {
                if (body != null || request.Method == HttpMethod.Post)
                {
                    string json = body == null ? "{}" : body.ToString(Newtonsoft.Json.Formatting.None);
                    request.Content = new RestWriteContent(new MemoryStream(Encoding.UTF8.GetBytes(json)));
                    request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/json") { CharSet = "utf-8" };
                }

                return SendRestRequest(request, TimeSpan.FromSeconds(30));
            }
        }

        private JToken RestUpload(string route, string filePath, string mimeType)
        {
            var upload = UploadOverride;
            if (upload != null)
                return upload(route, filePath, mimeType);

            using (var request = CreateRestRequest(HttpMethod.Post, route))
            {
                MediaTypeHeaderValue contentType;
                if (!MediaTypeHeaderValue.TryParse(mimeType, out contentType))
                    contentType = new MediaTypeHeaderValue("application/octet-stream");

                FileStream file;
                try
                {
                    file = File.OpenRead(filePath);
                }
                catch (IOException)
                {
                    throw new BlogClientException(RestErrorTitle, "Writer could not open the media file for upload.");
                }
                catch (UnauthorizedAccessException)
                {
                    throw new BlogClientException(RestErrorTitle, "Writer does not have permission to read the media file.");
                }

                request.Content = new RestWriteContent(file);
                request.Content.Headers.ContentType = contentType;
                // WordPress's raw upload endpoint expects a plain filename parameter.
                string name = Regex.Replace(Path.GetFileName(filePath), @"[^A-Za-z0-9 ._-]", "_");
                request.Content.Headers.ContentDisposition = new ContentDispositionHeaderValue("attachment")
                {
                    FileName = "\"" + name + "\""
                };
                return SendRestRequest(request, TimeSpan.FromMinutes(2));
            }
        }

        private HttpRequestMessage CreateRestRequest(HttpMethod method, string route)
        {
            // Validate before discovery so a malformed route does not initiate any network activity.
            ValidateRestRoute(route);
            Uri uri = BuildRestUri(ResolveRestRoot(), route);
            string username, password;
            ReadRestCredentials(out username, out password);

            var request = new HttpRequestMessage(method, uri);
            request.Headers.Authorization = new AuthenticationHeaderValue("Basic",
                Convert.ToBase64String(Encoding.UTF8.GetBytes(username + ":" + password)));
            request.Headers.Accept.Add(new MediaTypeWithQualityHeaderValue("application/json"));
            if (method != HttpMethod.Get)
                request.Headers.ConnectionClose = true;
            return request;
        }

        // Shared by the C# transport and the Rust reader so both send the same application password.
        private void ReadRestCredentials(out string username, out string password)
        {
            var transient = Credentials == null ? null : Credentials.TransientCredentials as TransientCredentials;
            username = transient == null ? Credentials?.Username : transient.Username;
            password = transient == null ? Credentials?.Password : transient.Password;
            password = password == null ? null : password.Replace(" ", string.Empty);
            if (string.IsNullOrEmpty(username) || username.IndexOf(':') >= 0 || string.IsNullOrEmpty(password))
                throw new BlogClientAuthenticationException("401", "Enter the WordPress username and application password.");
        }

        private Uri ResolveRestRoot()
        {
            lock (_restRootLock)
            {
                if (_resolvedRestRoot == null)
                {
                    Uri configured;
                    try
                    {
                        configured = new Uri(NormalizeRestRoot(_restPostApiUrl?.OriginalString));
                    }
                    catch (ArgumentException ex)
                    {
                        throw new BlogClientException(RestErrorTitle, ex.Message);
                    }

                    _resolvedRestRoot = IsExplicitRestRoot(configured) ? configured : DiscoverRestRoot(configured);
                }

                return _resolvedRestRoot;
            }
        }

        private static Uri DiscoverRestRoot(Uri configured)
        {
            try
            {
                TimeSpan timeout = TimeSpan.FromSeconds(10);
                using (var client = CreateRestHttpClient(timeout))
                using (var deadline = new CancellationTokenSource(timeout))
                {
                    Uri homepage = configured;
                    for (int hop = 0; hop < 4; hop++)
                    {
                        using (var request = new HttpRequestMessage(HttpMethod.Head, homepage))
                        using (var response = client.SendAsync(request, deadline.Token).GetAwaiter().GetResult())
                        {
                            Uri advertised = GetAdvertisedRestRoot(configured, homepage, response);
                            if (advertised != null)
                                return advertised;

                            Uri target = response.Headers.Location;
                            if (!IsRestRedirect(response.StatusCode) || target == null)
                                break;

                            target = NormalizeDiscoveredRoot(configured, homepage, target.OriginalString);
                            if (target == null || target == homepage)
                                break;

                            if (IsExplicitRestRoot(target))
                                return target;

                            homepage = target;
                        }
                    }

                    // WordPress may omit Link for direct requests to a custom REST index.
                    using (var request = new HttpRequestMessage(HttpMethod.Get, homepage))
                    using (var response = client.SendAsync(request, deadline.Token).GetAwaiter().GetResult())
                    {
                        Uri advertised = GetAdvertisedRestRoot(configured, homepage, response);
                        if (advertised != null)
                            return advertised;

                        var namespaces = response.IsSuccessStatusCode && IsRestJson(response.Content)
                            ? (ReadRestJson(response.Content) as JObject)?["namespaces"] as JArray
                            : null;
                        if (namespaces != null)
                        {
                            foreach (var item in namespaces)
                                if (item.Type == JTokenType.String && (string)item == RestNamespace)
                                    return homepage;
                        }
                    }

                    configured = homepage;
                }
            }
            // A failed connection proves nothing about the address. Report it instead of caching a
            // guess, which would turn a custom REST prefix into /wp-json/ for this client's lifetime.
            catch (HttpRequestException ex)
            {
                throw CreateRestConnectionError(ex, false);
            }
            catch (OperationCanceledException)
            {
                throw new BlogClientException(RestErrorTitle, "The WordPress request timed out.");
            }
            catch (IOException)
            {
                throw new BlogClientException(RestErrorTitle, "Writer could not finish the WordPress transfer.");
            }
            catch (JsonException) { }

            string path = configured.GetLeftPart(UriPartial.Path);
            if (configured.AbsolutePath.EndsWith("/index.php", StringComparison.OrdinalIgnoreCase))
                path = path.Substring(0, path.Length - "index.php".Length);
            return new Uri(path.TrimEnd('/') + "/wp-json/" + configured.Query);
        }

        private static Uri GetAdvertisedRestRoot(Uri configured, Uri homepage, HttpResponseMessage response)
        {
            IEnumerable<string> values;
            if (!response.Headers.TryGetValues("Link", out values))
                return null;

            foreach (string value in values)
            {
                foreach (Match link in RestDiscoveryLinkPattern.Matches(value))
                {
                    if (Array.IndexOf(link.Groups["rel"].Value.Split(' '), RestApiRelation) < 0)
                        continue;

                    Uri target = NormalizeDiscoveredRoot(configured, homepage, link.Groups["url"].Value);
                    if (target != null)
                        return target;
                }
            }

            return null;
        }

        private static Uri NormalizeDiscoveredRoot(Uri configured, Uri homepage, string address)
        {
            Uri target;
            if (!Uri.TryCreate(homepage, address, out target) || !IsSameRestOrigin(configured, target))
                return null;

            try
            {
                return new Uri(NormalizeRestRoot(target.AbsoluteUri));
            }
            catch (ArgumentException)
            {
                return null;
            }
        }

        internal static bool IsSameRestOrigin(Uri configured, Uri target)
        {
            return target.Scheme == Uri.UriSchemeHttps && target.Port == configured.Port &&
                string.Equals(target.IdnHost, configured.IdnHost, StringComparison.OrdinalIgnoreCase) &&
                string.IsNullOrEmpty(target.UserInfo) && string.IsNullOrEmpty(target.Fragment);
        }

        private static bool IsPrettyRestRoot(string path)
        {
            return path.TrimEnd('/').EndsWith("/wp-json", StringComparison.OrdinalIgnoreCase);
        }

        private static bool IsExplicitRestRoot(Uri root)
        {
            int restRouteIndex;
            ReadRestQuery(root.Query.TrimStart('?'), true, out restRouteIndex);
            return restRouteIndex >= 0 || IsPrettyRestRoot(root.AbsolutePath);
        }

        private static void ValidateRestRoute(string route)
        {
            if (string.IsNullOrEmpty(route) || route.IndexOf('#') >= 0 || route.IndexOf('\\') >= 0)
                throw new ArgumentException("Use a relative WordPress REST resource route.", nameof(route));

            string[] parts = route.Split(new[] { '?' }, 2);
            if (!RestRoutePathPattern.IsMatch(parts[0]))
                throw new ArgumentException("Use a relative WordPress REST resource route.", nameof(route));

            if (parts.Length == 2)
            {
                int restRouteIndex;
                ReadRestQuery(parts[1], false, out restRouteIndex);
            }
        }

        private static Uri BuildRestUri(Uri root, string route)
        {
            string[] parts = route.Split(new[] { '?' }, 2);
            string resource = RestNamespace + "/" + parts[0];
            int restRouteIndex;
            List<string> query = ReadRestQuery(root.Query.TrimStart('?'), true, out restRouteIndex);
            string path = root.GetLeftPart(UriPartial.Path);

            if (restRouteIndex >= 0)
                query[restRouteIndex] = RestRouteParameter + "=/" + resource;
            else
                path = path.TrimEnd('/') + "/" + resource;

            if (parts.Length == 2 && parts[1].Length > 0)
                query.Add(parts[1]);

            return new Uri(query.Count == 0 ? path : path + "?" + string.Join("&", query));
        }

        private static List<string> ReadRestQuery(string query, bool isRoot, out int restRouteIndex)
        {
            restRouteIndex = -1;
            var parameters = new List<string>();
            if (query.IndexOf(';') >= 0)
                throw new ArgumentException("Use ampersands to separate WordPress REST query parameters.");

            foreach (string parameter in query.Split(new[] { '&' }, StringSplitOptions.RemoveEmptyEntries))
            {
                string[] pair = parameter.Split(new[] { '=' }, 2);
                string name = HttpUtility.UrlDecode(pair[0]);
                if (!RestQueryNamePattern.IsMatch(name))
                    throw new ArgumentException("The WordPress REST query contains an invalid parameter name.");

                int bracket = name.IndexOf('[');
                string scalarName = bracket < 0 ? name : name.Substring(0, bracket);
                if (string.Equals(scalarName, "_method", StringComparison.OrdinalIgnoreCase))
                    throw new ArgumentException("The WordPress REST query cannot override the request method.");

                if (string.Equals(scalarName, RestRouteParameter, StringComparison.OrdinalIgnoreCase))
                {
                    if (!isRoot || name != RestRouteParameter || restRouteIndex >= 0 ||
                        pair.Length != 2 || HttpUtility.UrlDecode(pair[1]) != "/")
                        throw new ArgumentException("The REST root must have a single rest_route=/ parameter.");

                    restRouteIndex = parameters.Count;
                }

                parameters.Add(parameter);
            }

            return parameters;
        }

        private static HttpClient CreateRestHttpClient(TimeSpan timeout)
        {
            var handler = new HttpClientHandler
            {
                AllowAutoRedirect = false,
                UseCookies = false,
                AutomaticDecompression = DecompressionMethods.GZip | DecompressionMethods.Deflate,
                // Permit HTTPS on older hosts without changing the TLS policy of other clients.
                SslProtocols = SslProtocols.Tls12,
                ServerCertificateCustomValidationCallback = (request, certificate, chain, errors) => errors == SslPolicyErrors.None
            };
            return new HttpClient(handler) { Timeout = timeout, MaxResponseContentBufferSize = 32 * 1024 * 1024 };
        }

        private static JToken SendRestRequest(HttpRequestMessage request, TimeSpan timeout)
        {
            bool writes = request.Method != HttpMethod.Get && request.Method != HttpMethod.Head &&
                request.Method != HttpMethod.Options;
            try
            {
                using (var client = CreateRestHttpClient(timeout))
                using (var response = client.SendAsync(request).GetAwaiter().GetResult())
                {
                    if (!response.IsSuccessStatusCode)
                        throw CreateRestError(response, writes);

                    if (response.StatusCode == HttpStatusCode.NoContent)
                        return JValue.CreateNull();

                    return ReadRestJson(response.Content);
                }
            }
            catch (OperationCanceledException)
            {
                throw new BlogClientException(RestErrorTitle, "The WordPress request timed out." + (writes ? RestCheckBeforeRetry : string.Empty));
            }
            catch (HttpRequestException ex)
            {
                throw CreateRestConnectionError(ex, writes);
            }
            catch (IOException)
            {
                throw new BlogClientException(RestErrorTitle, "Writer could not finish the WordPress transfer." + (writes ? RestCheckBeforeRetry : string.Empty));
            }
            catch (JsonException)
            {
                throw new BlogClientException(RestErrorTitle, "WordPress returned an invalid JSON response." + (writes ? RestCheckBeforeRetry : string.Empty));
            }
        }

        private sealed class RestNotSentException : BlogClientException
        {
            internal RestNotSentException(string message) : base(RestErrorTitle, message) { }
        }

        private static BlogClientException CreateRestConnectionError(HttpRequestException ex, bool writes)
        {
            var networkError = ex.GetBaseException() as WebException;
            bool tlsError = networkError != null && (networkError.Status == WebExceptionStatus.TrustFailure || networkError.Status == WebExceptionStatus.SecureChannelFailure);
            string message = tlsError
                ? "Writer could not establish a trusted HTTPS connection to WordPress. Check the site certificate and TLS configuration."
                : "The WordPress connection failed before Writer received a complete response.";
            var web = ex.InnerException as WebException ?? networkError;
            if (writes && (tlsError || (web != null && (web.Status == WebExceptionStatus.NameResolutionFailure ||
                web.Status == WebExceptionStatus.ProxyNameResolutionFailure || web.Status == WebExceptionStatus.ConnectFailure))))
                return new RestNotSentException(message);
            return new BlogClientException(RestErrorTitle, message + (writes && !tlsError ? RestCheckBeforeRetry : string.Empty));
        }

        private static bool IsRestJson(HttpContent content)
        {
            string type = content?.Headers.ContentType?.MediaType;
            return type != null && (type.Equals("application/json", StringComparison.OrdinalIgnoreCase) ||
                type.EndsWith("+json", StringComparison.OrdinalIgnoreCase));
        }

        private static JToken ReadRestJson(HttpContent content)
        {
            using (var source = new StreamReader(content.ReadAsStreamAsync().GetAwaiter().GetResult(), Encoding.UTF8))
            using (var reader = new JsonTextReader(source) { DateParseHandling = DateParseHandling.None, MaxDepth = 64 })
            {
                JToken value = JToken.ReadFrom(reader);
                if (reader.Read())
                    throw new JsonReaderException("The REST response contains trailing data.");
                return value;
            }
        }

        private static bool IsRestRedirect(HttpStatusCode status)
        {
            int code = (int)status;
            return code == 301 || code == 302 || code == 303 || code == 307 || code == 308;
        }

        private static BlogClientException CreateRestError(HttpResponseMessage response, bool writes)
        {
            int status = (int)response.StatusCode;
            string code = status.ToString(CultureInfo.InvariantCulture);
            if (IsRestRedirect(response.StatusCode))
                return new BlogClientProviderException(code, "WordPress redirected the REST request. Use the final HTTPS REST root in the account settings.");

            if (IsRestJson(response.Content))
            {
                try
                {
                    JToken errorCode = (ReadRestJson(response.Content) as JObject)?["code"];
                    if (errorCode?.Type == JTokenType.String && RestErrorCodePattern.IsMatch((string)errorCode))
                        code = (string)errorCode;
                }
                catch (JsonException) { }
            }

            switch (status)
            {
                case 401:
                    return new BlogClientAuthenticationException(code, "WordPress rejected the credentials. Check the username and application password.");
                case 403:
                    return new BlogClientAccessDeniedException(code, "This WordPress account does not have permission to perform the operation.");
                case 404:
                    return new BlogClientProviderException(code, "WordPress could not find the requested resource. Check the REST root and whether the resource still exists.");
                case 405:
                    return new BlogClientProviderException(code, "This WordPress REST endpoint does not support the request method.");
                case 413:
                    return new BlogClientProviderException(code, "The content exceeds the upload limit on the WordPress server.");
                case 415:
                    return new BlogClientProviderException(code, "WordPress does not accept this media type.");
                case 429:
                    return new BlogClientProviderException(code, "WordPress is limiting requests. Wait before trying again.");
                default:
                    string message = string.Format(CultureInfo.InvariantCulture, "WordPress rejected the request (HTTP {0}).", status);
                    return new BlogClientProviderException(code, message + (writes && status >= 500 ? RestCheckBeforeRetry : string.Empty));
            }
        }

        private sealed class RestWriteContent : StreamContent
        {
            private int _started;

            public RestWriteContent(Stream stream) : base(stream)
            {
                Headers.ContentLength = stream.Length - stream.Position;
            }

            protected override Task SerializeToStreamAsync(Stream stream, TransportContext context)
            {
                // The .NET Framework HTTP handler can request a fresh copy of the content on transport failures.
                if (Interlocked.Exchange(ref _started, 1) != 0)
                    throw new IOException("A WordPress REST write was already attempted.");

                return base.SerializeToStreamAsync(stream, context);
            }
        }
    }
}
