// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.Drawing.Imaging;
using System.Drawing.Text;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Threading;

namespace OpenLiveWriter.PostEditor
{
    internal static class PictureStudioProcessor
    {
        private static readonly char[] InvalidNameCharacters = Path.GetInvalidFileNameChars();
        private static readonly RotateFlipType[] ExifTransforms =
        {
            RotateFlipType.RotateNoneFlipNone, RotateFlipType.RotateNoneFlipX, RotateFlipType.Rotate180FlipNone,
            RotateFlipType.Rotate180FlipX, RotateFlipType.Rotate90FlipX, RotateFlipType.Rotate90FlipNone,
            RotateFlipType.Rotate270FlipX, RotateFlipType.Rotate270FlipNone
        };

        internal static bool IsImageError(Exception error)
        {
            // GDI+ can report invalid or unsupported image data as OutOfMemoryException.
            return error is IOException || error is UnauthorizedAccessException || error is ArgumentException ||
                error is ExternalException || error is OutOfMemoryException || error is NotSupportedException ||
                error is InvalidDataException || error is System.Security.SecurityException;
        }

        internal static Size Fit(Size source, Size bounds)
        {
            double scale = Math.Min(1, Math.Min((double)bounds.Width / source.Width, (double)bounds.Height / source.Height));
            return new Size(Math.Max(1, (int)Math.Round(source.Width * scale)),
                Math.Max(1, (int)Math.Round(source.Height * scale)));
        }

        /// <summary>True when WebP output can be produced by olw_image.dll or the bundled libwebp.</summary>
        internal static bool CanEncodeWebp => IsRustUsable(RustImageLibrary.Default) || WebpEncoder.IsAvailable;

        private static bool IsRustUsable(RustImageLibrary library)
        {
            return library != null && library.IsUsable;
        }

        internal static Bitmap Render(string path, PictureStudioSettings settings, Size? previewBounds = null)
        {
            return Render(path, settings, previewBounds, RustImageLibrary.Default);
        }

        /// <summary>
        /// Renders with olw_image.dll when <paramref name="library"/> is usable, otherwise (or when the
        /// native call fails) with GDI+. Pass null to force GDI+.
        /// </summary>
        internal static Bitmap Render(string path, PictureStudioSettings settings, Size? previewBounds, RustImageLibrary library)
        {
            if (IsRustUsable(library))
            {
                try
                {
                    using (var request = CreateRustRequest(path, settings, previewBounds, RustImageFormat.RawBgra))
                        return library.Decode(request);
                }
                catch (RustImageException error)
                {
                    Trace.WriteLine(error);
                }
            }
            return RenderWithGdi(path, settings, previewBounds);
        }

        /// <summary>Writes the processed picture to a new file at <paramref name="path"/>.</summary>
        internal static void Export(string sourcePath, string path, PictureStudioSettings settings)
        {
            Export(sourcePath, path, settings, RustImageLibrary.Default);
        }

        internal static void Export(string sourcePath, string path, PictureStudioSettings settings, RustImageLibrary library)
        {
            if (IsRustUsable(library))
            {
                byte[] encoded = null;
                try
                {
                    var format = settings.Format == PictureStudioFormat.Png ? RustImageFormat.Png :
                        settings.Format == PictureStudioFormat.Jpeg ? RustImageFormat.Jpeg : RustImageFormat.Webp;
                    using (var request = CreateRustRequest(sourcePath, settings, null, format))
                        encoded = library.Encode(request);
                }
                catch (RustImageException error)
                {
                    Trace.WriteLine(error);
                }

                if (encoded != null)
                {
                    using (var stream = File.Open(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
                        stream.Write(encoded, 0, encoded.Length);
                    return;
                }
            }

            using (var image = RenderWithGdi(sourcePath, settings, null))
                Save(image, path, settings);
        }

        /// <summary>
        /// Decodes and orients the source with GDI+, rasterizes the watermark text into coverage masks
        /// with GDI+ (so any installed font and script works), and copies everything into a native
        /// request. The decoded source is released before the native call runs.
        /// </summary>
        private static RustImageRequest CreateRustRequest(string path, PictureStudioSettings settings, Size? previewBounds,
            RustImageFormat format)
        {
            using (var stream = PictureStudioImageSource.OpenChecked(path))
            using (var source = Image.FromStream(stream, false, false))
            {
                PictureStudioImageSource.CheckDimensions(source.Width, source.Height);
                var bitmap = source as Bitmap;
                if (bitmap == null)
                    throw new RustImageException("Only raster pictures use the native pipeline.");

                ApplyExifOrientation(source);
                Size outputSize = Fit(source.Size, new Size(settings.MaxWidth, settings.MaxHeight));
                Size renderSize = previewBounds.HasValue ? Fit(outputSize, previewBounds.Value) : outputSize;
                Color background = settings.Format == PictureStudioFormat.Jpeg ? Color.White : Color.Transparent;
                var layers = RasterizeWatermark(renderSize, outputSize, settings);
                return RustImageRequest.Create(bitmap, renderSize, format, settings.Quality, background, layers);
            }
        }

        private static Bitmap RenderWithGdi(string path, PictureStudioSettings settings, Size? previewBounds)
        {
            using (var stream = PictureStudioImageSource.OpenChecked(path))
            using (var source = Image.FromStream(stream, false, false))
            {
                PictureStudioImageSource.CheckDimensions(source.Width, source.Height);
                ApplyExifOrientation(source);
                Size outputSize = Fit(source.Size, new Size(settings.MaxWidth, settings.MaxHeight));
                Size renderSize = previewBounds.HasValue ? Fit(outputSize, previewBounds.Value) : outputSize;
                var target = new Bitmap(renderSize.Width, renderSize.Height, PixelFormat.Format32bppArgb);
                try
                {
                    using (var graphics = Graphics.FromImage(target))
                    using (var imageAttributes = new ImageAttributes())
                    {
                        graphics.Clear(settings.Format == PictureStudioFormat.Jpeg ? Color.White : Color.Transparent);
                        graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                        graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                        graphics.CompositingQuality = CompositingQuality.HighQuality;
                        imageAttributes.SetWrapMode(WrapMode.TileFlipXY);
                        graphics.DrawImage(source, new Rectangle(Point.Empty, renderSize),
                            0, 0, source.Width, source.Height, GraphicsUnit.Pixel, imageAttributes);
                        DrawWatermark(graphics, renderSize, outputSize, settings);
                    }
                    return target;
                }
                catch
                {
                    target.Dispose();
                    throw;
                }
            }
        }

        private static void ApplyExifOrientation(Image image)
        {
            const int orientationId = 0x112;
            if (Array.IndexOf(image.PropertyIdList, orientationId) < 0)
                return;

            var orientation = image.GetPropertyItem(orientationId).Value;
            if (orientation.Length >= 2 && orientation[1] == 0 &&
                orientation[0] >= 2 && orientation[0] <= ExifTransforms.Length)
                image.RotateFlip(ExifTransforms[orientation[0] - 1]);
        }

        private static void DrawWatermark(Graphics graphics, Size renderSize, Size outputSize, PictureStudioSettings settings)
        {
            using (var layout = WatermarkLayout.Create(renderSize, outputSize, settings))
            {
                if (layout == null)
                    return;

                graphics.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                using (var textBrush = new SolidBrush(Color.FromArgb(layout.Alpha, Color.White)))
                using (var shadowBrush = new SolidBrush(Color.FromArgb(layout.ShadowAlpha, Color.Black)))
                {
                    graphics.DrawString(settings.Watermark, layout.Font, shadowBrush, layout.Shadow, layout.Format);
                    graphics.DrawString(settings.Watermark, layout.Font, textBrush, layout.Area, layout.Format);
                }
            }
        }

        /// <summary>
        /// Rasterizes the watermark exactly as <see cref="DrawWatermark"/> lays it out, as two coverage
        /// masks (shadow, then text) for the native compositor. Masks span only the band the text can
        /// occupy, not the whole picture.
        /// </summary>
        internal static List<RustImageLayer> RasterizeWatermark(Size renderSize, Size outputSize, PictureStudioSettings settings)
        {
            var layers = new List<RustImageLayer>(2);
            using (var layout = WatermarkLayout.Create(renderSize, outputSize, settings))
            {
                if (layout == null)
                    return layers;

                Rectangle band = layout.GetMaskBounds(renderSize);
                if (band.Width <= 0 || band.Height <= 0)
                    return layers;

                layers.Add(new RustImageLayer(band, RasterizeText(settings.Watermark, layout, layout.Shadow, band),
                    Color.Black, layout.ShadowAlpha));
                layers.Add(new RustImageLayer(band, RasterizeText(settings.Watermark, layout, layout.Area, band),
                    Color.White, layout.Alpha));
            }
            return layers;
        }

        private static unsafe byte[] RasterizeText(string text, WatermarkLayout layout, RectangleF rectangle, Rectangle band)
        {
            using (var mask = new Bitmap(band.Width, band.Height, PixelFormat.Format32bppArgb))
            {
                using (var graphics = Graphics.FromImage(mask))
                using (var brush = new SolidBrush(Color.Black))
                {
                    graphics.Clear(Color.Transparent);
                    // Same quality settings as the GDI+ path, so glyph coverage matches.
                    graphics.InterpolationMode = InterpolationMode.HighQualityBicubic;
                    graphics.PixelOffsetMode = PixelOffsetMode.HighQuality;
                    graphics.CompositingQuality = CompositingQuality.HighQuality;
                    graphics.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                    // Integer translation keeps grid fitting identical to drawing on the full picture.
                    graphics.TranslateTransform(-band.X, -band.Y);
                    graphics.DrawString(text, layout.Font, brush, rectangle, layout.Format);
                }

                var coverage = new byte[band.Width * band.Height];
                BitmapData pixels = mask.LockBits(new Rectangle(0, 0, band.Width, band.Height), ImageLockMode.ReadOnly,
                    PixelFormat.Format32bppArgb);
                try
                {
                    for (int y = 0; y < band.Height; y++)
                    {
                        byte* row = (byte*)pixels.Scan0 + (long)y * pixels.Stride;
                        int offset = y * band.Width;
                        for (int x = 0; x < band.Width; x++)
                            coverage[offset + x] = row[x * 4 + 3];
                    }
                }
                finally
                {
                    mask.UnlockBits(pixels);
                }
                return coverage;
            }
        }

        /// <summary>Font, alignment and rectangles of the watermark, shared by both pipelines.</summary>
        private sealed class WatermarkLayout : IDisposable
        {
            private WatermarkLayout(Font font, StringFormat format, RectangleF area, RectangleF shadow, int alpha, string text)
            {
                Font = font;
                Format = format;
                Area = area;
                Shadow = shadow;
                Alpha = alpha;
                Text = text;
            }

            internal Font Font { get; }
            internal StringFormat Format { get; }
            internal RectangleF Area { get; }
            internal RectangleF Shadow { get; }
            internal int Alpha { get; }
            internal int ShadowAlpha => Alpha * 3 / 4;
            private string Text { get; }

            internal static WatermarkLayout Create(Size renderSize, Size outputSize, PictureStudioSettings settings)
            {
                if (String.IsNullOrWhiteSpace(settings.Watermark) || settings.Opacity == 0)
                    return null;

                float scale = Math.Min((float)renderSize.Width / outputSize.Width,
                    (float)renderSize.Height / outputSize.Height);
                float inset = Math.Min(16f * scale, Math.Min(renderSize.Width, renderSize.Height) * 0.04f);
                var area = new RectangleF(inset, inset, renderSize.Width - 2 * inset, renderSize.Height - 2 * inset);
                var position = settings.Position;
                bool right = position == PictureStudioPosition.BottomRight || position == PictureStudioPosition.TopRight;
                bool top = position == PictureStudioPosition.TopLeft || position == PictureStudioPosition.TopRight;
                int alpha = (int)Math.Round(settings.Opacity * 255 / 100d);
                string fontName = String.IsNullOrWhiteSpace(settings.FontName) ? SystemFonts.MessageBoxFont.Name : settings.FontName;
                var font = new Font(fontName, Math.Max(1f, settings.FontSize * scale), FontStyle.Regular, GraphicsUnit.Pixel);
                var format = new StringFormat(StringFormatFlags.NoWrap);
                format.Alignment = position == PictureStudioPosition.Center ? StringAlignment.Center :
                    right ? StringAlignment.Far : StringAlignment.Near;
                format.LineAlignment = position == PictureStudioPosition.Center ? StringAlignment.Center :
                    top ? StringAlignment.Near : StringAlignment.Far;
                format.Trimming = StringTrimming.EllipsisCharacter;

                RectangleF shadow = area;
                shadow.Offset(1.5f * scale, 1.5f * scale);
                return new WatermarkLayout(font, format, area, shadow, alpha, settings.Watermark);
            }

            /// <summary>
            /// The band of the picture the text and its shadow can touch. DrawString clips to its layout
            /// rectangle, so the horizontal extent is the layout width; the vertical extent is the measured
            /// text height placed by the line alignment, with a margin for antialiasing.
            /// </summary>
            internal Rectangle GetMaskBounds(Size renderSize)
            {
                SizeF measured;
                using (var scratch = new Bitmap(1, 1, PixelFormat.Format32bppArgb))
                using (var graphics = Graphics.FromImage(scratch))
                {
                    graphics.TextRenderingHint = TextRenderingHint.AntiAliasGridFit;
                    measured = graphics.MeasureString(Text, Font, new SizeF(Area.Width, Single.MaxValue), Format);
                }

                float height = Math.Min(Area.Height, measured.Height);
                float y = Format.LineAlignment == StringAlignment.Near ? Area.Top :
                    Format.LineAlignment == StringAlignment.Far ? Area.Bottom - height : Area.Top + (Area.Height - height) / 2;
                float margin = Font.Size * 0.25f + 3;
                var text = RectangleF.FromLTRB(Area.Left, y - margin, Area.Right, y + height + margin);
                var reach = RectangleF.Union(Area, Shadow);
                text = RectangleF.Union(text, new RectangleF(text.X + Shadow.X - Area.X, text.Y + Shadow.Y - Area.Y,
                    text.Width, text.Height));
                text.Intersect(RectangleF.Inflate(reach, 2, 2));

                var band = Rectangle.FromLTRB((int)Math.Floor(text.Left), (int)Math.Floor(text.Top),
                    (int)Math.Ceiling(text.Right), (int)Math.Ceiling(text.Bottom));
                band.Intersect(new Rectangle(Point.Empty, renderSize));
                return band;
            }

            public void Dispose()
            {
                Font.Dispose();
                Format.Dispose();
            }
        }

        internal static string OutputStem(string sourcePath, string pattern, int index)
        {
            string stem = pattern.Replace("{index}", index.ToString("D3", CultureInfo.InvariantCulture))
                .Replace("{name}", Path.GetFileNameWithoutExtension(sourcePath));
            var safe = new string(stem.Select(character =>
                Array.IndexOf(InvalidNameCharacters, character) >= 0 ? '_' : character).ToArray());
            if (safe.Length > 80)
            {
                int length = Char.IsHighSurrogate(safe[79]) ? 79 : 80;
                safe = safe.Substring(0, length);
            }
            safe = safe.Trim().TrimEnd('.', ' ');
            if (safe.Length == 0)
                return "image";
            return IsDeviceName(safe.Split('.')[0].TrimEnd()) ? "_" + safe : safe;
        }

        private static bool IsDeviceName(string name)
        {
            name = name.ToUpperInvariant();
            if (name == "CON" || name == "PRN" || name == "AUX" || name == "NUL" ||
                name == "CONIN$" || name == "CONOUT$")
                return true;
            return name.Length == 4 && (name.StartsWith("COM", StringComparison.Ordinal) ||
                name.StartsWith("LPT", StringComparison.Ordinal)) && "123456789¹²³".Contains(name[3]);
        }

        internal static void Save(Bitmap image, string path, PictureStudioSettings settings)
        {
            if (settings.Format == PictureStudioFormat.Webp)
            {
                WebpEncoder.Save(image, path, settings.Quality);
                return;
            }

            using (var stream = File.Open(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                if (settings.Format == PictureStudioFormat.Png)
                {
                    image.Save(stream, ImageFormat.Png);
                    return;
                }

                var encoder = ImageCodecInfo.GetImageEncoders().First(codec => codec.FormatID == ImageFormat.Jpeg.Guid);
                using (var parameters = new EncoderParameters(1))
                {
                    parameters.Param[0] = new EncoderParameter(Encoder.Quality, (long)settings.Quality);
                    image.Save(stream, encoder, parameters);
                }
            }
        }
    }

    internal sealed class PictureStudioBatch : IDisposable
    {
        private readonly object _gate = new object();
        private string _root;
        private int _clipboardSequence;
        private bool _disposed;

        internal string AddClipboardImage(Image source)
        {
            PictureStudioImageSource.CheckDimensions(source.Width, source.Height);
            lock (_gate)
            {
                string path = Path.Combine(GetRoot(), "Clipboard-" + (++_clipboardSequence) + ".png");
                using (var copy = new Bitmap(source.Width, source.Height, PixelFormat.Format32bppArgb))
                {
                    using (var graphics = Graphics.FromImage(copy))
                    {
                        graphics.CompositingMode = CompositingMode.SourceCopy;
                        graphics.DrawImage(source, new Rectangle(Point.Empty, source.Size), 0, 0,
                            source.Width, source.Height, GraphicsUnit.Pixel);
                    }
                    copy.Save(path, ImageFormat.Png);
                }
                return path;
            }
        }

        internal string[] Process(string[] sources, PictureStudioSettings settings, CancellationToken cancellation,
            Action<int> reportProgress = null)
        {
            if (!settings.IsValid())
                throw new ArgumentException("Invalid Picture Studio settings.", nameof(settings));
            if (settings.Format == PictureStudioFormat.Webp && !PictureStudioProcessor.CanEncodeWebp)
                throw new NotSupportedException("The WebP encoder is unavailable.");

            lock (_gate)
            {
                string folder = Directory.CreateDirectory(Path.Combine(GetRoot(), Guid.NewGuid().ToString("N"))).FullName;
                bool completed = false;
                try
                {
                    var results = new string[sources.Length];
                    string extension = settings.Format == PictureStudioFormat.Png ? ".png" :
                        settings.Format == PictureStudioFormat.Jpeg ? ".jpg" : ".webp";
                    for (int index = 0; index < sources.Length; index++)
                    {
                        cancellation.ThrowIfCancellationRequested();
                        string source = sources[index];
                        try
                        {
                            string path = GetUniquePath(folder, PictureStudioProcessor.OutputStem(
                                source, settings.NamePattern, index + 1), extension);
                            PictureStudioProcessor.Export(source, path, settings);
                            results[index] = path;
                        }
                        catch (Exception error) when (PictureStudioProcessor.IsImageError(error))
                        {
                            throw new PictureStudioImageException(Path.GetFileName(source), error);
                        }
                        reportProgress?.Invoke(index + 1);
                    }

                    cancellation.ThrowIfCancellationRequested();
                    completed = true;
                    return results;
                }
                finally
                {
                    if (!completed)
                        DeleteFolder(folder);
                }
            }
        }

        private string GetRoot()
        {
            if (_disposed)
                throw new ObjectDisposedException(nameof(PictureStudioBatch));
            if (_root == null)
                _root = Directory.CreateDirectory(Path.Combine(Path.GetTempPath(),
                    "OpenLiveWriter-PictureStudio-" + Guid.NewGuid().ToString("N"))).FullName;
            return _root;
        }

        private static string GetUniquePath(string folder, string stem, string extension)
        {
            string path = Path.Combine(folder, stem + extension);
            for (int suffix = 2; File.Exists(path); suffix++)
                path = Path.Combine(folder, stem + "-" + suffix.ToString(CultureInfo.InvariantCulture) + extension);
            return path;
        }

        public void Dispose()
        {
            lock (_gate)
            {
                if (_disposed)
                    return;
                _disposed = true;
                if (_root != null)
                    DeleteFolder(_root);
            }
        }

        private static void DeleteFolder(string folder)
        {
            try
            {
                Directory.Delete(folder, true);
            }
            catch (Exception error) when (error is IOException || error is UnauthorizedAccessException)
            {
                Trace.WriteLine(error);
            }
        }
    }

    internal sealed class PictureStudioImageException : Exception
    {
        internal PictureStudioImageException(string fileName, Exception innerException)
            : base(fileName, innerException)
        {
            FileName = fileName;
        }

        internal string FileName { get; }
    }
}
