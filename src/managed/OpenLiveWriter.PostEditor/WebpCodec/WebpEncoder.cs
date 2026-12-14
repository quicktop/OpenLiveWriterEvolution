// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;

namespace OpenLiveWriter.PostEditor
{
    internal static class WebpEncoder
    {
        private const int LibWebpVersion = 0x010600;
        private const int MaxEncodeDimension = 16383;
        private const int MaxDecodeDimension = 16384;
        private static readonly Lazy<bool> Available = new Lazy<bool>(Probe);

        public static bool IsAvailable => Available.Value;

        public static void Save(Bitmap bitmap, string path, int quality)
        {
            if (bitmap == null)
                throw new ArgumentNullException(nameof(bitmap));
            if (quality < 0 || quality > 100)
                throw new ArgumentOutOfRangeException(nameof(quality), quality, "WebP quality must be between 0 and 100.");
            if (bitmap.Width > MaxEncodeDimension || bitmap.Height > MaxEncodeDimension)
                throw new ArgumentException("WebP images are limited to 16383 pixels per side.", nameof(bitmap));

            string destination = Path.GetFullPath(path);
            RequireCodec();

            byte[] encoded;
            var area = new Rectangle(0, 0, bitmap.Width, bitmap.Height);
            BitmapData pixels = bitmap.LockBits(area, ImageLockMode.ReadOnly, PixelFormat.Format32bppArgb);
            IntPtr output = IntPtr.Zero;
            try
            {
                ulong length = Native.WebPEncodeBGRA(pixels.Scan0, area.Width, area.Height, pixels.Stride, quality, out output).ToUInt64();
                if (length == 0 || output == IntPtr.Zero)
                    throw new IOException("The WebP encoder could not encode the bitmap.");

                encoded = new byte[checked((int)length)];
                Marshal.Copy(output, encoded, 0, encoded.Length);
            }
            finally
            {
                if (output != IntPtr.Zero)
                    Native.WebPFree(output);
                bitmap.UnlockBits(pixels);
            }

            string temporaryPath = Path.Combine(Path.GetDirectoryName(destination), Guid.NewGuid().ToString("N") + ".tmp");
            var stream = new FileStream(temporaryPath, FileMode.CreateNew, FileAccess.Write, FileShare.None);
            try
            {
                using (stream)
                    stream.Write(encoded, 0, encoded.Length);

                if (File.Exists(destination))
                    File.Replace(temporaryPath, destination, null);
                else
                    File.Move(temporaryPath, destination);
            }
            finally
            {
                File.Delete(temporaryPath);
            }
        }

        public static Bitmap Load(string path)
        {
            RequireCodec();

            byte[] encoded = File.ReadAllBytes(path);
            var length = new UIntPtr((uint)encoded.Length);
            int width;
            int height;
            if (encoded.Length < 12 ||
                encoded[0] != 'R' || encoded[1] != 'I' || encoded[2] != 'F' || encoded[3] != 'F' ||
                encoded[8] != 'W' || encoded[9] != 'E' || encoded[10] != 'B' || encoded[11] != 'P' ||
                Native.WebPGetInfo(encoded, length, out width, out height) == 0 ||
                width < 1 || height < 1 || width > MaxDecodeDimension || height > MaxDecodeDimension)
                throw new InvalidDataException("The file does not contain a supported WebP image.");

            var bitmap = new Bitmap(width, height, PixelFormat.Format32bppArgb);
            try
            {
                BitmapData pixels = bitmap.LockBits(new Rectangle(0, 0, width, height), ImageLockMode.WriteOnly, bitmap.PixelFormat);
                try
                {
                    var bufferSize = new UIntPtr(checked((uint)(pixels.Stride * height)));
                    if (Native.WebPDecodeBGRAInto(encoded, length, pixels.Scan0, bufferSize, pixels.Stride) == IntPtr.Zero)
                        throw new InvalidDataException("The WebP file could not be decoded as a still image.");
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

        private static void RequireCodec()
        {
            if (!IsAvailable)
                throw new PlatformNotSupportedException("The bundled x86 WebP codec is unavailable.");
        }

        private static bool Probe()
        {
            if (Environment.Is64BitProcess)
                return false;

            try
            {
                return Native.WebPGetEncoderVersion() == LibWebpVersion &&
                       Native.WebPGetDecoderVersion() == LibWebpVersion;
            }
            catch (DllNotFoundException)
            {
                return false;
            }
            catch (BadImageFormatException)
            {
                return false;
            }
            catch (EntryPointNotFoundException)
            {
                return false;
            }
        }

        private static class Native
        {
            private const string LibraryName = "olw-libwebp-x86.dll";
            private const DllImportSearchPath SearchPath = DllImportSearchPath.AssemblyDirectory | DllImportSearchPath.System32;

            [DefaultDllImportSearchPaths(SearchPath)]
            [DllImport(LibraryName, CallingConvention = CallingConvention.Cdecl, ExactSpelling = true)]
            internal static extern int WebPGetEncoderVersion();

            [DefaultDllImportSearchPaths(SearchPath)]
            [DllImport(LibraryName, CallingConvention = CallingConvention.Cdecl, ExactSpelling = true)]
            internal static extern int WebPGetDecoderVersion();

            [DefaultDllImportSearchPaths(SearchPath)]
            [DllImport(LibraryName, CallingConvention = CallingConvention.Cdecl, ExactSpelling = true)]
            internal static extern UIntPtr WebPEncodeBGRA(IntPtr pixels, int width, int height, int stride, float quality, out IntPtr output);

            [DefaultDllImportSearchPaths(SearchPath)]
            [DllImport(LibraryName, CallingConvention = CallingConvention.Cdecl, ExactSpelling = true)]
            internal static extern int WebPGetInfo(byte[] encoded, UIntPtr length, out int width, out int height);

            [DefaultDllImportSearchPaths(SearchPath)]
            [DllImport(LibraryName, CallingConvention = CallingConvention.Cdecl, ExactSpelling = true)]
            internal static extern IntPtr WebPDecodeBGRAInto(byte[] encoded, UIntPtr length, IntPtr buffer, UIntPtr bufferSize, int stride);

            [DefaultDllImportSearchPaths(SearchPath)]
            [DllImport(LibraryName, CallingConvention = CallingConvention.Cdecl, ExactSpelling = true)]
            internal static extern void WebPFree(IntPtr output);
        }
    }
}
