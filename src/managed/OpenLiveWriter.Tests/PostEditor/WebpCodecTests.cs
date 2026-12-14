// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Runtime.InteropServices;
using NUnit.Framework;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture]
    public class WebpCodecTests
    {
        private static readonly Type Codec = Type.GetType("OpenLiveWriter.PostEditor.WebpEncoder, OpenLiveWriter.PostEditor", true);
        private static readonly Action<Bitmap, string, int> Save =
            (Action<Bitmap, string, int>)Codec.GetMethod("Save").CreateDelegate(typeof(Action<Bitmap, string, int>));
        private static readonly Func<string, Bitmap> Load =
            (Func<string, Bitmap>)Codec.GetMethod("Load").CreateDelegate(typeof(Func<string, Bitmap>));

        private string _directory;

        [SetUp]
        public void CreateDirectory()
        {
            Assert.That(Environment.Is64BitProcess, Is.False, "Run this fixture with the x86 test host.");
            Assert.That(Codec.GetProperty("IsAvailable").GetValue(null), Is.True, "The bundled WebP DLL must be beside the test assembly.");
            _directory = Path.Combine(Path.GetTempPath(), "olw-webp-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(_directory);
        }

        [TearDown]
        public void DeleteDirectory()
        {
            if (_directory != null)
                Directory.Delete(_directory, true);
        }

        [Test]
        public void SaveAndLoadPreserveDimensionsAndAlphaAtUnicodePath()
        {
            string path = Path.Combine(_directory, "透明圖片.webp");
            using (var bitmap = new Bitmap(25, 19, PixelFormat.Format32bppArgb))
            {
                using (Graphics graphics = Graphics.FromImage(bitmap))
                    graphics.Clear(Color.FromArgb(127, 32, 114, 201));
                bitmap.SetPixel(0, 0, Color.Transparent);
                Save(bitmap, path, 90);
            }

            byte[] bytes = File.ReadAllBytes(path);
            Assert.That(System.Text.Encoding.ASCII.GetString(bytes, 0, 4), Is.EqualTo("RIFF"));
            Assert.That(System.Text.Encoding.ASCII.GetString(bytes, 8, 4), Is.EqualTo("WEBP"));

            using (Bitmap decoded = Load(path))
            {
                File.Delete(path);
                Assert.That(decoded.Size, Is.EqualTo(new Size(25, 19)));
                Assert.That(decoded.GetPixel(0, 0).A, Is.Zero);
                Color pixel = decoded.GetPixel(12, 9);
                Assert.That(pixel.A, Is.EqualTo(127));
                Assert.That(pixel.R, Is.EqualTo(32).Within(8));
                Assert.That(pixel.G, Is.EqualTo(114).Within(8));
                Assert.That(pixel.B, Is.EqualTo(201).Within(8));
            }
        }

        [Test]
        public void SaveReplacesExistingFileAndHonorsQualityFor24BitInput()
        {
            string path = Path.Combine(_directory, "quality.webp");
            using (var bitmap = new Bitmap(80, 80, PixelFormat.Format24bppRgb))
            {
                var random = new Random(193);
                for (int y = 0; y < bitmap.Height; y++)
                {
                    for (int x = 0; x < bitmap.Width; x++)
                        bitmap.SetPixel(x, y, Color.FromArgb(random.Next(256), random.Next(256), random.Next(256)));
                }

                Save(bitmap, path, 0);
                long lowQualitySize = new FileInfo(path).Length;
                Save(bitmap, path, 100);
                Assert.That(new FileInfo(path).Length, Is.GreaterThan(lowQualitySize));
            }

            using (Bitmap decoded = Load(path))
            {
                Assert.That(decoded.Size, Is.EqualTo(new Size(80, 80)));
                Assert.That(decoded.GetPixel(0, 0).A, Is.EqualTo(255));
            }
            Assert.That(Directory.GetFiles(_directory), Is.EqualTo(new[] { path }));
        }

        [Test]
        public void SavePreservesRowOrderForNegativeStride()
        {
            const int width = 16;
            const int height = 16;
            const int rowBytes = width * 4;
            var pixels = new int[width * height];
            for (int i = 0; i < pixels.Length; i++)
                pixels[i] = i < pixels.Length / 2 ? Color.Blue.ToArgb() : Color.Red.ToArgb();

            string path = Path.Combine(_directory, "bottom-up.webp");
            IntPtr buffer = Marshal.AllocHGlobal(rowBytes * height);
            try
            {
                Marshal.Copy(pixels, 0, buffer, pixels.Length);
                IntPtr firstRow = IntPtr.Add(buffer, rowBytes * (height - 1));
                using (var bitmap = new Bitmap(width, height, -rowBytes, PixelFormat.Format32bppArgb, firstRow))
                    Save(bitmap, path, 90);
            }
            finally
            {
                Marshal.FreeHGlobal(buffer);
            }

            using (Bitmap decoded = Load(path))
            {
                Assert.That(decoded.GetPixel(8, 2).R, Is.GreaterThan(220));
                Assert.That(decoded.GetPixel(8, 13).B, Is.GreaterThan(220));
            }
        }

        [Test]
        public void SaveExpandsIndexedPalette()
        {
            string path = Path.Combine(_directory, "indexed.webp");
            using (var bitmap = new Bitmap(15, 9, PixelFormat.Format8bppIndexed))
            {
                // A new indexed bitmap starts with palette index zero in each pixel.
                ColorPalette palette = bitmap.Palette;
                palette.Entries[0] = Color.Lime;
                bitmap.Palette = palette;
                Save(bitmap, path, 90);
            }

            using (Bitmap decoded = Load(path))
            {
                Assert.That(decoded.Size, Is.EqualTo(new Size(15, 9)));
                Color pixel = decoded.GetPixel(4, 4);
                Assert.That(pixel.A, Is.EqualTo(255));
                Assert.That(pixel.G, Is.GreaterThan(240));
            }
        }

        [Test]
        public void LoadRejectsInvalidAndTruncatedFiles()
        {
            string path = Path.Combine(_directory, "invalid.webp");
            File.WriteAllBytes(path, new byte[] { 1, 2, 3 });
            Assert.Throws<InvalidDataException>(() => Load(path));

            using (var bitmap = new Bitmap(32, 32))
                Save(bitmap, path, 85);

            using (var stream = File.OpenWrite(path))
                stream.SetLength(stream.Length - 3);

            Assert.Throws<InvalidDataException>(() => Load(path));
        }

        [TestCase(-1)]
        [TestCase(101)]
        public void SaveRejectsInvalidQualityWithoutChangingExistingFile(int quality)
        {
            string path = Path.Combine(_directory, "existing.webp");
            byte[] original = { 1, 2, 3 };
            File.WriteAllBytes(path, original);

            using (var bitmap = new Bitmap(1, 1))
                Assert.Throws<ArgumentOutOfRangeException>(() => Save(bitmap, path, quality));

            Assert.That(File.ReadAllBytes(path), Is.EqualTo(original));
        }
    }
}
