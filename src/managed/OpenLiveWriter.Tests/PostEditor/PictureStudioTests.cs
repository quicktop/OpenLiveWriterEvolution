// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Drawing;
using System.Drawing.Imaging;
using System.IO;
using System.Threading;
using Newtonsoft.Json;
using NUnit.Framework;
using OpenLiveWriter.PostEditor;

namespace OpenLiveWriter.Tests.PostEditor
{
    [TestFixture]
    public class PictureStudioTests
    {
        private string _folder;

        [SetUp]
        public void CreateWorkspace()
        {
            _folder = Directory.CreateDirectory(Path.Combine(Path.GetTempPath(),
                "OpenLiveWriter-PictureStudioTests-" + Guid.NewGuid().ToString("N"))).FullName;
        }

        [TearDown]
        public void RemoveWorkspace()
        {
            Directory.Delete(_folder, true);
        }

        [Test]
        public void FitPreservesAspectRatioWithoutEnlargingOrRoundingToZero()
        {
            Assert.AreEqual(new Size(200, 100), PictureStudioProcessor.Fit(new Size(800, 400), new Size(200, 300)));
            Assert.AreEqual(new Size(75, 150), PictureStudioProcessor.Fit(new Size(400, 800), new Size(200, 150)));
            Assert.AreEqual(new Size(40, 20), PictureStudioProcessor.Fit(new Size(40, 20), new Size(200, 200)));
            Assert.AreEqual(new Size(1, 10), PictureStudioProcessor.Fit(new Size(1, 10000), new Size(10, 10)));
        }

        [Test]
        public void LargeOrTruncatedHeadersAreRejectedBeforeDecoding()
        {
            byte[] pngHeader =
            {
                0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13,
                (byte)'I', (byte)'H', (byte)'D', (byte)'R',
                0, 0, 0x20, 0, 0, 0, 0x20, 0
            };
            byte[] jpegHeader =
            {
                0xff, 0xd8, 0xff, 0xc0, 0, 8, 8, 0x20, 0, 0x20, 0, 1
            };
            string png = Path.Combine(_folder, "oversized.png");
            string jpeg = Path.Combine(_folder, "oversized.jpg");
            File.WriteAllBytes(png, pngHeader);
            File.WriteAllBytes(jpeg, jpegHeader);
            StringAssert.Contains("dimensions", Assert.Throws<InvalidDataException>(() =>
                PictureStudioImageSource.OpenChecked(png)).Message);
            StringAssert.Contains("dimensions", Assert.Throws<InvalidDataException>(() =>
                PictureStudioImageSource.OpenChecked(jpeg)).Message);
            File.WriteAllBytes(png, new byte[] { 0x89, 0x50 });
            StringAssert.Contains("incomplete", Assert.Throws<InvalidDataException>(() =>
                PictureStudioImageSource.OpenChecked(png)).Message);
        }

        [TestCase("bmp")]
        [TestCase("gif")]
        [TestCase("jpg")]
        [TestCase("png")]
        public void CommonFileFormatsCanBeOpenedAndResized(string extension)
        {
            string source = Path.Combine(_folder, "sample." + extension);
            ImageFormat format = extension == "bmp" ? ImageFormat.Bmp : extension == "gif" ? ImageFormat.Gif :
                extension == "jpg" ? ImageFormat.Jpeg : ImageFormat.Png;
            using (var image = new Bitmap(120, 60))
                image.Save(source, format);
            using (var result = PictureStudioProcessor.Render(source, new PictureStudioSettings { MaxWidth = 80 }))
                Assert.AreEqual(new Size(80, 40), result.Size);
        }

        [Test]
        public void WatermarkAppliesPositionAndOpacityWhileKeepingPngTransparency()
        {
            string path = Path.Combine(_folder, "transparent.png");
            using (var transparent = new Bitmap(220, 120))
                transparent.Save(path, ImageFormat.Png);

            var settings = new PictureStudioSettings
            {
                Format = PictureStudioFormat.Png, Watermark = "Studio", FontSize = 28,
                Position = PictureStudioPosition.TopLeft, Opacity = 45
            };
            using (var result = PictureStudioProcessor.Render(path, settings))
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
            using (var flattened = PictureStudioProcessor.Render(path, settings))
                Assert.AreEqual(Color.White.ToArgb(), flattened.GetPixel(210, 110).ToArgb());
        }

        [Test]
        public void NamingExpandsTokensAndKeepsPathsAndReservedNamesSafe()
        {
            Assert.AreEqual("photo-007", PictureStudioProcessor.OutputStem("photo.jpg", "{name}-{index}", 7));
            Assert.AreEqual("_CON.archive", PictureStudioProcessor.OutputStem("x.jpg", "CON.archive", 1));
            Assert.AreEqual(".._x_y", PictureStudioProcessor.OutputStem("photo.jpg", "../x:y", 1));
            Assert.AreEqual("image", PictureStudioProcessor.OutputStem("photo.jpg", "   ... ", 1));
        }

        [Test]
        public void BatchKeepsBothResultsAndOriginalsUntilWorkspaceDisposal()
        {
            string source = MakePng("photo.png");
            byte[] original = File.ReadAllBytes(source);
            string[] results;
            using (var batch = new PictureStudioBatch())
            using (var clipboardImage = new Bitmap(11, 7))
            {
                string clipboard = batch.AddClipboardImage(clipboardImage);
                results = batch.Process(new[] { source, clipboard }, new PictureStudioSettings
                {
                    Format = PictureStudioFormat.Jpeg, NamePattern = "photo", Quality = 60
                }, CancellationToken.None);

                CollectionAssert.AreEqual(new[] { "photo.jpg", "photo-2.jpg" },
                    Array.ConvertAll(results, Path.GetFileName));
                CollectionAssert.AreEqual(original, File.ReadAllBytes(source));
                using (var processed = Image.FromFile(results[1]))
                {
                    Assert.AreEqual(ImageFormat.Jpeg.Guid, processed.RawFormat.Guid);
                    Assert.AreEqual(new Size(11, 7), processed.Size);
                }
                Assert.IsTrue(File.Exists(clipboard));
            }
            Assert.IsTrue(File.Exists(source));
            Assert.IsFalse(Directory.Exists(Path.GetDirectoryName(Path.GetDirectoryName(results[0]))));
        }

        [Test]
        public void FailedAndCancelledBatchesRemovePartialOutputAndAllowRetry()
        {
            string input = MakePng("photo.png");
            string unavailable = Path.Combine(_folder, "missing.png");
            using (var batch = new PictureStudioBatch())
            using (var cancellation = new CancellationTokenSource())
            using (var clipboard = new Bitmap(2, 2))
            {
                string batchRoot = Path.GetDirectoryName(batch.AddClipboardImage(clipboard));
                var settings = new PictureStudioSettings { Format = PictureStudioFormat.Png };
                var error = Assert.Throws<PictureStudioImageException>(() =>
                    batch.Process(new[] { input, unavailable }, settings, CancellationToken.None));
                Assert.AreEqual("missing.png", error.FileName);
                Assert.IsEmpty(Directory.GetDirectories(batchRoot));

                Assert.Throws<OperationCanceledException>(() =>
                    batch.Process(new[] { input, input }, settings, cancellation.Token, count => cancellation.Cancel()));
                Assert.IsEmpty(Directory.GetDirectories(batchRoot));

                string[] results = batch.Process(new[] { input }, settings, CancellationToken.None);
                Assert.That(results, Has.Length.EqualTo(1));
                using (var processed = Image.FromFile(results[0]))
                    Assert.AreEqual(ImageFormat.Png.Guid, processed.RawFormat.Guid);
            }
        }

        [Test]
        public void PresetsRoundTripAndIgnoreInvalidOrDuplicateEntries()
        {
            var presets = new[]
            {
                new PictureStudioPreset
                {
                    Name = "Blog",
                    Settings = new PictureStudioSettings
                    {
                        MaxWidth = 450, MaxHeight = 300, Format = PictureStudioFormat.Webp, Quality = 82,
                        NamePattern = "{index}-{name}", Watermark = "照片", Opacity = 38,
                        FontSize = 12, FontName = "Segoe UI", Position = PictureStudioPosition.Center
                    }
                },
                new PictureStudioPreset { Name = "Social", Settings = new PictureStudioSettings() },
                new PictureStudioPreset { Name = "blog", Settings = new PictureStudioSettings() },
                new PictureStudioPreset { Name = "Broken", Settings = new PictureStudioSettings { MaxWidth = Int32.MaxValue } }
            };
            var restored = PictureStudioPresets.Deserialize(JsonConvert.SerializeObject(presets));
            Assert.That(restored, Has.Count.EqualTo(2));
            Assert.AreEqual("Blog", restored[0].Name);
            Assert.AreEqual("Social", restored[1].Name);
            Assert.AreEqual(JsonConvert.SerializeObject(presets[0].Settings), JsonConvert.SerializeObject(restored[0].Settings));
            Assert.IsEmpty(PictureStudioPresets.Deserialize("[] garbage"));
        }

        [Test]
        public void WebpOutputUsesEncoderWhenAvailable()
        {
            using (var batch = new PictureStudioBatch())
            {
                string source = MakePng("photo.png");
                var settings = new PictureStudioSettings { Format = PictureStudioFormat.Webp };
                if (!PictureStudioProcessor.CanEncodeWebp)
                {
                    Assert.Throws<NotSupportedException>(() => batch.Process(new[] { source }, settings, CancellationToken.None));
                    return;
                }

                string result = batch.Process(new[] { source }, settings, CancellationToken.None)[0];
                Assert.AreEqual(".webp", Path.GetExtension(result));
                using (var reader = new BinaryReader(File.OpenRead(result)))
                {
                    Assert.AreEqual("RIFF", new string(reader.ReadChars(4)));
                    reader.ReadUInt32();
                    Assert.AreEqual("WEBP", new string(reader.ReadChars(4)));
                }
            }
        }

        private string MakePng(string name)
        {
            string path = Path.Combine(_folder, name);
            using (var image = new Bitmap(32, 16))
                image.Save(path, ImageFormat.Png);
            return path;
        }
    }
}
