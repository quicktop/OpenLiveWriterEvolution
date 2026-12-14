// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace OpenLiveWriter.PostEditor
{
    /// <summary>
    /// Protects cached post text with Windows DPAPI in the current user's scope, so a copied
    /// cache file cannot be read by another Windows account or on another computer.
    /// </summary>
    internal static class OfflineLibraryProtector
    {
        private const int UiForbidden = 0x1;
        private const byte FormatVersion = 1;
        private static readonly byte[] Entropy = Encoding.UTF8.GetBytes("OpenLiveWriter.OfflineLibrary.v1");

        internal static string Protect(string value)
        {
            byte[] text = Encoding.UTF8.GetBytes(value ?? string.Empty);
            // A version prefix keeps the protected input non-empty and allows a future format change.
            var plain = new byte[text.Length + 1];
            plain[0] = FormatVersion;
            Buffer.BlockCopy(text, 0, plain, 1, text.Length);
            try
            {
                return Convert.ToBase64String(Transform(plain, true));
            }
            finally
            {
                Array.Clear(text, 0, text.Length);
                Array.Clear(plain, 0, plain.Length);
            }
        }

        internal static string Unprotect(string value)
        {
            byte[] protectedBytes;
            try
            {
                protectedBytes = Convert.FromBase64String(value ?? string.Empty);
            }
            catch (FormatException error)
            {
                throw new CryptographicException("The offline library value is not valid.", error);
            }
            if (protectedBytes.Length == 0)
                throw new CryptographicException("The offline library value is empty.");
            byte[] plain = Transform(protectedBytes, false);
            try
            {
                if (plain.Length == 0 || plain[0] != FormatVersion)
                    throw new CryptographicException("The offline library value has an unsupported format.");
                return Encoding.UTF8.GetString(plain, 1, plain.Length - 1);
            }
            finally
            {
                Array.Clear(plain, 0, plain.Length);
            }
        }

        internal static bool TryUnprotect(string value, out string result)
        {
            try
            {
                result = Unprotect(value);
                return true;
            }
            catch (CryptographicException)
            {
                result = null;
                return false;
            }
        }

        private static byte[] Transform(byte[] input, bool protect)
        {
            GCHandle inputHandle = GCHandle.Alloc(input, GCHandleType.Pinned);
            GCHandle entropyHandle = GCHandle.Alloc(Entropy, GCHandleType.Pinned);
            var output = new DataBlob();
            try
            {
                var inputBlob = new DataBlob { Size = input.Length, Data = inputHandle.AddrOfPinnedObject() };
                var entropyBlob = new DataBlob { Size = Entropy.Length, Data = entropyHandle.AddrOfPinnedObject() };
                bool succeeded = protect
                    ? Native.CryptProtectData(ref inputBlob, null, ref entropyBlob, IntPtr.Zero, IntPtr.Zero,
                        UiForbidden, out output)
                    : Native.CryptUnprotectData(ref inputBlob, IntPtr.Zero, ref entropyBlob, IntPtr.Zero, IntPtr.Zero,
                        UiForbidden, out output);
                if (!succeeded)
                    throw new CryptographicException(Marshal.GetLastWin32Error());
                var result = new byte[output.Size];
                Marshal.Copy(output.Data, result, 0, output.Size);
                return result;
            }
            finally
            {
                if (output.Data != IntPtr.Zero)
                {
                    if (!protect && output.Size > 0)
                        Marshal.Copy(new byte[output.Size], 0, output.Data, output.Size);
                    Native.LocalFree(output.Data);
                }
                entropyHandle.Free();
                inputHandle.Free();
            }
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct DataBlob
        {
            internal int Size;
            internal IntPtr Data;
        }

        private static class Native
        {
            [DllImport("crypt32.dll", SetLastError = true, CharSet = CharSet.Unicode)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern bool CryptProtectData(ref DataBlob dataIn, string description,
                ref DataBlob entropy, IntPtr reserved, IntPtr prompt, int flags, out DataBlob dataOut);

            [DllImport("crypt32.dll", SetLastError = true)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern bool CryptUnprotectData(ref DataBlob dataIn, IntPtr description,
                ref DataBlob entropy, IntPtr reserved, IntPtr prompt, int flags, out DataBlob dataOut);

            [DllImport("kernel32.dll")]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern IntPtr LocalFree(IntPtr memory);
        }
    }

    internal sealed class OfflineLibraryDatabase : IDisposable
    {
        private const int Ok = 0;
        private const int Row = 100;
        private const int Done = 101;
        private const int OpenReadWrite = 2;
        private const int OpenCreate = 4;
        private static readonly IntPtr Transient = new IntPtr(-1);
        private readonly DatabaseHandle _handle;

        public OfflineLibraryDatabase(string path)
        {
            int result = Native.sqlite3_open_v2(Utf8(path), out _handle, OpenReadWrite | OpenCreate, IntPtr.Zero);
            try
            {
                Check(result);
                Check(Native.sqlite3_busy_timeout(_handle, 5000));
            }
            catch
            {
                Dispose();
                throw;
            }
        }

        internal void Execute(string sql, params object[] values)
        {
            using (var statement = Prepare(sql, values))
                Check(Native.sqlite3_step(statement), Done);
        }

        internal List<T> Query<T>(string sql, Func<StatementHandle, T> readRow, params object[] values)
        {
            var results = new List<T>();
            using (var statement = Prepare(sql, values))
            {
                int result;
                while ((result = Native.sqlite3_step(statement)) == Row)
                    results.Add(readRow(statement));
                Check(result, Done);
            }
            return results;
        }

        internal void InTransaction(Action operation)
        {
            Execute("BEGIN IMMEDIATE");
            try
            {
                operation();
                Execute("COMMIT");
            }
            catch
            {
                // SQLite can already have rolled back the transaction after an I/O failure.
                try { Execute("ROLLBACK"); }
                catch (IOException) { }
                throw;
            }
        }

        private StatementHandle Prepare(string sql, object[] values)
        {
            StatementHandle statement;
            int result = Native.sqlite3_prepare_v2(_handle, Utf8(sql), -1, out statement, IntPtr.Zero);
            try
            {
                Check(result);
                for (int i = 0; i < values.Length; i++)
                {
                    var value = values[i] as string;
                    if (value != null)
                    {
                        byte[] bytes = Utf8(value);
                        Check(Native.sqlite3_bind_text(statement, i + 1, bytes, bytes.Length - 1, Transient));
                    }
                    else
                    {
                        Check(Native.sqlite3_bind_int64(statement, i + 1, Convert.ToInt64(values[i])));
                    }
                }
                return statement;
            }
            catch
            {
                if (statement != null)
                    statement.Dispose();
                throw;
            }
        }

        private void Check(int actual, int expected = Ok)
        {
            if (actual == expected)
                return;
            string message = _handle == null || _handle.IsInvalid
                ? "Could not open the SQLite database."
                : ReadUtf8(Native.sqlite3_errmsg(_handle));
            throw new IOException("SQLite (" + actual + "): " + message);
        }

        private static byte[] Utf8(string value)
        {
            return Encoding.UTF8.GetBytes(value + '\0');
        }

        private static string ReadUtf8(IntPtr pointer, int length = -1)
        {
            if (pointer == IntPtr.Zero)
                return string.Empty;
            if (length < 0)
            {
                length = 0;
                while (Marshal.ReadByte(pointer, length) != 0)
                    length++;
            }
            var bytes = new byte[length];
            Marshal.Copy(pointer, bytes, 0, length);
            return Encoding.UTF8.GetString(bytes);
        }

        public void Dispose()
        {
            if (_handle != null)
                _handle.Dispose();
        }

        private sealed class DatabaseHandle : SafeHandleZeroOrMinusOneIsInvalid
        {
            private DatabaseHandle() : base(true) { }

            protected override bool ReleaseHandle()
            {
                return Native.sqlite3_close_v2(handle) == Ok;
            }
        }

        internal sealed class StatementHandle : SafeHandleZeroOrMinusOneIsInvalid
        {
            private StatementHandle() : base(true) { }

            internal string Text(int column)
            {
                IntPtr value = Native.sqlite3_column_text(this, column);
                return ReadUtf8(value, Native.sqlite3_column_bytes(this, column));
            }

            internal long Integer(int column)
            {
                return Native.sqlite3_column_int64(this, column);
            }

            protected override bool ReleaseHandle()
            {
                // sqlite3_finalize releases the statement even when it reports a prior step error.
                Native.sqlite3_finalize(handle);
                return true;
            }
        }

        private static class Native
        {
            private const string Library = "winsqlite3.dll";
            // The Windows SDK declares these exports SQLITE_APICALL (__stdcall on x86).
            private const CallingConvention ApiCall = CallingConvention.StdCall;

            [DllImport(Library, ExactSpelling = true, CallingConvention = ApiCall)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern int sqlite3_open_v2(byte[] name, out DatabaseHandle db, int flags, IntPtr vfs);

            [DllImport(Library, ExactSpelling = true, CallingConvention = ApiCall)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern int sqlite3_close_v2(IntPtr db);

            [DllImport(Library, ExactSpelling = true, CallingConvention = ApiCall)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern int sqlite3_busy_timeout(DatabaseHandle db, int milliseconds);

            [DllImport(Library, ExactSpelling = true, CallingConvention = ApiCall)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern IntPtr sqlite3_errmsg(DatabaseHandle db);

            [DllImport(Library, ExactSpelling = true, CallingConvention = ApiCall)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern int sqlite3_prepare_v2(DatabaseHandle db, byte[] sql, int length,
                out StatementHandle statement, IntPtr tail);

            [DllImport(Library, ExactSpelling = true, CallingConvention = ApiCall)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern int sqlite3_bind_text(StatementHandle statement, int index, byte[] text,
                int length, IntPtr destructor);

            [DllImport(Library, ExactSpelling = true, CallingConvention = ApiCall)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern int sqlite3_bind_int64(StatementHandle statement, int index, long value);

            [DllImport(Library, ExactSpelling = true, CallingConvention = ApiCall)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern int sqlite3_step(StatementHandle statement);

            [DllImport(Library, ExactSpelling = true, CallingConvention = ApiCall)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern int sqlite3_finalize(IntPtr statement);

            [DllImport(Library, ExactSpelling = true, CallingConvention = ApiCall)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern IntPtr sqlite3_column_text(StatementHandle statement, int column);

            [DllImport(Library, ExactSpelling = true, CallingConvention = ApiCall)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern int sqlite3_column_bytes(StatementHandle statement, int column);

            [DllImport(Library, ExactSpelling = true, CallingConvention = ApiCall)]
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            internal static extern long sqlite3_column_int64(StatementHandle statement, int column);
        }
    }
}
