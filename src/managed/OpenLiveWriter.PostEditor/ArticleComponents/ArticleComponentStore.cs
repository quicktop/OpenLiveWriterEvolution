// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using static OpenLiveWriter.PostEditor.ArticleComponentText;

namespace OpenLiveWriter.PostEditor
{
    internal static class ArticleComponentStore
    {
        private const int MaxTemplates = 128;
        private const int MaxLibraryBytes = 2 * 1024 * 1024;
        private static readonly Encoding Utf8 = new UTF8Encoding(false, true);

        internal static bool IsFileError(Exception error)
        {
            return error is IOException || error is UnauthorizedAccessException || error is InvalidDataException ||
                error is JsonException || error is ArgumentException;
        }

        internal static List<ArticleComponentTemplate> Load(string path)
        {
            try
            {
                return Read(path);
            }
            catch (FileNotFoundException)
            {
                return new List<ArticleComponentTemplate>();
            }
            catch (DirectoryNotFoundException)
            {
                return new List<ArticleComponentTemplate>();
            }
        }

        internal static List<ArticleComponentTemplate> Read(string path)
        {
            using (var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
            using (var stream = new StreamReader(file, Utf8))
            using (var reader = new JsonTextReader(stream) { MaxDepth = 8, DateParseHandling = DateParseHandling.None })
            {
                if (file.Length > MaxLibraryBytes)
                    throw LibraryTooLarge();

                var payload = JObject.Load(reader, new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error });
                if (reader.Read() || payload["version"]?.Type != JTokenType.Integer ||
                    payload["version"].ToString(Formatting.None) != "1" || !(payload["templates"] is JArray templates))
                    throw InvalidJson();
                if (templates.Count > MaxTemplates)
                    throw LibraryTooLarge();

                var result = new List<ArticleComponentTemplate>();
                var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
                foreach (JToken item in templates)
                {
                    if (!(item is JObject template) || template["name"]?.Type != JTokenType.String ||
                        template["html"]?.Type != JTokenType.String)
                        throw InvalidJson();
                    var component = new ArticleComponentTemplate((string)template["name"], (string)template["html"]);
                    if (!names.Add(component.Name))
                        throw new InvalidDataException(Get("Template names must be unique.", "範本名稱不可重複。"));
                    result.Add(component);
                }
                return result;
            }
        }

        internal static void Write(string path, IReadOnlyList<ArticleComponentTemplate> templates)
        {
            if (templates.Count > MaxTemplates)
                throw LibraryTooLarge();
            var names = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            var items = new JArray();
            foreach (ArticleComponentTemplate template in templates)
            {
                if (!names.Add(template.Name))
                    throw new InvalidDataException(Get("Template names must be unique.", "範本名稱不可重複。"));
                items.Add(new JObject { ["name"] = template.Name, ["html"] = template.Html });
            }

            var payload = new JObject { ["version"] = 1, ["templates"] = items };
            string json = payload.ToString(Formatting.Indented);
            if (Utf8.GetByteCount(json) > MaxLibraryBytes)
                throw LibraryTooLarge();

            string destination = Path.GetFullPath(path);
            string directory = Path.GetDirectoryName(destination);
            Directory.CreateDirectory(directory);
            string temporary = Path.Combine(directory, Guid.NewGuid().ToString("N") + ".tmp");
            try
            {
                File.WriteAllText(temporary, json, Utf8);
                if (File.Exists(destination))
                    File.Replace(temporary, destination, null);
                else
                    File.Move(temporary, destination);
            }
            finally
            {
                if (File.Exists(temporary))
                    File.Delete(temporary);
            }
        }

        internal static List<ArticleComponentTemplate> Merge(
            IEnumerable<ArticleComponentTemplate> current, IEnumerable<ArticleComponentTemplate> imported)
        {
            var merged = current.ToList();
            var byName = merged.ToDictionary(item => item.Name, StringComparer.OrdinalIgnoreCase);
            foreach (ArticleComponentTemplate template in imported)
            {
                string name = template.Name;
                int number = 2;
                while (byName.TryGetValue(name, out ArticleComponentTemplate existing) && existing.Html != template.Html)
                {
                    string suffix = " (" + number.ToString(CultureInfo.InvariantCulture) + ")";
                    name = template.Name.Substring(0, Math.Min(template.Name.Length, ArticleComponentTemplate.MaxNameLength - suffix.Length)) + suffix;
                    number++;
                }

                if (byName.ContainsKey(name))
                    continue;
                var added = name == template.Name ? template : new ArticleComponentTemplate(name, template.Html);
                byName.Add(name, added);
                merged.Add(added);
            }
            return merged;
        }

        private static InvalidDataException InvalidJson()
        {
            return new InvalidDataException(Get("Choose a version 1 article component JSON file.", "請選擇第 1 版的文章元件 JSON 檔。"));
        }

        private static InvalidDataException LibraryTooLarge()
        {
            return new InvalidDataException(Get(
                "A component library can contain up to 128 templates and use up to 2 MB.",
                "元件庫最多可有 128 個範本，大小上限為 2 MB。"));
        }
    }
}
