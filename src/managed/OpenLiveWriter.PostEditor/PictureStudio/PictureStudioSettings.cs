// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Linq;
using Newtonsoft.Json;
using OpenLiveWriter.CoreServices;

namespace OpenLiveWriter.PostEditor
{
    internal enum PictureStudioFormat
    {
        Png,
        Jpeg,
        Webp
    }

    internal enum PictureStudioPosition
    {
        BottomRight,
        BottomLeft,
        TopRight,
        TopLeft,
        Center
    }

    internal sealed class PictureStudioSettings
    {
        internal const int MaximumOutputSide = 4096;
        public int MaxWidth { get; set; } = 1600;
        public int MaxHeight { get; set; } = 1600;
        public PictureStudioFormat Format { get; set; } = PictureStudioFormat.Jpeg;
        public int Quality { get; set; } = 85;
        public string NamePattern { get; set; } = "{name}-edited";
        public string Watermark { get; set; } = String.Empty;
        public string FontName { get; set; } = String.Empty;
        public int FontSize { get; set; } = 32;
        public PictureStudioPosition Position { get; set; } = PictureStudioPosition.BottomRight;
        public int Opacity { get; set; } = 75;

        internal bool IsValid()
        {
            return MaxWidth >= 1 && MaxWidth <= MaximumOutputSide &&
                MaxHeight >= 1 && MaxHeight <= MaximumOutputSide &&
                Enum.IsDefined(typeof(PictureStudioFormat), Format) && Quality >= 1 && Quality <= 100 &&
                NamePattern != null && NamePattern.Trim().Length > 0 && NamePattern.Length <= 120 &&
                Watermark != null && Watermark.Length <= 160 && FontName != null && FontName.Length <= 128 &&
                FontSize >= 6 && FontSize <= 256 && Enum.IsDefined(typeof(PictureStudioPosition), Position) &&
                Opacity >= 0 && Opacity <= 100;
        }
    }

    internal sealed class PictureStudioPreset
    {
        public string Name { get; set; }
        public PictureStudioSettings Settings { get; set; }

        public override string ToString()
        {
            return Name;
        }
    }

    internal static class PictureStudioPresets
    {
        internal const int MaximumCount = 20;

        internal static List<PictureStudioPreset> Load()
        {
            using (var settings = ApplicationEnvironment.UserSettingsRoot?.GetSubSettings("PictureStudio"))
            {
                return Deserialize(settings?.GetString("Presets", String.Empty));
            }
        }

        internal static void Save(List<PictureStudioPreset> presets)
        {
            using (var settings = ApplicationEnvironment.UserSettingsRoot?.GetSubSettings("PictureStudio"))
            {
                if (settings == null)
                    throw new InvalidOperationException("Picture Studio settings are unavailable.");

                settings.SetString("Presets", JsonConvert.SerializeObject(presets));
            }
        }

        internal static List<PictureStudioPreset> Deserialize(string json)
        {
            if (String.IsNullOrEmpty(json) || json.Length > 64000)
                return new List<PictureStudioPreset>();

            try
            {
                var presets = JsonConvert.DeserializeObject<List<PictureStudioPreset>>(json,
                    new JsonSerializerSettings
                    {
                        TypeNameHandling = TypeNameHandling.None,
                        MaxDepth = 8,
                        Error = (sender, args) => args.ErrorContext.Handled = true
                    });
                return (presets ?? new List<PictureStudioPreset>())
                    .Where(preset => preset != null && !String.IsNullOrWhiteSpace(preset.Name) &&
                        preset.Name.Length <= 48 && preset.Settings != null && preset.Settings.IsValid())
                    .GroupBy(preset => preset.Name, StringComparer.CurrentCultureIgnoreCase)
                    .Select(group => group.First())
                    .Take(MaximumCount)
                    .ToList();
            }
            catch (JsonException)
            {
                return new List<PictureStudioPreset>();
            }
        }
    }
}
