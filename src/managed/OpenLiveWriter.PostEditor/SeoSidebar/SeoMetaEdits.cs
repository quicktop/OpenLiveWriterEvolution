// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.IO;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.PostEditor
{
    internal sealed class SeoMetaEdits
    {
        private readonly BlogPost _post;
        private readonly Action _markDirty;

        internal SeoMetaEdits(BlogPost post, Action markDirty)
        {
            _post = post;
            _markDirty = markDirty;
        }

        internal JToken Value(SeoMetaField field, out bool pending)
        {
            var changes = ReadObject(_post.RestMetaChangesJson);
            JToken value;
            pending = changes.TryGetValue(field.Key, out value);
            return pending ? value : ReadObject(_post.RestMetaJson)[field.Key];
        }

        internal void ValidateStoredData()
        {
            ReadObject(_post.RestMetaJson);
            ReadObject(_post.RestMetaChangesJson);
        }

        internal bool TrySetValue(SeoMetaField field, string input)
        {
            JToken value;
            if (!field.TryParse(input, out value))
                return false;

            Save(field, value);
            return true;
        }

        internal void Restore(SeoMetaField field)
        {
            Save(field, null);
        }

        private void Save(SeoMetaField field, JToken value)
        {
            var original = ReadObject(_post.RestMetaJson);
            var changes = ReadObject(_post.RestMetaChangesJson);
            if (value == null || SeoMetaField.ValuesEqual(value, original[field.Key]))
            {
                if (!changes.Remove(field.Key))
                    return;
            }
            else
            {
                if (SeoMetaField.ValuesEqual(value, changes[field.Key]))
                    return;

                changes[field.Key] = value;
            }

            _post.RestMetaChangesJson = changes.ToString(Formatting.None);
            _markDirty?.Invoke();
        }

        internal static JObject ReadObject(string json)
        {
            if (string.IsNullOrWhiteSpace(json))
                return new JObject();

            using (var reader = new JsonTextReader(new StringReader(json)))
            {
                reader.DateParseHandling = DateParseHandling.None;
                reader.MaxDepth = 64;
                var result = JObject.Load(reader, new JsonLoadSettings
                {
                    DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error
                });
                if (reader.Read())
                    throw new JsonReaderException("Unexpected data after the meta object.");

                return result;
            }
        }
    }
}
