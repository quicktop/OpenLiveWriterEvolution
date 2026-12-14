// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Linq;
using System.Text;
using NUnit.Framework;
using OpenLiveWriter.PostEditor;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture]
    public class RustImageTests
    {
        private const string BuiltLibrary = @"src\rust\image\target\i686-pc-windows-msvc\release\olw_image.dll";
        private string _folder;

        [SetUp]
        public void CreateWorkspace()
        {
            _folder = Directory.CreateDirectory(Path.Combine(Path.GetTempPath(),
                "OpenLiveWriter-RustImageTests-" + Guid.NewGuid().ToString("N"))).FullName;
        }

        [TearDown]
        public void RemoveWorkspace()
        {
            Directory.Delete(_folder, true);
        }

        // ---- Without the native library ---------------------------------------------------

        [Test]
        public void LoaderRefusesRelativeNetworkMissingAndNonLibraryPaths()
        {
            Assert.IsNull(RustImageLibrary.TryLoad(null));
            Assert.IsNull(RustImageLibrary.TryLoad(RustImageLibrary.FileName));
            Assert.IsNull(RustImageLibrary.TryLoad(@"\\localhost\c$\" + RustImageLibrary.FileName));
            Assert.IsNull(RustImageLibrary.TryLoad(Path.Combine(_folder, RustImageLibrary.FileName)));

            string fake = Path.Combine(_folder, RustImageLibrary.FileName);
            File.WriteAllText(fake, "not a library");
            Assert.IsNull(RustImageLibrary.TryLoad(fake));
        }

        [Test]
        public void WithoutTheLibraryRenderingAndExportUseGdi()
        {
            string source = MakeGradient("photo.png", 120, 60, ImageFormat.Png);
            var settings = new PictureStudioSettings { MaxWidth = 80, Format = PictureStudioFormat.Png };
            using (var result = PictureStudioProcessor.Render(source, settings, null, null))
                Assert.AreEqual(new Size(80, 40), result.Size);

            string output = Path.Combine(_folder, "out.png");
            PictureStudioProcessor.Export(source, output, settings, null);
            using (var written = Image.FromFile(output))
            {
                Assert.AreEqual(ImageFormat.Png.Guid, written.RawFormat.Guid);
                Assert.AreEqual(new Size(80, 40), written.Size);
            }
            Assert.Throws<IOException>(() => PictureStudioProcessor.Export(source, output, settings, null),
                "Export never overwrites an existing file.");
        }

        [Test]
        public void WatermarkMasksCoverOnlyTheTextBandInsideThePicture()
        {
            var size = new Size(400, 200);
            var settings = new PictureStudioSettings { Watermark = "Studio", FontSize = 24, Opacity = 80 };
            Assert.IsEmpty(PictureStudioProcessor.RasterizeWatermark(size, size, new PictureStudioSettings()));
            Assert.IsEmpty(PictureStudioProcessor.RasterizeWatermark(size, size,
                new PictureStudioSettings { Watermark = "Studio", Opacity = 0 }));

            foreach (PictureStudioPosition position in Enum.GetValues(typeof(PictureStudioPosition)))
            {
                settings.Position = position;
                var layers = PictureStudioProcessor.RasterizeWatermark(size, size, settings);
                Assert.That(layers, Has.Count.EqualTo(2), position.ToString());
                Assert.AreEqual(Color.Black.ToArgb(), layers[0].Color.ToArgb());
                Assert.AreEqual(Color.White.ToArgb(), layers[1].Color.ToArgb());
                Assert.AreEqual(204, layers[1].Opacity);
                Assert.AreEqual(153, layers[0].Opacity);

                Rectangle band = layers[1].Bounds;
                Assert.IsTrue(new Rectangle(Point.Empty, size).Contains(band), position + ": " + band);
                Assert.That(band.Height, Is.LessThan(size.Height / 2), position.ToString());
                Assert.That(layers[1].Coverage.Count(value => value > 128), Is.GreaterThan(20), position.ToString());
                bool top = position == PictureStudioPosition.TopLeft || position == PictureStudioPosition.TopRight;
                bool bottom = position == PictureStudioPosition.BottomLeft || position == PictureStudioPosition.BottomRight;
                if (top)
                    Assert.That(band.Bottom, Is.LessThan(size.Height / 2));
                if (bottom)
                    Assert.That(band.Top, Is.GreaterThan(size.Height / 2));
                if (!top && !bottom)
                    Assert.That(band.Top < size.Height / 2 && band.Bottom > size.Height / 2);
            }
        }

        [Test]
        public void ChineseWatermarkTextIsRasterizedByGdi()
        {
            var size = new Size(300, 120);
            var layers = PictureStudioProcessor.RasterizeWatermark(size, size, new PictureStudioSettings
            {
                Watermark = "軟體玩家 浮水印", FontSize = 28, Opacity = 100,
                FontName = FontFamily.Families.Any(family => family.Name == "Microsoft JhengHei") ? "Microsoft JhengHei" : ""
            });
            Assert.That(layers, Has.Count.EqualTo(2));
            Assert.That(layers[1].Coverage.Count(value => value > 128), Is.GreaterThan(100));
        }

        // ---- With the native library ------------------------------------------------------

        [Test]
        public void NativeResizeMatchesTheGdiSizeAndColours()
        {
            var library = RequireLibrary();
            string source = MakeGradient("gradient.png", 300, 150, ImageFormat.Png);
            var settings = new PictureStudioSettings { MaxWidth = 120, Format = PictureStudioFormat.Png };
            using (var native = PictureStudioProcessor.Render(source, settings, null, library))
            using (var gdi = PictureStudioProcessor.Render(source, settings, null, null))
            {
                Assert.AreEqual(new Size(120, 60), native.Size);
                Assert.That(MeanDifference(native, gdi), Is.LessThan(4.0));
            }

            using (var preview = PictureStudioProcessor.Render(source, settings, new Size(40, 40), library))
                Assert.AreEqual(new Size(40, 20), preview.Size);
        }

        [Test]
        public void NativeWatermarkKeepsPositionOpacityAndTransparency()
        {
            var library = RequireLibrary();
            string path = Path.Combine(_folder, "transparent.png");
            using (var transparent = new Bitmap(220, 120))
                transparent.Save(path, ImageFormat.Png);

            var settings = new PictureStudioSettings
            {
                Format = PictureStudioFormat.Png, Watermark = "Studio", FontSize = 28,
                Position = PictureStudioPosition.TopLeft, Opacity = 45
            };
            using (var result = PictureStudioProcessor.Render(path, settings, null, library))
            {
                int maxAlpha = 0;
                for (int y = 0; y < 48; y++)
                    for (int x = 0; x < 120; x++)
                        maxAlpha = Math.Max(maxAlpha, result.GetPixel(x, y).A);

                Assert.That(maxAlpha, Is.InRange(50, 170));
                Assert.AreEqual(0, result.GetPixel(210, 110).A);
            }

            settings.Opacity = 0;
            settings.Format = PictureStudioFormat.Jpeg;
            using (var flattened = PictureStudioProcessor.Render(path, settings, null, library))
                Assert.AreEqual(Color.White.ToArgb(), flattened.GetPixel(210, 110).ToArgb());
        }

        [Test]
        public void NativeWatermarkLooksLikeTheGdiWatermark()
        {
            var library = RequireLibrary();
            string source = MakeGradient("photo.jpg", 260, 140, ImageFormat.Jpeg);
            var settings = new PictureStudioSettings
            {
                Format = PictureStudioFormat.Jpeg, Watermark = "© Writer 圖片", FontSize = 30,
                Position = PictureStudioPosition.BottomRight, Opacity = 90
            };
            using (var native = PictureStudioProcessor.Render(source, settings, null, library))
            using (var gdi = PictureStudioProcessor.Render(source, settings, null, null))
            {
                Assert.That(MeanDifference(native, gdi), Is.LessThan(2.0));
                settings.Watermark = String.Empty;
                using (var plain = PictureStudioProcessor.Render(source, settings, null, library))
                    Assert.That(MeanDifference(native, plain), Is.GreaterThan(0.5), "The watermark must be visible.");
            }
        }

        [TestCase("Png")]
        [TestCase("Jpeg")]
        [TestCase("Webp")]
        public void NativeExportWritesEachFormat(string formatName)
        {
            // The format enum is internal, so test cases name it.
            var format = (PictureStudioFormat)Enum.Parse(typeof(PictureStudioFormat), formatName);
            var library = RequireLibrary();
            string source = MakeGradient("photo.png", 640, 320, ImageFormat.Png);
            string output = Path.Combine(_folder, "out." + format);
            var settings = new PictureStudioSettings { MaxWidth = 200, Format = format, Quality = 80, Watermark = "OLW" };
            PictureStudioProcessor.Export(source, output, settings, library);

            byte[] bytes = File.ReadAllBytes(output);
            if (format == PictureStudioFormat.Webp)
            {
                Assert.AreEqual("RIFF", Encoding.ASCII.GetString(bytes, 0, 4));
                Assert.AreEqual("WEBP", Encoding.ASCII.GetString(bytes, 8, 4));
                if (WebpEncoder.IsAvailable)
                    using (var decoded = WebpEncoder.Load(output))
                        Assert.AreEqual(new Size(200, 100), decoded.Size);
                return;
            }

            using (var decoded = Image.FromFile(output))
            {
                Assert.AreEqual(format == PictureStudioFormat.Png ? ImageFormat.Png.Guid : ImageFormat.Jpeg.Guid,
                    decoded.RawFormat.Guid);
                Assert.AreEqual(new Size(200, 100), decoded.Size);
            }
        }

        [Test]
        public void NativeJpegQualityControlsCompression()
        {
            var library = RequireLibrary();
            string source = MakeNoise("noise.png", 300, 200);
            string low = Path.Combine(_folder, "low.jpg");
            string high = Path.Combine(_folder, "high.jpg");
            PictureStudioProcessor.Export(source, low, new PictureStudioSettings { Format = PictureStudioFormat.Jpeg, Quality = 20 }, library);
            PictureStudioProcessor.Export(source, high, new PictureStudioSettings { Format = PictureStudioFormat.Jpeg, Quality = 95 }, library);
            Assert.That(new FileInfo(low).Length, Is.LessThan(new FileInfo(high).Length / 2));
        }

        [Test]
        public void NativeRejectionsAreReportedWithoutDisablingTheLibrary()
        {
            var library = RequireLibrary();
            using (var bitmap = new Bitmap(4, 4))
            using (var request = RustImageRequest.Create(bitmap, new Size(0, 0), RustImageFormat.Png, 80, Color.Transparent, null))
            {
                var error = Assert.Throws<RustImageException>(() => library.Encode(request));
                Assert.AreEqual(1, error.Status);
            }
            Assert.IsTrue(library.IsUsable);

            using (var bitmap = new Bitmap(4, 4))
            using (var request = RustImageRequest.Create(bitmap, new Size(2, 2), RustImageFormat.RawBgra, 0, Color.Transparent, null))
            using (var result = library.Decode(request))
                Assert.AreEqual(new Size(2, 2), result.Size);
        }

        [Test]
        public void ExifOrientationIsAppliedBeforeTheNativePipeline()
        {
            var library = RequireLibrary();
            string path = MakeGradient("rotated.jpg", 80, 40, ImageFormat.Jpeg, rotate: true);
            using (var result = PictureStudioProcessor.Render(path, new PictureStudioSettings(), null, library))
                Assert.AreEqual(new Size(40, 80), result.Size);
        }

        // ---- Helpers ----------------------------------------------------------------------

        private static RustImageLibrary RequireLibrary()
        {
            if (Environment.Is64BitProcess)
                Assert.Ignore("olw_image.dll is built for x86.");

            string directory = TestContext.CurrentContext.TestDirectory;
            var candidates = new[] { Path.Combine(directory, RustImageLibrary.FileName) }.ToList();
            for (var folder = new DirectoryInfo(directory); folder != null; folder = folder.Parent)
                candidates.Add(Path.Combine(folder.FullName, BuiltLibrary));

            foreach (string candidate in candidates.Where(File.Exists))
            {
                var library = RustImageLibrary.TryLoad(candidate);
                if (library != null)
                    return library;
            }
            Assert.Ignore("olw_image.dll was not found beside the tests or in " + BuiltLibrary + ".");
            return null;
        }

        private string MakeGradient(string name, int width, int height, ImageFormat format, bool rotate = false)
        {
            string path = Path.Combine(_folder, name);
            using (var image = new Bitmap(width, height, PixelFormat.Format32bppArgb))
            {
                for (int y = 0; y < height; y++)
                    for (int x = 0; x < width; x++)
                        image.SetPixel(x, y, Color.FromArgb(255, x * 255 / width, y * 255 / height, (x + y) % 256));
                if (rotate)
                {
                    // EXIF orientation 6: rotate 90 degrees clockwise to display.
                    var item = (PropertyItem)System.Runtime.Serialization.FormatterServices.GetUninitializedObject(typeof(PropertyItem));
                    item.Id = 0x112;
                    item.Type = 3;
                    item.Len = 2;
                    item.Value = new byte[] { 6, 0 };
                    image.SetPropertyItem(item);
                }
                image.Save(path, format);
            }
            return path;
        }

        private string MakeNoise(string name, int width, int height)
        {
            string path = Path.Combine(_folder, name);
            var random = new Random(42);
            using (var image = new Bitmap(width, height, PixelFormat.Format32bppArgb))
            {
                for (int y = 0; y < height; y++)
                    for (int x = 0; x < width; x++)
                        image.SetPixel(x, y, Color.FromArgb(255, random.Next(256), random.Next(256), random.Next(256)));
                image.Save(path, ImageFormat.Png);
            }
            return path;
        }

        private static double MeanDifference(Bitmap first, Bitmap second)
        {
            Assert.AreEqual(first.Size, second.Size);
            long total = 0;
            for (int y = 0; y < first.Height; y++)
                for (int x = 0; x < first.Width; x++)
                {
                    Color a = first.GetPixel(x, y);
                    Color b = second.GetPixel(x, y);
                    total += Math.Abs(a.A - b.A) + Math.Abs(a.R - b.R) + Math.Abs(a.G - b.G) + Math.Abs(a.B - b.B);
                }
            return total / (4.0 * first.Width * first.Height);
        }
    }
}
