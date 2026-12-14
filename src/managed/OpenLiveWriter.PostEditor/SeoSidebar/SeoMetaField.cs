// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Text.RegularExpressions;
using Newtonsoft.Json;
using Newtonsoft.Json.Linq;

namespace OpenLiveWriter.PostEditor
{
    internal enum SeoFieldRole
    {
        Custom,
        Title,
        Description
    }

    internal sealed class SeoMetaField
    {
        private static readonly string[] TitleKeys =
        {
            "seo_title", "_seo_title", "_yoast_wpseo_title", "yoast_wpseo_title", "rank_math_title",
            "_aioseo_title", "aioseo_title", "_seopress_titles_title", "_aioseop_title", "_genesis_title"
        };

        private static readonly string[] DescriptionKeys =
        {
            "seo_description", "_seo_description", "seo_metadesc", "_yoast_wpseo_metadesc", "yoast_wpseo_metadesc",
            "rank_math_description", "_aioseo_description", "aioseo_description", "_seopress_titles_desc",
            "_aioseop_description", "_genesis_description"
        };

        private static readonly string[] UnsupportedRules = { "format", "allOf", "anyOf", "oneOf", "not", "if", "const" };
        private const NumberStyles DecimalStyles = NumberStyles.Float;
        private static readonly CultureInfo Invariant = CultureInfo.InvariantCulture;

        private readonly JObject _schema;
        private readonly Regex _pattern;

        internal string Key { get; }
        internal string Type { get; }
        internal string Title { get; }
        internal string Description { get; }
        internal SeoFieldRole Role { get; }
        internal bool IsSiteReadOnly { get; }
        internal bool IsReadOnly { get; }

        private SeoMetaField(JProperty property)
        {
            Key = property.Name;
            _schema = property.Value as JObject ?? new JObject();
            Type = StringValue(_schema["type"]);
            Title = StringValue(_schema["title"]);
            Description = StringValue(_schema["description"]);
            IsSiteReadOnly = IsTrue(_schema["readonly"]) || IsTrue(_schema["readOnly"]) ||
                _schema["context"] != null && !(_schema["context"] is JArray context &&
                    context.Any(item => StringValue(item) == "edit"));
            IsReadOnly = IsSiteReadOnly || !HasSupportedSchema();

            if (Type == "string")
            {
                Role = GetRole(Key, Title);
                if (!IsReadOnly && _schema["pattern"] != null)
                {
                    try
                    {
                        _pattern = new Regex((string)_schema["pattern"], RegexOptions.ECMAScript | RegexOptions.CultureInvariant,
                            TimeSpan.FromMilliseconds(100));
                    }
                    catch (ArgumentException)
                    {
                        IsReadOnly = true;
                    }
                }
            }
        }

        internal static IReadOnlyList<SeoMetaField> ReadFields(string json)
        {
            return SeoMetaEdits.ReadObject(json).Properties()
                .Select(property => new SeoMetaField(property))
                .OrderBy(field => field.Role == SeoFieldRole.Custom)
                .ThenBy(field => field.Role)
                .ThenBy(field => field.Key, StringComparer.OrdinalIgnoreCase)
                .ToList();
        }

        internal bool Matches(string search)
        {
            return Contains(Key, search) || Contains(Title, search) || Contains(Description, search);
        }

        internal bool TryParse(string input, out JToken value)
        {
            value = null;
            if (IsReadOnly)
                return false;

            switch (Type)
            {
                case "string":
                    if (!AcceptsText(input))
                        return false;
                    value = new JValue(input);
                    break;
                case "boolean":
                    bool boolean;
                    if (!bool.TryParse(input, out boolean))
                        return false;
                    value = new JValue(boolean);
                    break;
                case "integer":
                    long integer;
                    if (!long.TryParse(input, NumberStyles.Integer, Invariant, out integer))
                        return false;
                    value = new JValue(integer);
                    break;
                case "number":
                    value = ParseNumber(input);
                    if (value == null)
                        return false;
                    break;
            }

            var choices = _schema["enum"] as JArray;
            JToken parsed = value;
            return (choices == null || choices.Any(choice => ValuesEqual(choice, parsed))) &&
                (Type != "number" && Type != "integer" || AcceptsNumber(value));
        }

        internal static bool ValuesEqual(JToken left, JToken right)
        {
            if (left?.Type == JTokenType.Float && right?.Type == JTokenType.Float)
                return (double)left == (double)right;

            if (IsNumber(left) && IsNumber(right) && left.Type != right.Type)
            {
                JToken integer = left.Type == JTokenType.Integer ? left : right;
                double number = (double)(left.Type == JTokenType.Float ? left : right);
                long whole;
                return number >= long.MinValue && number < 9223372036854775808d && Math.Truncate(number) == number &&
                    long.TryParse(integer.ToString(Formatting.None), NumberStyles.Integer, Invariant, out whole) && (long)number == whole;
            }

            return JToken.DeepEquals(left, right);
        }

        internal static string DisplayValue(JToken value)
        {
            if (value == null || value.Type == JTokenType.Null)
                return string.Empty;

            return value.Type == JTokenType.String ? (string)value : value.ToString(Formatting.None);
        }

        internal static int CountCharacters(string text)
        {
            int count = 0;
            for (int index = 0; index < text.Length; index++, count++)
            {
                if (char.IsSurrogatePair(text, index))
                    index++;
            }

            return count;
        }

        private bool HasSupportedSchema()
        {
            if (Type != "string" && Type != "boolean" && Type != "number" && Type != "integer")
                return false;

            if (UnsupportedRules.Any(key => _schema[key] != null) ||
                _schema["enum"] != null && !(_schema["enum"] is JArray) ||
                _schema["readonly"] != null && _schema["readonly"].Type != JTokenType.Boolean ||
                _schema["readOnly"] != null && _schema["readOnly"].Type != JTokenType.Boolean)
                return false;

            if (Type == "string")
                return (_schema["pattern"] == null || _schema["pattern"].Type == JTokenType.String) &&
                    HasValidLength("minLength") && HasValidLength("maxLength");

            if (Type == "number" || Type == "integer")
            {
                decimal multiple;
                return HasValidLimit("minimum", false) && HasValidLimit("maximum", false) &&
                    HasValidLimit("exclusiveMinimum", true) && HasValidLimit("exclusiveMaximum", true) &&
                    (_schema["multipleOf"] == null || TryDecimal(_schema["multipleOf"], out multiple) && multiple > 0);
            }

            return true;
        }

        private bool HasValidLength(string key)
        {
            JToken limit = _schema[key];
            decimal number;
            return limit == null || limit.Type == JTokenType.Integer && TryDecimal(limit, out number) && number >= 0;
        }

        private bool HasValidLimit(string key, bool allowBoolean)
        {
            JToken limit = _schema[key];
            return limit == null || (allowBoolean && limit.Type == JTokenType.Boolean) ||
                (IsNumber(limit) && IsFinite((double)limit));
        }

        private bool AcceptsText(string text)
        {
            int length = CountCharacters(text);
            if (length < ((decimal?)_schema["minLength"] ?? 0) || length > ((decimal?)_schema["maxLength"] ?? int.MaxValue))
                return false;

            try
            {
                return _pattern == null || _pattern.IsMatch(text);
            }
            catch (RegexMatchTimeoutException)
            {
                return false;
            }
        }

        private static JToken ParseNumber(string input)
        {
            long integer;
            if (long.TryParse(input, NumberStyles.Integer, Invariant, out integer))
                return new JValue(integer);

            double number;
            if (!double.TryParse(input, NumberStyles.Float, Invariant, out number) || !IsFinite(number))
                return null;

            return new JValue(number);
        }

        private bool AcceptsNumber(JToken value)
        {
            JToken minimum = _schema["minimum"];
            JToken maximum = _schema["maximum"];
            JToken exclusiveMinimum = _schema["exclusiveMinimum"];
            JToken exclusiveMaximum = _schema["exclusiveMaximum"];
            JToken multiple = _schema["multipleOf"];

            if ((minimum != null && CompareNumbers(value, minimum) < (IsTrue(exclusiveMinimum) ? 1 : 0)) ||
                (maximum != null && CompareNumbers(value, maximum) > (IsTrue(exclusiveMaximum) ? -1 : 0)) ||
                (IsNumber(exclusiveMinimum) && CompareNumbers(value, exclusiveMinimum) <= 0) ||
                (IsNumber(exclusiveMaximum) && CompareNumbers(value, exclusiveMaximum) >= 0))
                return false;

            decimal number;
            return multiple == null || TryDecimal(value, out number) && number % (decimal)multiple == 0;
        }

        private static int CompareNumbers(JToken left, JToken right)
        {
            decimal first;
            decimal second;
            return TryDecimal(left, out first) && TryDecimal(right, out second)
                ? first.CompareTo(second)
                : ((double)left).CompareTo((double)right);
        }

        private static SeoFieldRole GetRole(string key, string title)
        {
            if (TitleKeys.Contains(key, StringComparer.OrdinalIgnoreCase) ||
                string.Equals(title, "SEO title", StringComparison.OrdinalIgnoreCase) || title == "SEO 標題")
                return SeoFieldRole.Title;

            if (DescriptionKeys.Contains(key, StringComparer.OrdinalIgnoreCase) ||
                string.Equals(title, "SEO description", StringComparison.OrdinalIgnoreCase) || title == "SEO 描述")
                return SeoFieldRole.Description;

            return SeoFieldRole.Custom;
        }

        private static bool Contains(string value, string search)
        {
            return value.IndexOf(search, StringComparison.OrdinalIgnoreCase) >= 0;
        }

        private static string StringValue(JToken value)
        {
            return value?.Type == JTokenType.String ? (string)value : string.Empty;
        }

        private static bool IsTrue(JToken value)
        {
            return value?.Type == JTokenType.Boolean && (bool)value;
        }

        private static bool IsNumber(JToken value)
        {
            return value?.Type == JTokenType.Integer || value?.Type == JTokenType.Float;
        }

        private static bool IsFinite(double value)
        {
            return !double.IsInfinity(value) && !double.IsNaN(value);
        }

        private static bool TryDecimal(JToken value, out decimal result)
        {
            result = 0;
            return IsNumber(value) && decimal.TryParse(value.ToString(Formatting.None), DecimalStyles, Invariant, out result) &&
                (value.Type != JTokenType.Float || (double)result == (double)value);
        }
    }
}
