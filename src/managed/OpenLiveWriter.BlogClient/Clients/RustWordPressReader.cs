// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.IO;
using System.Runtime.ExceptionServices;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.BlogClient.Clients
{
    /// <summary>
    /// Read-only WordPress REST page reader backed by olw_wordpress.dll (src/rust/wordpress).
    /// 以 olw_wordpress.dll 實作的唯讀 WordPress REST 分頁讀取器。
    /// </summary>
    /// <remarks>
    /// The DLL is loaded lazily, only from Writer's application directory, and only after the user
    /// asks to read from WordPress. When it is missing, cannot be loaded or reports another ABI,
    /// <see cref="Shared"/> is null and callers keep using the C# REST transport.
    /// The DLL only sends GET requests: it never publishes, saves drafts or retries writes.
    /// 只從應用程式目錄延遲載入；找不到或 ABI 不符時回傳 null，呼叫端改用 C# REST。DLL 只送出 GET。
    /// </remarks>
    public sealed class RustWordPressReader
    {
        public const string LibraryName = "olw_wordpress.dll";
        public const int AbiVersion = 1;
        public const int PageSize = 50;

        public const string AbiExportName = "olw_wordpress_abi";
        public const string FetchExportName = "olw_wordpress_fetch_page";
        public const string CancelExportName = "olw_wordpress_cancel";
        private const string ReleaseExport = "olw_wordpress_release";
        private const string ErrorTitle = "WordPress REST API";

        private static readonly Lazy<RustWordPressReader> SharedReader = new Lazy<RustWordPressReader>(
            () => TryLoad(ApplicationDirectory), LazyThreadSafetyMode.ExecutionAndPublication);
        private static long _nextTicket = DateTime.UtcNow.Ticks & 0x0FFFFFFFFFFFL;

        private readonly Func<string, byte[], byte[]> _invoke;

        /// <summary>
        /// Uses a custom invoker, for tests or another host. The invoker receives an export name and
        /// UTF-8 JSON, and returns UTF-8 JSON or throws <see cref="RustWordPressException"/>.
        /// </summary>
        public RustWordPressReader(Func<string, byte[], byte[]> invoke)
        {
            if (invoke == null)
                throw new ArgumentNullException(nameof(invoke));
            _invoke = invoke;
        }

        /// <summary>The reader loaded from the application directory, or null to use the C# transport.</summary>
        public static RustWordPressReader Shared
        {
            get { return SharedReader.Value; }
        }

        private static string ApplicationDirectory
        {
            get
            {
                string location = typeof(RustWordPressReader).Assembly.Location;
                return string.IsNullOrEmpty(location) ? AppDomain.CurrentDomain.BaseDirectory : Path.GetDirectoryName(location);
            }
        }

        /// <summary>
        /// Loads olw_wordpress.dll from <paramref name="directory"/> by full path. Dependencies are resolved only from
        /// that directory and System32, never from the current directory or PATH. Returns null on any failure.
        /// </summary>
        public static RustWordPressReader TryLoad(string directory)
        {
            try
            {
                if (string.IsNullOrEmpty(directory))
                    return null;
                string folder = Path.GetFullPath(directory).TrimEnd(Path.DirectorySeparatorChar, Path.AltDirectorySeparatorChar);
                string path = Path.GetFullPath(Path.Combine(folder, LibraryName));
                var file = new FileInfo(path);
                if (!string.Equals(file.DirectoryName, folder, StringComparison.OrdinalIgnoreCase) || !file.Exists ||
                    (file.Attributes & FileAttributes.ReparsePoint) != 0)
                    return null;

                NativeLibrary library = NativeLibrary.Load(path);
                if (library == null)
                    return null;
                var reader = new RustWordPressReader(library.Invoke);
                if (!reader.HasExpectedAbi())
                    return null; // Keep the module mapped; it is never called again.
                return reader;
            }
            catch (Exception ex) when (!(ex is OutOfMemoryException) && !(ex is StackOverflowException))
            {
                return null;
            }
        }

        private bool HasExpectedAbi()
        {
            JObject abi = ParseObject(_invoke(AbiExportName, new byte[0]), 4);
            return (int?)abi["abi"] == AbiVersion && (bool?)abi["read_only"] == true && (int?)abi["per_page"] == PageSize;
        }

        /// <summary>
        /// Reads one page of posts plus the categories and tags they reference. Blocks the calling thread
        /// (call it from a background thread); cancellation returns at once and stops the DLL between reads.
        /// 讀取一頁文章與其分類、標籤；請在背景執行緒呼叫。取消會立即返回並通知 DLL 停止。
        /// </summary>
        /// <returns>{"page","per_page","editable","items":[...],"categories":[...],"tags":[...],"total_pages","has_more"}</returns>
        public JObject FetchPage(string restRoot, string username, string password, int page, CancellationToken cancel)
        {
            if (page < 1)
                throw new ArgumentOutOfRangeException(nameof(page));
            cancel.ThrowIfCancellationRequested();

            long ticket = Interlocked.Increment(ref _nextTicket);
            byte[] input = Encoding.UTF8.GetBytes(new JObject
            {
                ["root"] = restRoot ?? string.Empty,
                ["username"] = username ?? string.Empty,
                ["password"] = password ?? string.Empty,
                ["page"] = page,
                ["ticket"] = ticket
            }.ToString(Formatting.None));

            Task<byte[]> call = Task.Factory.StartNew(() =>
            {
                try
                {
                    return _invoke(FetchExportName, input);
                }
                finally
                {
                    // Do not leave the application password in a managed buffer longer than needed.
                    Array.Clear(input, 0, input.Length);
                }
            }, CancellationToken.None, TaskCreationOptions.LongRunning, TaskScheduler.Default);

            try
            {
                using (cancel.Register(() => Cancel(ticket)))
                    call.Wait(cancel);
            }
            catch (OperationCanceledException)
            {
                // The DLL stops at its next check; its late result or error is discarded.
                call.ContinueWith(t => t.Exception, TaskContinuationOptions.OnlyOnFaulted);
                throw;
            }
            catch (AggregateException ex)
            {
                Exception inner = ex.InnerException;
                var native = inner as RustWordPressException;
                if (native != null)
                    throw ToBlogClientException(native.Code);
                ExceptionDispatchInfo.Capture(inner ?? ex).Throw();
                throw;
            }

            JObject result = ParseObject(call.Result, 66);
            if (!(result["items"] is JArray) || !(result["categories"] is JArray) || !(result["tags"] is JArray) ||
                result["editable"]?.Type != JTokenType.Boolean || (int?)result["page"] != page)
                throw new BlogClientInvalidServerResponseException("WordPress REST posts", "The Rust reader returned an unexpected page.", string.Empty);
            return result;
        }

        private void Cancel(long ticket)
        {
            try
            {
                _invoke(CancelExportName, Encoding.UTF8.GetBytes("{\"ticket\":" + ticket.ToString(System.Globalization.CultureInfo.InvariantCulture) + "}"));
            }
            catch (Exception ex) when (!(ex is OutOfMemoryException))
            {
                // Cancellation is best effort; the wait has already been abandoned.
            }
        }

        private static JObject ParseObject(byte[] bytes, int maxDepth)
        {
            try
            {
                using (var text = new StreamReader(new MemoryStream(bytes ?? new byte[0]), new UTF8Encoding(false, true)))
                using (var reader = new JsonTextReader(text) { DateParseHandling = DateParseHandling.None, MaxDepth = maxDepth })
                {
                    var value = JToken.ReadFrom(reader) as JObject;
                    if (value == null || reader.Read())
                        throw new JsonReaderException("Expected a single JSON object.");
                    return value;
                }
            }
            catch (Exception ex) when (ex is JsonException || ex is DecoderFallbackException)
            {
                throw new BlogClientException(ErrorTitle, "WordPress returned an invalid JSON response.");
            }
        }

        /// <summary>
        /// Maps an olw_wordpress status code to the exception the C# REST transport raises for the same failure.
        /// Messages never include addresses, headers or credentials.
        /// </summary>
        public static Exception ToBlogClientException(int code)
        {
            switch (code)
            {
                case 1:
                    return new BlogClientException(ErrorTitle, "Writer could not prepare the WordPress request.");
                case 2:
                    return new BlogClientException(ErrorTitle, "Enter a complete HTTPS WordPress address without credentials or a fragment.");
                case 3:
                    return new BlogClientException(ErrorTitle, "The WordPress connection failed before Writer received a complete response.");
                case 4:
                    return new BlogClientException(ErrorTitle, "Writer could not establish a trusted HTTPS connection to WordPress. Check the site certificate and TLS configuration.");
                case 5:
                    return new BlogClientException(ErrorTitle, "The WordPress request timed out.");
                case 6:
                    return new BlogClientAuthenticationException("401", "WordPress rejected the credentials. Check the username and application password.");
                case 7:
                    return new BlogClientAccessDeniedException("403", "This WordPress account does not have permission to perform the operation.");
                case 8:
                    return new BlogClientProviderException("404", "WordPress could not find the requested resource. Check the REST root and whether the resource still exists.");
                case 9:
                    return new BlogClientProviderException("redirect", "WordPress redirected the REST request. Use the final HTTPS REST root in the account settings.");
                case 10:
                    return new BlogClientProviderException("429", "WordPress is limiting requests. Wait before trying again.");
                case 11:
                    return new BlogClientProviderException("http", "WordPress rejected the request.");
                case 12:
                    return new BlogClientException(ErrorTitle, "WordPress returned an invalid JSON response.");
                case 13:
                    return new BlogClientException(ErrorTitle, "The WordPress response is too large.");
                case 14:
                    return new OperationCanceledException();
                default:
                    return new BlogClientException(ErrorTitle, "The Rust WordPress reader failed unexpectedly.");
            }
        }

        private sealed class NativeLibrary
        {
            private const uint LoadLibrarySearchDllLoadDir = 0x00000100;
            private const uint LoadLibrarySearchSystem32 = 0x00000800;

            private readonly InvokeFunction _abi;
            private readonly InvokeFunction _fetch;
            private readonly InvokeFunction _cancel;
            private readonly ReleaseFunction _release;

            private NativeLibrary(IntPtr module)
            {
                _abi = Export<InvokeFunction>(module, AbiExportName);
                _fetch = Export<InvokeFunction>(module, FetchExportName);
                _cancel = Export<InvokeFunction>(module, CancelExportName);
                _release = Export<ReleaseFunction>(module, ReleaseExport);
            }

            internal static NativeLibrary Load(string path)
            {
                IntPtr module = LoadLibraryExW(path, IntPtr.Zero, LoadLibrarySearchDllLoadDir | LoadLibrarySearchSystem32);
                if (module == IntPtr.Zero)
                    return null;
                try
                {
                    return new NativeLibrary(module);
                }
                catch (EntryPointNotFoundException)
                {
                    FreeLibrary(module);
                    return null;
                }
            }

            internal byte[] Invoke(string export, byte[] input)
            {
                InvokeFunction function = export == FetchExportName ? _fetch
                    : export == CancelExportName ? _cancel
                    : export == AbiExportName ? _abi
                    : null;
                if (function == null)
                    throw new ArgumentException("Unknown export.", nameof(export));
                input = input ?? new byte[0];
                NativeBuffer output;
                int status = function(input, (UIntPtr)(uint)input.Length, out output);
                try
                {
                    if (status != 0)
                        throw new RustWordPressException(status);
                    if (output.Data == IntPtr.Zero)
                        return new byte[0];
                    ulong length = output.Length.ToUInt64();
                    if (length > int.MaxValue)
                        throw new RustWordPressException(13);
                    var bytes = new byte[(int)length];
                    Marshal.Copy(output.Data, bytes, 0, bytes.Length);
                    return bytes;
                }
                finally
                {
                    _release(ref output);
                }
            }

            private static T Export<T>(IntPtr module, string name) where T : class
            {
                IntPtr address = GetProcAddress(module, name);
                if (address == IntPtr.Zero)
                    throw new EntryPointNotFoundException(name);
                return (T)(object)Marshal.GetDelegateForFunctionPointer(address, typeof(T));
            }

            [StructLayout(LayoutKind.Sequential)]
            private struct NativeBuffer
            {
                public IntPtr Data;
                public UIntPtr Length;
            }

            [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
            private delegate int InvokeFunction(byte[] input, UIntPtr length, out NativeBuffer output);

            [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
            private delegate void ReleaseFunction(ref NativeBuffer output);

            [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, ExactSpelling = true)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            private static extern IntPtr LoadLibraryExW(string fileName, IntPtr file, uint flags);

            [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true, ExactSpelling = true, BestFitMapping = false)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            private static extern IntPtr GetProcAddress(IntPtr module, string name);

            [DllImport("kernel32.dll", SetLastError = true)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            [return: MarshalAs(UnmanagedType.Bool)]
            private static extern bool FreeLibrary(IntPtr module);
        }
    }

    /// <summary>A nonzero status from olw_wordpress.dll. Positive values are domain errors.</summary>
    public sealed class RustWordPressException : Exception
    {
        public RustWordPressException(int code)
            : base("olw_wordpress status " + code.ToString(System.Globalization.CultureInfo.InvariantCulture))
        {
            Code = code;
        }

        public int Code { get; }
    }
}
