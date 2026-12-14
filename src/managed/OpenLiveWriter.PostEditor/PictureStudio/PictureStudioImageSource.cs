// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Drawing;
using System.IO;

namespace OpenLiveWriter.PostEditor
{
    internal static class PictureStudioImageSource
    {
        internal const int MaximumPixels = 20000000;
        internal const int MaximumSide = 16384;
        internal const int MaximumFileMiB = 96;

        internal static FileStream OpenChecked(string path)
        {
            var stream = File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read);
            try
            {
                if (stream.Length > MaximumFileMiB * 1024L * 1024)
                    throw new InvalidDataException("Image file exceeds the size limit.");

                using (var reader = new BinaryReader(stream, System.Text.Encoding.ASCII, true))
                {
                    try
                    {
                        Size size = ReadSize(reader);
                        CheckDimensions(size.Width, size.Height);
                    }
                    catch (EndOfStreamException)
                    {
                        throw new InvalidDataException("Image header is incomplete.");
                    }
                }

                stream.Position = 0;
                return stream;
            }
            catch
            {
                stream.Dispose();
                throw;
            }
        }

        internal static void CheckDimensions(int width, int height)
        {
            if (width <= 0 || height <= 0 || width > MaximumSide || height > MaximumSide ||
                (long)width * height > MaximumPixels)
                throw new InvalidDataException("Image dimensions exceed the supported range.");
        }

        private static Size ReadSize(BinaryReader reader)
        {
            switch (reader.ReadUInt16())
            {
                case 0x5089: // PNG
                    if (reader.ReadUInt16() == 0x474e && reader.ReadUInt32() == 0x0a1a0a0d &&
                        ReadBigEndianInt(reader) == 13 && reader.ReadUInt32() == 0x52444849)
                        return new Size(ReadBigEndianInt(reader), ReadBigEndianInt(reader));
                    break;
                case 0xd8ff: // JPEG
                    return ReadJpegSize(reader);
                case 0x4947: // GIF
                    if (reader.ReadByte() == 'F')
                    {
                        string version = new string(reader.ReadChars(3));
                        if (version == "87a" || version == "89a")
                            return ReadGifSize(reader);
                    }
                    break;
                case 0x4d42: // BMP
                    reader.BaseStream.Position = 14;
                    uint headerLength = reader.ReadUInt32();
                    if (headerLength == 12)
                        return new Size(reader.ReadUInt16(), reader.ReadUInt16());
                    if (headerLength >= 40)
                    {
                        int width = reader.ReadInt32();
                        int height = reader.ReadInt32();
                        reader.ReadUInt16(); // Planes
                        reader.ReadUInt16(); // Bits per pixel
                        uint compression = reader.ReadUInt32();
                        // Embedded PNG and JPEG data can declare different dimensions.
                        if (compression <= 3 || compression == 6)
                            return new Size(width, height == Int32.MinValue ? 0 : Math.Abs(height));
                    }
                    break;
            }
            throw new InvalidDataException("Unsupported image format or invalid header.");
        }

        private static Size ReadGifSize(BinaryReader reader)
        {
            var canvas = new Size(reader.ReadUInt16(), reader.ReadUInt16());
            CheckDimensions(canvas.Width, canvas.Height);
            byte screenFlags = reader.ReadByte();
            Skip(reader, 2); // Background color and pixel aspect ratio
            SkipGifColorTable(reader, screenFlags);
            int frames = 0;

            while (true)
            {
                byte block = reader.ReadByte();
                if (block == 0x3b && frames > 0)
                    return canvas;
                if (block == 0x21)
                {
                    reader.ReadByte(); // Extension label
                }
                else if (block == 0x2c)
                {
                    int left = reader.ReadUInt16();
                    int top = reader.ReadUInt16();
                    int width = reader.ReadUInt16();
                    int height = reader.ReadUInt16();
                    frames++;
                    if (width == 0 || height == 0 || left + width > canvas.Width || top + height > canvas.Height ||
                        frames > 100 || (long)frames * canvas.Width * canvas.Height > 2L * MaximumPixels)
                        throw new InvalidDataException("GIF frame dimensions or count exceed the supported range.");

                    SkipGifColorTable(reader, reader.ReadByte());
                    reader.ReadByte(); // LZW minimum code size
                }
                else
                {
                    throw new InvalidDataException("Invalid GIF block.");
                }

                int length;
                while ((length = reader.ReadByte()) != 0)
                    Skip(reader, length);
            }
        }

        private static void SkipGifColorTable(BinaryReader reader, byte flags)
        {
            if ((flags & 0x80) != 0)
                Skip(reader, 3 * (2 << (flags & 7)));
        }

        private static void Skip(BinaryReader reader, int bytes)
        {
            if (reader.BaseStream.Position + bytes > reader.BaseStream.Length)
                throw new EndOfStreamException();
            reader.BaseStream.Seek(bytes, SeekOrigin.Current);
        }

        private static Size ReadJpegSize(BinaryReader reader)
        {
            Stream stream = reader.BaseStream;
            // The dimensions must appear before the first scan. Bound the metadata scan as well.
            const int metadataLimit = 4 * 1024 * 1024;
            while (stream.Position < metadataLimit && reader.ReadByte() == 0xff)
            {
                byte marker;
                do
                {
                    marker = reader.ReadByte();
                } while (marker == 0xff && stream.Position < metadataLimit);

                if (marker == 0x01)
                    continue;
                if (marker < 0xc0 || marker == 0xda || marker == 0xd9 || marker == 0xd8 || marker == 0xff ||
                    (marker >= 0xd0 && marker <= 0xd7))
                    break;

                int length = ReadBigEndianShort(reader);
                if (length < 2 || stream.Position + length - 2 > stream.Length)
                    break;

                if (marker <= 0xcf && marker != 0xc4 && marker != 0xc8 && marker != 0xcc && length >= 8)
                {
                    reader.ReadByte(); // Sample precision
                    int height = ReadBigEndianShort(reader);
                    return new Size(ReadBigEndianShort(reader), height);
                }

                stream.Seek(length - 2, SeekOrigin.Current);
            }

            throw new InvalidDataException("Invalid JPEG frame header.");
        }

        private static int ReadBigEndianShort(BinaryReader reader)
        {
            return reader.ReadByte() << 8 | reader.ReadByte();
        }

        private static int ReadBigEndianInt(BinaryReader reader)
        {
            return reader.ReadByte() << 24 | reader.ReadByte() << 16 | ReadBigEndianShort(reader);
        }
    }
}
