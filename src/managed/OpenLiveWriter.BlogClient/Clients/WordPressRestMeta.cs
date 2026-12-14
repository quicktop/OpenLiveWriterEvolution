// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Globalization;
using System.IO;
using System.Linq;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;
using OpenLiveWriter.Extensibility.BlogClient;

namespace OpenLiveWriter.BlogClient.Clients
{
    public partial class WordPressRestClient
    {
        /// <summary>Returns the scalar meta schema advertised for WordPress REST writes.</summary>
        public string GetWritableMetaSchema(bool isPage)
        {
            return ReadWritableRestMetaSchema(isPage ? "pages?context=edit" : "posts?context=edit").ToString(Formatting.None);
        }

        private JObject ReadWritableRestMetaSchema(string route)
        {
            JObject options = RequireRestObject(RestRequest("OPTIONS", route), route);
            var schema = (options["schema"] as JObject)?["properties"] as JObject;
            var meta = schema?["meta"] as JObject;
            var endpoints = options["endpoints"] as JArray;
            JObject write = endpoints?.OfType<JObject>().FirstOrDefault(endpoint =>
                (endpoint["methods"] as JArray)?.Any(method => method.Type == JTokenType.String && (string)method == "POST") == true);
            var writeMeta = (write?["args"] as JObject)?["meta"] as JObject;
            var fields = meta?["properties"] as JObject;
            var writeFields = writeMeta?["properties"] as JObject;
            var writable = new JObject();
            if (fields == null || writeFields == null || RestMetaType(meta) != "object" || RestMetaType(writeMeta) != "object")
                return writable;

            // OPTIONS advertises the input schema. WordPress still checks per-item capabilities on POST.
            foreach (JProperty field in fields.Properties())
            {
                string type = RestMetaType(field.Value as JObject);
                if ((type == "string" || type == "boolean" || type == "integer" || type == "number") &&
                    type == RestMetaType(writeFields[field.Name] as JObject))
                    writable.Add(field.Name, field.Value.DeepClone());
            }
            return writable;
        }

        private static string RestMetaType(JObject schema)
        {
            if (schema?["type"]?.Type != JTokenType.String ||
                RestMetaFlag(schema["readonly"]) || RestMetaFlag(schema["readOnly"]))
                return null;
            JToken context = schema["context"];
            if (context != null && (!(context is JArray) ||
                !context.Any(value => value.Type == JTokenType.String && (string)value == "edit")))
                return null;
            return (string)schema["type"];
        }

        private static bool RestMetaFlag(JToken flag)
        {
            return flag != null && (flag.Type != JTokenType.Boolean || (bool)flag);
        }

        private JObject PrepareRestMetaChanges(BlogPost post, string route, bool isUpdate, out JObject baseline)
        {
            baseline = null;
            JObject changes = ParseRestMetaObject(post.RestMetaChangesJson);
            if (changes == null || !changes.HasValues)
                return null;

            if (isUpdate)
                baseline = ParseRestMetaObject(post.RestMetaJson);

            foreach (JProperty change in changes.Properties().ToArray())
            {
                if (!IsRestMetaScalar(change.Value))
                    throw RestWriteError("WordPress custom field changes must be strings, booleans, integers or finite numbers.");
                if (RestMetaValuesEqual(change.Value, baseline?[change.Name]))
                    change.Remove();
            }
            if (!changes.HasValues)
                return null;
            if (isUpdate && baseline == null)
                throw RestWriteError("Reopen the item from WordPress before editing custom fields. The original custom fields are unavailable.");

            JObject schema = ReadWritableRestMetaSchema(route);
            foreach (JProperty change in changes.Properties())
            {
                string type = RestMetaType(schema[change.Name] as JObject);
                if (type == null)
                    throw RestWriteError("WordPress does not advertise this custom field as writable: " + change.Name);
                if (!RestMetaMatchesType(change.Value, type))
                    throw RestWriteError("The WordPress custom field requires a JSON " + type + ": " + change.Name);
            }
            return changes;
        }

        private static JObject ParseRestMetaObject(string json)
        {
            if (string.IsNullOrWhiteSpace(json))
                return null;

            try
            {
                using (var source = new StringReader(json))
                using (var reader = new JsonTextReader(source) { DateParseHandling = DateParseHandling.None, MaxDepth = 64 })
                {
                    var settings = new JsonLoadSettings { DuplicatePropertyNameHandling = DuplicatePropertyNameHandling.Error };
                    JObject value = JObject.Load(reader, settings);
                    if (!reader.Read())
                        return value;
                }
            }
            catch (JsonException) { }

            throw RestWriteError("The WordPress custom fields must be a valid JSON object with unique field names.");
        }

        private static bool IsRestMetaScalar(JToken value)
        {
            return value.Type == JTokenType.String || value.Type == JTokenType.Boolean ||
                RestMetaMatchesType(value, "number");
        }

        private static bool RestMetaMatchesType(JToken value, string type)
        {
            switch (type)
            {
                case "string": return value.Type == JTokenType.String;
                case "boolean": return value.Type == JTokenType.Boolean;
                case "integer": return value.Type == JTokenType.Integer && ((JValue)value).Value is long;
                case "number":
                    return RestMetaMatchesType(value, "integer") || (value.Type == JTokenType.Float &&
                        !double.IsNaN((double)value) && !double.IsInfinity((double)value));
                default: return false;
            }
        }

        private static bool RestMetaValuesEqual(JToken left, JToken right)
        {
            if (left?.Type != JTokenType.Float && right?.Type != JTokenType.Float)
                return JToken.DeepEquals(left, right);
            if (left?.Type == JTokenType.Float && right?.Type == JTokenType.Float)
                return (double)left == (double)right;

            JToken integer = left?.Type == JTokenType.Float ? right : left;
            if (integer?.Type != JTokenType.Integer)
                return false;
            double number = (double)(left.Type == JTokenType.Float ? left : right);
            // WordPress may drop a decimal point when it encodes a number. Keep large integers exact.
            return number >= long.MinValue && number < 9223372036854775808d && Math.Truncate(number) == number &&
                long.TryParse(integer.ToString(Formatting.None), NumberStyles.Integer, CultureInfo.InvariantCulture, out long whole) &&
                (long)number == whole;
        }

        private static void EnsureRestMetaCurrent(BlogPost post, JObject current, JObject baseline, JObject changes)
        {
            if (changes == null)
                return;

            var remote = current["meta"] as JObject;
            if (remote == null)
                throw RestWriteError("WordPress did not return the current custom fields. Reopen the item before saving.");

            foreach (JProperty change in changes.Properties())
            {
                JToken previous = baseline[change.Name];
                JToken value = remote[change.Name];
                if (!RestMetaValuesEqual(previous, value))
                    throw new WordPressRestConflictException(post.Id);
                if (value is JContainer)
                    throw RestWriteError("The existing WordPress custom field contains a structured value: " + change.Name);
            }
        }

        private static string ReadRestMetaJson(JObject item)
        {
            return (item["meta"] as JObject)?.ToString(Formatting.None);
        }

        private static void ApplyRestConfirmedPostResult(BlogPost post, JObject result, JObject changes, string revision)
        {
            if (changes != null)
            {
                var remote = result["meta"] as JObject;
                if (!IsRestRevision(revision) || remote == null || changes.Properties().Any(change =>
                    !RestMetaValuesEqual(change.Value, remote[change.Name])))
                    throw RestWriteError("WordPress did not confirm the requested custom fields and revision. Reopen the remote item before trying again.");
            }
            string snapshot = ReadRestMetaJson(result);
            ApplyRestPostResult(post, result);
            post.RestMetaJson = snapshot;
            post.RestMetaChangesJson = null;
        }
    }
}
