// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using OpenLiveWriter.BlogClient;
using OpenLiveWriter.BlogClient.Clients;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.PostEditor.Configuration.Settings
{
    internal enum RestAccountReconfigureStatus
    {
        Verified,
        NotRestAccount,
        InvalidAddress,
        UsernameRequired,
        PasswordRequired,
        AuthenticationFailed,
        ConnectionFailed,
        SiteMismatch
    }

    /// <summary>
    /// The outcome of re-verifying a WordPress REST account. A verified result carries the
    /// credentials that WordPress accepted until they are applied to the account copy.
    /// </summary>
    internal sealed class RestAccountReconfigureResult
    {
        internal RestAccountReconfigureResult(RestAccountReconfigureStatus status)
        {
            Status = status;
        }

        internal RestAccountReconfigureResult(string accountId, string hostBlogId, string restRoot, string username,
            string password, bool reusedStoredPassword)
            : this(RestAccountReconfigureStatus.Verified)
        {
            AccountId = accountId;
            HostBlogId = hostBlogId;
            RestRoot = restRoot;
            Username = username;
            Password = password;
            ReusedStoredPassword = reusedStoredPassword;
        }

        public RestAccountReconfigureStatus Status { get; private set; }
        public bool Succeeded { get { return Status == RestAccountReconfigureStatus.Verified; } }
        public string AccountId { get; private set; }
        public string HostBlogId { get; private set; }
        public string RestRoot { get; private set; }
        public string Username { get; private set; }
        public bool ReusedStoredPassword { get; private set; }
        internal string Password { get; private set; }

        internal void Clear()
        {
            Password = null;
        }
    }

    /// <summary>
    /// Re-verifies an existing WordPress REST account without the XML-RPC configuration wizard.
    /// The saved application password is only reused for the exact address and username it was
    /// saved with, and the verified site must be the one the account already represents.
    /// </summary>
    internal sealed class RestAccountReconfigurer
    {
        internal const string PasswordMask = "••••••••";

        internal delegate BlogInfo[] SiteVerifier(Uri restRoot, IBlogCredentialsAccessor credentials);

        // Null for the real WordPress REST API, which can also skip discovery for a verified root.
        private readonly SiteVerifier _verifier;

        public RestAccountReconfigurer()
        {
        }

        internal RestAccountReconfigurer(SiteVerifier verifier)
        {
            if (verifier == null)
                throw new ArgumentNullException(nameof(verifier));
            _verifier = verifier;
        }

        public static bool IsRestAccount(TemporaryBlogSettings settings)
        {
            return settings != null &&
                string.Equals(settings.ClientType, BlogClientManager.WordPressRestClientType, StringComparison.OrdinalIgnoreCase);
        }

        /// <summary>
        /// Text for the read-only password box: never the secret itself, nor its length.
        /// </summary>
        public static string MaskedPassword(string password)
        {
            return string.IsNullOrEmpty(password) ? string.Empty : PasswordMask;
        }

        public static bool CanReuseStoredPassword(TemporaryBlogSettings settings, string address, string username)
        {
            if (!IsRestAccount(settings) || settings.Credentials == null ||
                string.IsNullOrEmpty(settings.Credentials.Password))
            {
                return false;
            }

            string storedRoot = TryNormalize(settings.PostApiUrl);
            string requestedRoot = TryNormalize(address);
            return storedRoot != null && requestedRoot != null &&
                string.Equals(storedRoot, requestedRoot, StringComparison.Ordinal) &&
                string.Equals(settings.Credentials.Username ?? string.Empty, (username ?? string.Empty).Trim(), StringComparison.Ordinal);
        }

        /// <summary>
        /// Contacts WordPress with the requested address and credentials. Does not modify settings.
        /// A blank password means "re-verify with the saved password", which is only allowed when
        /// neither the address nor the username changed.
        /// </summary>
        public RestAccountReconfigureResult Verify(TemporaryBlogSettings settings, string address, string username, string enteredPassword)
        {
            if (!IsRestAccount(settings))
                return new RestAccountReconfigureResult(RestAccountReconfigureStatus.NotRestAccount);

            string restRoot = TryNormalize(address);
            if (restRoot == null)
                return new RestAccountReconfigureResult(RestAccountReconfigureStatus.InvalidAddress);

            username = (username ?? string.Empty).Trim();
            if (username.Length == 0 || username.IndexOf(':') >= 0)
                return new RestAccountReconfigureResult(RestAccountReconfigureStatus.UsernameRequired);

            bool reuseStoredPassword = string.IsNullOrWhiteSpace(enteredPassword);
            string password;
            if (reuseStoredPassword)
            {
                if (!CanReuseStoredPassword(settings, restRoot, username))
                    return new RestAccountReconfigureResult(RestAccountReconfigureStatus.PasswordRequired);
                password = settings.Credentials.Password;
            }
            else
            {
                password = enteredPassword;
            }

            // A fresh account ID keeps the process-wide transient credential cache of the existing
            // account (which may hold the old password) out of this verification.
            var credentials = new TemporaryBlogCredentials { Username = username, Password = password };
            var accessor = new BlogCredentialsAccessor(Guid.NewGuid().ToString(), credentials);
            try
            {
                // The stored site ID is the root WordPress accepted before. Re-verifying that root
                // must not rediscover it, so a custom prefix is never replaced by a guess.
                string storedRoot = TryNormalize(settings.HostBlogId);
                bool isVerifiedRoot = storedRoot != null && string.Equals(storedRoot, restRoot, StringComparison.Ordinal);
                BlogInfo[] sites = _verifier != null
                    ? _verifier(new Uri(restRoot), accessor)
                    : VerifyWithRestApi(new Uri(restRoot), accessor, isVerifiedRoot ? storedRoot : null);
                if (sites == null || sites.Length != 1 || sites[0] == null)
                    return new RestAccountReconfigureResult(RestAccountReconfigureStatus.ConnectionFailed);

                if (!IsSameSite(settings.HostBlogId, sites[0].Id))
                    return new RestAccountReconfigureResult(RestAccountReconfigureStatus.SiteMismatch);

                // Store the endpoint WordPress accepted (the site ID), not the entered homepage, so
                // later sessions use it directly instead of discovering it again.
                string verifiedRoot = TryNormalize(sites[0].Id);
                if (verifiedRoot == null || !IsSameOrigin(restRoot, verifiedRoot))
                    return new RestAccountReconfigureResult(RestAccountReconfigureStatus.ConnectionFailed);

                return new RestAccountReconfigureResult(settings.Id, settings.HostBlogId, verifiedRoot, username, password,
                    reuseStoredPassword);
            }
            catch (BlogClientAuthenticationException)
            {
                return new RestAccountReconfigureResult(RestAccountReconfigureStatus.AuthenticationFailed);
            }
            catch (Exception)
            {
                // Server exceptions may echo response text or URLs; report a fixed message instead.
                return new RestAccountReconfigureResult(RestAccountReconfigureStatus.ConnectionFailed);
            }
            finally
            {
                accessor.TransientCredentials = null;
                credentials.Clear();
            }
        }

        /// <summary>
        /// Writes a verified result to the account copy. Only the REST root and credentials change;
        /// the account ID, site identity, client type, name and homepage stay as they were.
        /// </summary>
        public static void Apply(TemporaryBlogSettings settings, RestAccountReconfigureResult result)
        {
            if (!IsRestAccount(settings))
                throw new InvalidOperationException("Only WordPress REST API accounts can be updated here.");
            if (result == null || !result.Succeeded || result.Password == null)
                throw new InvalidOperationException("The WordPress REST account has not been verified.");
            if (!string.Equals(settings.Id, result.AccountId, StringComparison.Ordinal) ||
                !string.Equals(settings.HostBlogId, result.HostBlogId, StringComparison.Ordinal))
            {
                throw new InvalidOperationException("The verification belongs to a different account.");
            }

            settings.SetProvider(settings.ProviderId, settings.ServiceName, result.RestRoot, settings.ClientType);
            settings.Credentials.Username = result.Username;
            settings.Credentials.Password = result.Password;
            settings.SavePassword = true;
            result.Clear();

            // Editor clients look up cached credentials by account ID; drop them so the account
            // cannot keep using an earlier password, possibly against the new address.
            new BlogCredentialsAccessor(settings.Id, settings.Credentials).TransientCredentials = null;
        }

        public static string Message(RestAccountReconfigureStatus status, bool chinese)
        {
            switch (status)
            {
                case RestAccountReconfigureStatus.Verified:
                    return chinese ? "已重新驗證 WordPress 帳號。" : "The WordPress account was verified.";
                case RestAccountReconfigureStatus.NotRestAccount:
                    return chinese ? "此帳號不是 WordPress REST API 帳號。" : "This account is not a WordPress REST API account.";
                case RestAccountReconfigureStatus.InvalidAddress:
                    return chinese ? "請輸入有效的 HTTPS 網站或 REST API 網址。" : "Enter a valid HTTPS website or REST API address.";
                case RestAccountReconfigureStatus.UsernameRequired:
                    return chinese ? "請輸入 WordPress 使用者名稱。" : "Enter your WordPress username.";
                case RestAccountReconfigureStatus.PasswordRequired:
                    return chinese
                        ? "網址或使用者名稱已變更，請輸入這個網址的應用程式密碼。已儲存的密碼不會送往新網址。"
                        : "The address or username changed. Enter an application password for it; the saved password is not sent to a new address.";
                case RestAccountReconfigureStatus.AuthenticationFailed:
                    return chinese
                        ? "WordPress 拒絕了這組憑證。請確認使用者名稱及應用程式密碼。"
                        : "WordPress declined the credentials. Check the username and application password.";
                case RestAccountReconfigureStatus.SiteMismatch:
                    return chinese
                        ? "這個網址連到的是另一個 WordPress 網站。若要使用該網站，請另外新增帳號。"
                        : "This address belongs to a different WordPress site. Add a separate account to use that site.";
                default:
                    return chinese
                        ? "無法連線至 WordPress REST API。請確認網址後再試一次。"
                        : "Could not connect to the WordPress REST API. Check the address and try again.";
            }
        }

        internal static bool IsSameSite(string storedSiteId, string verifiedSiteId)
        {
            if (string.IsNullOrWhiteSpace(storedSiteId) || string.IsNullOrWhiteSpace(verifiedSiteId))
                return false;

            string stored = TryNormalize(storedSiteId) ?? storedSiteId.Trim();
            string verified = TryNormalize(verifiedSiteId) ?? verifiedSiteId.Trim();
            return string.Equals(stored, verified, StringComparison.Ordinal);
        }

        private static string TryNormalize(string address)
        {
            if (string.IsNullOrWhiteSpace(address))
                return null;

            try
            {
                return WordPressRestClient.NormalizeRestRoot(address);
            }
            catch (ArgumentException)
            {
                return null;
            }
        }

        private static bool IsSameOrigin(string requestedRoot, string verifiedRoot)
        {
            Uri requested = new Uri(requestedRoot), verified = new Uri(verifiedRoot);
            return verified.Scheme == Uri.UriSchemeHttps && requested.Scheme == Uri.UriSchemeHttps &&
                verified.Port == requested.Port &&
                string.Equals(verified.IdnHost, requested.IdnHost, StringComparison.OrdinalIgnoreCase);
        }

        private static BlogInfo[] VerifyWithRestApi(Uri restRoot, IBlogCredentialsAccessor credentials, string verifiedRoot)
        {
            var client = new WordPressRestClient(restRoot, credentials);
            if (verifiedRoot != null)
                client.UseVerifiedRestRoot(verifiedRoot);
            return client.GetUsersBlogs();
        }
    }
}
