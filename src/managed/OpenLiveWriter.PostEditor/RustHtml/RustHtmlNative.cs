// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace OpenLiveWriter.PostEditor.RustHtml
{
    /// <summary>Runs one request envelope and returns the response envelope.</summary>
    internal interface IRustHtmlEngine
    {
        /// <summary>Returns the response, or null when the engine failed; never throws for engine errors.</summary>
        string Run(string request);
    }

    /// <summary>
    /// olw_html.dll loaded by full path from the application directory only. The DLL is optional:
    /// when it is missing, the wrong architecture or an unknown ABI version, TryLoad returns null
    /// and the editor keeps working without the tool. The module stays loaded for the process.
    /// </summary>
    internal sealed class RustHtmlNative : IRustHtmlEngine
    {
        internal const string DllName = "olw_html.dll";
        internal const uint SupportedAbi = 1;

        private const uint LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR = 0x00000100;
        private const uint LOAD_LIBRARY_SEARCH_SYSTEM32 = 0x00000800;

        [StructLayout(LayoutKind.Sequential)]
        private struct NativeBuffer
        {
            public IntPtr Data;
            public UIntPtr Length;
        }

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate uint AbiFunction();

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int RunFunction(byte[] input, UIntPtr length, out NativeBuffer output);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate void ReleaseFunction(ref NativeBuffer output);

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr LoadLibraryExW(string fileName, IntPtr reserved, uint flags);

        [DllImport("kernel32.dll", CharSet = CharSet.Ansi, BestFitMapping = false, SetLastError = true)]
        private static extern IntPtr GetProcAddress(IntPtr module, string procName);

        [DllImport("kernel32.dll", SetLastError = true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool FreeLibrary(IntPtr module);

        // Strict: invalid input or output must fail instead of being silently replaced.
        private static readonly Encoding Utf8 = new UTF8Encoding(false, true);

        private readonly AbiFunction _abi;
        private readonly RunFunction _run;
        private readonly ReleaseFunction _release;

        private RustHtmlNative(AbiFunction abi, RunFunction run, ReleaseFunction release)
        {
            _abi = abi;
            _run = run;
            _release = release;
        }

        internal uint AbiVersion
        {
            get { return _abi(); }
        }

        /// <summary>Path the tool looks for, beside the executable.</summary>
        internal static string DefaultPath
        {
            get { return Path.Combine(AppDomain.CurrentDomain.BaseDirectory, DllName); }
        }

        /// <summary>Loads olw_html.dll from exactly this directory, or returns null.</summary>
        internal static RustHtmlNative TryLoad(string directory)
        {
            if (String.IsNullOrEmpty(directory))
                return null;
            IntPtr module = IntPtr.Zero;
            try
            {
                string path = Path.GetFullPath(Path.Combine(directory, DllName));
                if (!File.Exists(path))
                    return null;

                // Dependencies resolve from the DLL's own folder and System32 only, never the current directory.
                module = LoadLibraryExW(path, IntPtr.Zero, LOAD_LIBRARY_SEARCH_DLL_LOAD_DIR | LOAD_LIBRARY_SEARCH_SYSTEM32);
                if (module == IntPtr.Zero)
                {
                    Trace.WriteLine("olw_html.dll could not be loaded: Win32 error " + Marshal.GetLastWin32Error());
                    return null;
                }

                var abi = Bind<AbiFunction>(module, "olw_html_abi");
                var run = Bind<RunFunction>(module, "olw_html_run");
                var release = Bind<ReleaseFunction>(module, "olw_html_release");
                if (abi == null || run == null || release == null || abi() != SupportedAbi)
                {
                    Trace.WriteLine("olw_html.dll has unexpected exports or ABI version.");
                    FreeLibrary(module);
                    return null;
                }
                module = IntPtr.Zero; // Kept loaded for the lifetime of the process.
                return new RustHtmlNative(abi, run, release);
            }
            catch (Exception ex)
            {
                Trace.WriteLine("olw_html.dll could not be loaded: " + ex);
                if (module != IntPtr.Zero)
                    FreeLibrary(module);
                return null;
            }
        }

        private static T Bind<T>(IntPtr module, string name) where T : class
        {
            IntPtr address = GetProcAddress(module, name);
            return address == IntPtr.Zero ? null : (T)(object)Marshal.GetDelegateForFunctionPointer(address, typeof(T));
        }

        public string Run(string request)
        {
            byte[] input;
            try
            {
                input = Utf8.GetBytes(request ?? String.Empty);
            }
            catch (EncoderFallbackException)
            {
                return null; // Lone surrogates: never let an encoder alter the post.
            }

            NativeBuffer output;
            int status = _run(input, (UIntPtr)input.Length, out output);
            try
            {
                if (status != 0)
                {
                    Trace.WriteLine("olw_html_run failed with status " + status);
                    return null;
                }
                ulong length = output.Length.ToUInt64();
                if (length == 0 || output.Data == IntPtr.Zero || length > Int32.MaxValue)
                    return null;
                var bytes = new byte[(int)length];
                Marshal.Copy(output.Data, bytes, 0, bytes.Length);
                return Utf8.GetString(bytes);
            }
            catch (DecoderFallbackException)
            {
                return null;
            }
            finally
            {
                _release(ref output);
            }
        }
    }

    /// <summary>Process-wide access to the optional engine, loaded on first use.</summary>
    internal static class RustHtmlService
    {
        private static readonly object Gate = new object();
        private static bool _attempted;
        private static IRustHtmlEngine _engine;

        /// <summary>Cheap check for menus: the DLL file is present beside the executable.</summary>
        internal static bool IsInstalled
        {
            get
            {
                try { return File.Exists(RustHtmlNative.DefaultPath); }
                catch (Exception) { return false; }
            }
        }

        /// <summary>The loaded engine, or null when it is missing or unusable.</summary>
        internal static IRustHtmlEngine Engine
        {
            get
            {
                lock (Gate)
                {
                    if (!_attempted)
                    {
                        _attempted = true;
                        _engine = RustHtmlNative.TryLoad(AppDomain.CurrentDomain.BaseDirectory);
                    }
                    return _engine;
                }
            }
        }
    }
}
