// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

namespace OpenLiveWriter.PostEditor
{
    internal enum RustImageFormat : byte
    {
        RawBgra = 0,
        Png = 1,
        Jpeg = 2,
        Webp = 3
    }

    /// <summary>An 8-bit coverage mask painted with one colour (for example a text watermark).</summary>
    internal sealed class RustImageLayer
    {
        internal RustImageLayer(Rectangle bounds, byte[] coverage, Color color, int opacity)
        {
            if (coverage == null || (long)bounds.Width * bounds.Height != coverage.Length || bounds.Width < 0 || bounds.Height < 0)
                throw new ArgumentException("Coverage does not match the layer bounds.", nameof(coverage));
            if (opacity < 0 || opacity > 255)
                throw new ArgumentOutOfRangeException(nameof(opacity));
            Bounds = bounds;
            Coverage = coverage;
            Color = color;
            Opacity = opacity;
        }

        internal Rectangle Bounds { get; }
        internal byte[] Coverage { get; }
        internal Color Color { get; }
        internal int Opacity { get; }
    }

    /// <summary>The native call could not be completed; callers fall back to GDI+.</summary>
    internal sealed class RustImageException : Exception
    {
        internal RustImageException(string message, int status = 0, Exception innerException = null)
            : base(message, innerException)
        {
            Status = status;
        }

        internal int Status { get; }
    }

    /// <summary>
    /// A request for olw_image.dll held in unmanaged memory, so the decoded source picture can be
    /// released before the native call runs. Layout: see src/rust/image/src/wire.rs.
    /// </summary>
    internal sealed class RustImageRequest : IDisposable
    {
        private const int HeaderLength = 36;
        private const int LayerHeaderLength = 24;
        internal const int MaximumLayers = 8;

        private IntPtr _memory;

        private RustImageRequest(IntPtr memory, long length)
        {
            _memory = memory;
            Length = length;
        }

        internal long Length { get; }

        internal IntPtr Pointer
        {
            get
            {
                if (_memory == IntPtr.Zero)
                    throw new ObjectDisposedException(nameof(RustImageRequest));
                return _memory;
            }
        }

        internal static unsafe RustImageRequest Create(Bitmap source, Size output, RustImageFormat format, int quality,
            Color background, IList<RustImageLayer> layers)
        {
            if (source == null)
                throw new ArgumentNullException(nameof(source));
            if (quality < 0 || quality > 100)
                throw new ArgumentOutOfRangeException(nameof(quality));
            layers = layers ?? new RustImageLayer[0];
            if (layers.Count > MaximumLayers)
                throw new ArgumentException("Too many layers.", nameof(layers));

            int width = source.Width;
            int height = source.Height;
            long rowLength = width * 4L;
            long length = HeaderLength + rowLength * height;
            foreach (var layer in layers)
                length += LayerHeaderLength + layer.Coverage.LongLength;
            if (length > Int32.MaxValue)
                throw new RustImageException("The picture is too large for the native pipeline.");

            IntPtr memory;
            try
            {
                memory = Marshal.AllocHGlobal(new IntPtr(length));
            }
            catch (OutOfMemoryException error)
            {
                throw new RustImageException("Not enough memory for the native pipeline.", 0, error);
            }

            var request = new RustImageRequest(memory, length);
            try
            {
                byte* cursor = (byte*)memory;
                cursor[0] = (byte)'O';
                cursor[1] = (byte)'L';
                cursor[2] = (byte)'W';
                cursor[3] = (byte)'I';
                WriteUInt16(cursor + 4, (ushort)RustImageLibrary.AbiVersion);
                cursor[6] = (byte)format;
                cursor[7] = (byte)quality;
                WriteInt32(cursor + 8, width);
                WriteInt32(cursor + 12, height);
                WriteInt32(cursor + 16, (int)rowLength);
                WriteInt32(cursor + 20, output.Width);
                WriteInt32(cursor + 24, output.Height);
                WriteColor(cursor + 28, background);
                WriteInt32(cursor + 32, layers.Count);
                cursor += HeaderLength;

                foreach (var layer in layers)
                {
                    WriteInt32(cursor, layer.Bounds.X);
                    WriteInt32(cursor + 4, layer.Bounds.Y);
                    WriteInt32(cursor + 8, layer.Bounds.Width);
                    WriteInt32(cursor + 12, layer.Bounds.Height);
                    WriteColor(cursor + 16, layer.Color);
                    cursor[20] = (byte)layer.Opacity;
                    cursor[21] = cursor[22] = cursor[23] = 0;
                    cursor += LayerHeaderLength;
                    if (layer.Coverage.Length > 0)
                        Marshal.Copy(layer.Coverage, 0, new IntPtr(cursor), layer.Coverage.Length);
                    cursor += layer.Coverage.Length;
                }

                BitmapData pixels = source.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.ReadOnly,
                    PixelFormat.Format32bppArgb);
                try
                {
                    for (int y = 0; y < height; y++)
                    {
                        byte* row = (byte*)pixels.Scan0 + (long)y * pixels.Stride;
                        Buffer.MemoryCopy(row, cursor + y * rowLength, rowLength, rowLength);
                    }
                }
                finally
                {
                    source.UnlockBits(pixels);
                }
                return request;
            }
            catch
            {
                request.Dispose();
                throw;
            }
        }

        private static unsafe void WriteUInt16(byte* target, ushort value)
        {
            target[0] = (byte)value;
            target[1] = (byte)(value >> 8);
        }

        private static unsafe void WriteInt32(byte* target, int value)
        {
            target[0] = (byte)value;
            target[1] = (byte)(value >> 8);
            target[2] = (byte)(value >> 16);
            target[3] = (byte)(value >> 24);
        }

        private static unsafe void WriteColor(byte* target, Color color)
        {
            target[0] = color.B;
            target[1] = color.G;
            target[2] = color.R;
            target[3] = color.A;
        }

        public void Dispose()
        {
            IntPtr memory = _memory;
            _memory = IntPtr.Zero;
            if (memory != IntPtr.Zero)
                Marshal.FreeHGlobal(memory);
        }
    }

    /// <summary>
    /// olw_image.dll (src/rust/image), loaded only by full path from the local application directory
    /// with a restricted dependency search. Any load failure leaves the GDI+ pipeline in charge.
    /// </summary>
    internal sealed class RustImageLibrary
    {
        internal const string FileName = "olw_image.dll";
        internal const uint AbiVersion = 1;

        private const uint LoadLibrarySearchDllLoadDir = 0x00000100;
        private const uint LoadLibrarySearchSystem32 = 0x00000800;

        private static readonly Lazy<RustImageLibrary> DefaultLibrary = new Lazy<RustImageLibrary>(LoadDefault);

        private readonly ProcessFunction _process;
        private readonly ReleaseFunction _release;
        private volatile bool _faulted;

        private RustImageLibrary(string path, ProcessFunction process, ReleaseFunction release)
        {
            LibraryPath = path;
            _process = process;
            _release = release;
        }

        /// <summary>The library beside this assembly, or null when it is missing or unusable.</summary>
        internal static RustImageLibrary Default => DefaultLibrary.Value;

        internal string LibraryPath { get; }

        /// <summary>False after the library reported an internal failure; it is not used again.</summary>
        internal bool IsUsable => !_faulted;

        [StructLayout(LayoutKind.Sequential)]
        private struct NativeBuffer
        {
            public IntPtr Data;
            public UIntPtr Length;
        }

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate uint VersionFunction();

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate int ProcessFunction(IntPtr input, UIntPtr length, out NativeBuffer output);

        [UnmanagedFunctionPointer(CallingConvention.Cdecl)]
        private delegate void ReleaseFunction(ref NativeBuffer output);

        private static RustImageLibrary LoadDefault()
        {
            string assembly = typeof(RustImageLibrary).Assembly.Location;
            if (String.IsNullOrEmpty(assembly))
                return null;
            return TryLoad(Path.Combine(Path.GetDirectoryName(assembly), FileName));
        }

        /// <summary>
        /// Loads the library from an absolute path on a local drive. Dependencies resolve only from the
        /// library's own folder and System32, never from the current directory or PATH.
        /// </summary>
        internal static RustImageLibrary TryLoad(string path)
        {
            try
            {
                if (!IsLocalFile(path))
                    return null;
                path = Path.GetFullPath(path);

                IntPtr module = NativeMethods.LoadLibraryExW(path, IntPtr.Zero,
                    LoadLibrarySearchDllLoadDir | LoadLibrarySearchSystem32);
                if (module == IntPtr.Zero)
                {
                    Trace.WriteLine("Picture Studio: " + FileName + " was not loaded: " +
                        new Win32Exception(Marshal.GetLastWin32Error()).Message);
                    return null;
                }

                var version = Export<VersionFunction>(module, "olw_image_abi_version");
                var process = Export<ProcessFunction>(module, "olw_image_process");
                var release = Export<ReleaseFunction>(module, "olw_image_release");
                if (version == null || process == null || release == null || version() != AbiVersion)
                {
                    Trace.WriteLine("Picture Studio: " + FileName + " has an incompatible interface.");
                    NativeMethods.FreeLibrary(module);
                    return null;
                }

                // The module stays loaded for the life of the process; the delegates point into it.
                return new RustImageLibrary(path, process, release);
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException ||
                error is ArgumentException || error is NotSupportedException || error is SEHException ||
                error is System.Security.SecurityException)
            {
                Trace.WriteLine(error);
                return null;
            }
        }

        private static bool IsLocalFile(string path)
        {
            if (String.IsNullOrEmpty(path) || !Path.IsPathRooted(path) ||
                path.StartsWith(@"\\", StringComparison.Ordinal) || path.StartsWith("//", StringComparison.Ordinal))
                return false;

            string full = Path.GetFullPath(path);
            string root = Path.GetPathRoot(full);
            if (String.IsNullOrEmpty(root) || root.StartsWith(@"\\", StringComparison.Ordinal))
                return false;
            DriveType drive = new DriveInfo(root).DriveType;
            if (drive != DriveType.Fixed && drive != DriveType.Removable)
                return false;

            var file = new FileInfo(full);
            return file.Exists && (file.Attributes & (FileAttributes.ReparsePoint | FileAttributes.Directory)) == 0;
        }

        private static T Export<T>(IntPtr module, string name) where T : class
        {
            IntPtr address = NativeMethods.GetProcAddress(module, name);
            return address == IntPtr.Zero ? null : Marshal.GetDelegateForFunctionPointer<T>(address);
        }

        /// <summary>
        /// Runs a request. <paramref name="read"/> sees the native result, which is released afterwards.
        /// Throws <see cref="RustImageException"/> when the library refuses or fails the request.
        /// </summary>
        internal T Run<T>(RustImageRequest request, Func<IntPtr, long, T> read)
        {
            if (request == null)
                throw new ArgumentNullException(nameof(request));
            if (_faulted)
                throw new RustImageException("The native image library is disabled after an earlier failure.");

            var output = new NativeBuffer();
            try
            {
                int status = _process(request.Pointer, new UIntPtr((ulong)request.Length), out output);
                if (status < 0)
                {
                    // Invalid arguments or a caught panic: stop using the library for this session.
                    _faulted = true;
                    throw new RustImageException("The native image library failed.", status);
                }
                if (status > 0)
                    throw new RustImageException("The native image library rejected the request.", status);
                if (output.Data == IntPtr.Zero || output.Length.ToUInt64() == 0 || output.Length.ToUInt64() > Int32.MaxValue)
                    throw new RustImageException("The native image library returned no data.");
                return read(output.Data, (long)output.Length.ToUInt64());
            }
            finally
            {
                _release(ref output);
            }
        }

        /// <summary>Returns an encoded file (PNG, JPEG or WebP).</summary>
        internal byte[] Encode(RustImageRequest request)
        {
            return Run(request, (data, length) =>
            {
                var bytes = new byte[length];
                Marshal.Copy(data, bytes, 0, bytes.Length);
                return bytes;
            });
        }

        /// <summary>Returns a raw BGRA result as a new 32bpp ARGB bitmap.</summary>
        internal Bitmap Decode(RustImageRequest request)
        {
            return Run(request, ReadBitmap);
        }

        private static unsafe Bitmap ReadBitmap(IntPtr data, long length)
        {
            if (length < 8)
                throw new RustImageException("The native image library returned a truncated picture.");
            byte* bytes = (byte*)data;
            int width = bytes[0] | bytes[1] << 8 | bytes[2] << 16 | bytes[3] << 24;
            int height = bytes[4] | bytes[5] << 8 | bytes[6] << 16 | bytes[7] << 24;
            long rowLength = width * 4L;
            if (width <= 0 || height <= 0 || width > PictureStudioImageSource.MaximumSide ||
                height > PictureStudioImageSource.MaximumSide || 8 + rowLength * height != length)
                throw new RustImageException("The native image library returned an invalid picture.");

            var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb);
            try
            {
                BitmapData pixels = bitmap.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.WriteOnly,
                    PixelFormat.Format32bppArgb);
                try
                {
                    for (int y = 0; y < height; y++)
                    {
                        byte* row = (byte*)pixels.Scan0 + (long)y * pixels.Stride;
                        Buffer.MemoryCopy(bytes + 8 + y * rowLength, row, rowLength, rowLength);
                    }
                }
                finally
                {
                    bitmap.UnlockBits(pixels);
                }
                return bitmap;
            }
            catch
            {
                bitmap.Dispose();
                throw;
            }
        }

        private static class NativeMethods
        {
            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            [DllImport("kernel32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
            internal static extern IntPtr LoadLibraryExW(string fileName, IntPtr file, uint flags);

            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            [DllImport("kernel32.dll", CharSet = CharSet.Ansi, ExactSpelling = true, SetLastError = true, BestFitMapping = false)]
            internal static extern IntPtr GetProcAddress(IntPtr module, string name);

            [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
            [DllImport("kernel32.dll", ExactSpelling = true, SetLastError = true)]
            [return: MarshalAs(UnmanagedType.Bool)]
            internal static extern bool FreeLibrary(IntPtr module);
        }
    }
}
