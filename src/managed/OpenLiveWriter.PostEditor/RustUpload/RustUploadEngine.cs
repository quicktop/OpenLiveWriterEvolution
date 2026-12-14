// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Globalization;
using System.Runtime.InteropServices;
using System.Text;
using Newtonsoft.Json.Linq;

namespace OpenLiveWriter.PostEditor.RustUpload
{
    /// <summary>Raw engine call: UTF-8 JSON request in, UTF-8 JSON response out.</summary>
    internal interface IRustUploadEngine
    {
        /// <summary>
        /// Returns the response JSON, or throws <see cref="RustUploadEngineException"/> when the
        /// engine cannot run. The caller clears <paramref name="request"/> afterwards.
        /// </summary>
        string Invoke(byte[] request);
    }

    internal class RustUploadEngineException : Exception
    {
        public RustUploadEngineException(string code) : base(code)
        {
            Code = code;
        }

        public readonly string Code;
    }

    internal enum RustUploadOp { Probe, Put }

    /// <summary>One engine request. The password is written only into the request byte array.</summary>
    internal sealed class RustUploadRequest
    {
        public RustUploadOp Op;
        public RustUploadProtocol Protocol;
        public string Host;
        public int Port;
        public string User;
        public string Password;
        public string Root;
        public string Path;
        public string File;
        public long? ReplaceSize;
        public string HostKey;
        public int TimeoutSeconds = 60;

        internal byte[] ToUtf8Json()
        {
            using (JsonBytes json = new JsonBytes())
            {
                json.Raw("{\"op\":");
                json.String(Op == RustUploadOp.Put ? "put" : "probe");
                json.Raw(",\"protocol\":");
                json.String(RustUploadSettings.ProtocolName(Protocol));
                json.Raw(",\"host\":");
                json.String(Host);
                json.Raw(",\"port\":" + Port.ToString(CultureInfo.InvariantCulture));
                json.Raw(",\"user\":");
                json.String(User);
                json.Raw(",\"password\":");
                json.String(Password);
                json.Raw(",\"root\":");
                json.String(Root);
                if (Op == RustUploadOp.Put)
                {
                    json.Raw(",\"path\":");
                    json.String(Path);
                    json.Raw(",\"file\":");
                    json.String(File);
                    if (ReplaceSize.HasValue)
                        json.Raw(",\"replace_size\":" + ReplaceSize.Value.ToString(CultureInfo.InvariantCulture));
                }
                if (Protocol == RustUploadProtocol.Sftp)
                {
                    json.Raw(",\"host_key\":");
                    json.String(HostKey);
                }
                json.Raw(",\"timeout_secs\":" + TimeoutSeconds.ToString(CultureInfo.InvariantCulture) + "}");
                return json.ToArray();
            }
        }
    }

    internal sealed class RustUploadResult
    {
        public bool Ok;
        /// <summary>Engine failure code (see olw-upload's Failure), or "engine" / "response".</summary>
        public string Error = String.Empty;
        public string Path = String.Empty;
        public long Bytes;
        public bool Replaced;
        public bool Written;
        public bool Cleaned;
        public string HostKey = String.Empty;
        public bool Encrypted;

        internal static RustUploadResult Failed(string error)
        {
            return new RustUploadResult { Ok = false, Error = error };
        }

        internal static RustUploadResult Parse(string json)
        {
            try
            {
                JObject o = JObject.Parse(json);
                RustUploadResult r = new RustUploadResult
                {
                    Ok = o.Value<bool?>("ok") ?? false,
                    Error = o.Value<string>("error") ?? String.Empty,
                    Path = o.Value<string>("path") ?? String.Empty,
                    Bytes = o.Value<long?>("bytes") ?? 0,
                    Replaced = o.Value<bool?>("replaced") ?? false,
                    Written = o.Value<bool?>("written") ?? false,
                    Cleaned = o.Value<bool?>("cleaned") ?? false,
                    HostKey = o.Value<string>("host_key") ?? String.Empty,
                    Encrypted = o.Value<bool?>("encrypted") ?? false
                };
                if (!r.Ok && r.Error.Length == 0)
                    r.Error = "response";
                return r;
            }
            catch (Exception)
            {
                return Failed("response");
            }
        }
    }

    /// <summary>Runs requests and wipes the request bytes (which hold the password) afterwards.</summary>
    internal static class RustUploadClient
    {
        internal static RustUploadResult Run(IRustUploadEngine engine, RustUploadRequest request)
        {
            byte[] bytes = request.ToUtf8Json();
            try
            {
                return RustUploadResult.Parse(engine.Invoke(bytes));
            }
            catch (RustUploadEngineException ex)
            {
                return RustUploadResult.Failed(ex.Code);
            }
            finally
            {
                Array.Clear(bytes, 0, bytes.Length);
            }
        }
    }

    /// <summary>
    /// olw_upload.dll from Writer's own folder, loaded by full path with
    /// LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32: neither the current
    /// directory nor PATH is searched, for the DLL or for anything it imports.
    /// </summary>
    internal sealed class NativeRustUploadEngine : IRustUploadEngine
    {
        internal const string DllName = "olw_upload.dll";

        [StructLayout(LayoutKind.Sequential)]
        private struct NativeBuffer
        {
            public IntPtr Data;
            public UIntPtr Length;
        }

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int InvokeFn(byte[] input, UIntPtr length, out NativeBuffer output);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate void ReleaseFn(ref NativeBuffer output);

        private const uint LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR = 0x00000100;
        private const uint LOAD_LIBRARY_SEARCH_SYSTEM32 = 0x00000800;

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadLibraryExW(string fileName, IntPtr reserved, uint flags);

        [DllImport("kernel32.dll", CharSet = CharSet.Ansi, SetLastError = true, BestFitMapping = false)]
        private static extern IntPtr GetProcAddress(IntPtr module, string name);

        private static readonly object _lock = new object();
        private static NativeRustUploadEngine _default;
        private static string _defaultError;

        private readonly InvokeFn _invoke;
        private readonly ReleaseFn _release;

        private NativeRustUploadEngine(InvokeFn invoke, ReleaseFn release)
        {
            _invoke = invoke;
            _release = release;
        }

        internal static string DefaultPath
        {
            get
            {
                string folder = System.IO.Path.GetDirectoryName(typeof(NativeRustUploadEngine).Assembly.Location);
                return System.IO.Path.Combine(folder ?? String.Empty, DllName);
            }
        }

        /// <summary>The engine next to Writer's assemblies, loaded once per process.</summary>
        internal static IRustUploadEngine Default
        {
            get
            {
                lock (_lock)
                {
                    if (_default == null && _defaultError == null)
                    {
                        string error;
                        _default = TryLoad(DefaultPath, out error);
                        _defaultError = error;
                    }
                    if (_default != null)
                        return _default;
                    return new UnavailableEngine(_defaultError ?? "missing");
                }
            }
        }

        /// <summary>
        /// Loads the engine from an absolute path. Returns null with "missing" or "load" in
        /// <paramref name="error"/>; the module stays loaded for the life of the process.
        /// </summary>
        internal static NativeRustUploadEngine TryLoad(string fullPath, out string error)
        {
            error = null;
            // A fully qualified local path ("C:\\..."): no bare names (search order), no
            // drive-relative or rooted-without-drive forms, no network shares.
            if (!IsLocalAbsolute(fullPath)
                || !String.Equals(System.IO.Path.GetFileName(fullPath), DllName, StringComparison.OrdinalIgnoreCase))
            {
                error = "load";
                return null;
            }
            if (!System.IO.File.Exists(fullPath))
            {
                error = "missing";
                return null;
            }
            IntPtr module = LoadLibraryExW(fullPath, IntPtr.Zero,
                LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
            if (module == IntPtr.Zero)
            {
                error = "load";
                return null;
            }
            IntPtr invoke = GetProcAddress(module, "olw_upload_invoke");
            IntPtr release = GetProcAddress(module, "olw_upload_release");
            if (invoke == IntPtr.Zero || release == IntPtr.Zero)
            {
                error = "load";
                return null;
            }
            return new NativeRustUploadEngine(
                (InvokeFn)Marshal.GetDelegateForFunctionPointer(invoke, typeof(InvokeFn)),
                (ReleaseFn)Marshal.GetDelegateForFunctionPointer(release, typeof(ReleaseFn)));
        }

        internal static bool IsLocalAbsolute(string path)
        {
            if (String.IsNullOrEmpty(path) || path.Length < 4 || !Char.IsLetter(path[0]) || path[1] != ':' || path[2] != '\\')
                return false;
            try
            {
                return String.Equals(System.IO.Path.GetFullPath(path), path, StringComparison.OrdinalIgnoreCase);
            }
            catch (Exception)
            {
                return false;
            }
        }

        public string Invoke(byte[] request)
        {
            NativeBuffer output;
            int status = _invoke(request, (UIntPtr)request.Length, out output);
            try
            {
                if (status == 1)
                    throw new RustUploadEngineException("invalid");
                if (status != 0)
                    throw new RustUploadEngineException("engine");
                ulong length = output.Length.ToUInt64();
                if (output.Data == IntPtr.Zero || length == 0 || length > 1024 * 1024)
                    throw new RustUploadEngineException("response");
                byte[] bytes = new byte[(int)length];
                Marshal.Copy(output.Data, bytes, 0, bytes.Length);
                return Encoding.UTF8.GetString(bytes);
            }
            finally
            {
                _release(ref output);
            }
        }

        private sealed class UnavailableEngine : IRustUploadEngine
        {
            private readonly string _code;

            public UnavailableEngine(string code)
            {
                _code = code;
            }

            public string Invoke(byte[] request)
            {
                throw new RustUploadEngineException(_code);
            }
        }
    }

    /// <summary>
    /// Minimal JSON writer straight into a byte buffer, so the password is never part of a
    /// larger managed string; every scratch buffer is cleared.
    /// </summary>
    internal sealed class JsonBytes : IDisposable
    {
        private byte[] _buffer = new byte[512];
        private int _length;

        public void Raw(string ascii)
        {
            foreach (char c in ascii)
                Append((byte)c);
        }

        public void String(string value)
        {
            Append((byte)'"');
            value = value ?? System.String.Empty;
            char[] one = new char[2];
            byte[] encoded = new byte[8];
            try
            {
                for (int i = 0; i < value.Length; i++)
                {
                    char c = value[i];
                    if (c == '"' || c == '\\')
                    {
                        Append((byte)'\\');
                        Append((byte)c);
                    }
                    else if (c < 0x20)
                    {
                        Raw("\\u" + ((int)c).ToString("x4", CultureInfo.InvariantCulture));
                    }
                    else if (c < 0x80)
                    {
                        Append((byte)c);
                    }
                    else
                    {
                        int count = 1;
                        one[0] = c;
                        if (Char.IsHighSurrogate(c) && i + 1 < value.Length && Char.IsLowSurrogate(value[i + 1]))
                        {
                            one[1] = value[++i];
                            count = 2;
                        }
                        int n = Encoding.UTF8.GetBytes(one, 0, count, encoded, 0);
                        for (int k = 0; k < n; k++)
                            Append(encoded[k]);
                    }
                }
            }
            finally
            {
                Array.Clear(one, 0, one.Length);
                Array.Clear(encoded, 0, encoded.Length);
            }
            Append((byte)'"');
        }

        private void Append(byte b)
        {
            if (_length == _buffer.Length)
            {
                byte[] bigger = new byte[_buffer.Length * 2];
                Buffer.BlockCopy(_buffer, 0, bigger, 0, _length);
                Array.Clear(_buffer, 0, _buffer.Length);
                _buffer = bigger;
            }
            _buffer[_length++] = b;
        }

        public byte[] ToArray()
        {
            byte[] result = new byte[_length];
            Buffer.BlockCopy(_buffer, 0, result, 0, _length);
            return result;
        }

        public void Dispose()
        {
            Array.Clear(_buffer, 0, _buffer.Length);
            _length = 0;
        }
    }
}
