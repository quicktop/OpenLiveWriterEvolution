// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

using System;
using System.Diagnostics;
using System.Text.RegularExpressions;

namespace OpenLiveWriter.PostEditor
{
    internal enum StudioApplyDecision
    {
        NotReady,
        Conflict,
        Unchanged,
        Rejected,
        Apply
    }

    // Pure rules for exchanging post HTML with Source Studio. Kept free of UI state so it can be tested.
    internal static class StudioBridge
    {
        private static readonly Regex Comments = new Regex("<!--.*?-->", RegexOptions.Singleline | RegexOptions.CultureInvariant);
        private static readonly Regex DocumentFrame = new Regex(@"<!doctype\b|<\s*/?\s*(?:html|head|body|frameset)(?=[\s/>])",
            RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);

        // Line breaks may be respelled by a text control; anything else counts as a change.
        internal static bool SameSource(string a, string b)
        {
            if (a == null || b == null)
                return false;
            return String.Equals(NormalizeLineBreaks(a), NormalizeLineBreaks(b), StringComparison.Ordinal);
        }

        internal static string NormalizeLineBreaks(string html)
        {
            return html == null ? null : html.Replace("\r\n", "\n").Replace('\r', '\n');
        }

        // Rejects results that bring in a document or preview frame the post did not already contain.
        internal static bool IntroducesDocumentFrame(string expectedHtml, string resultHtml)
        {
            return CountFrameTags(resultHtml) > CountFrameTags(expectedHtml);
        }

        private static int CountFrameTags(string html)
        {
            if (String.IsNullOrEmpty(html))
                return 0;
            return DocumentFrame.Matches(Comments.Replace(html, String.Empty)).Count;
        }

        internal static StudioApplyDecision Decide(string currentHtml, string expectedHtml, string resultHtml)
        {
            if (currentHtml == null || expectedHtml == null || resultHtml == null)
                return StudioApplyDecision.NotReady;
            if (!SameSource(currentHtml, expectedHtml))
                return StudioApplyDecision.Conflict;
            if (String.Equals(resultHtml, expectedHtml, StringComparison.Ordinal))
                return StudioApplyDecision.Unchanged;
            if (IntroducesDocumentFrame(expectedHtml, resultHtml))
                return StudioApplyDecision.Rejected;
            return StudioApplyDecision.Apply;
        }

        // The source view keeps the text exactly; without it, never load HTML into preview or plain text.
        internal static EditingMode TargetMode(EditingMode current, bool sourceEditorAvailable)
        {
            if (sourceEditorAvailable)
                return EditingMode.Source;
            if (current == EditingMode.Preview || current == EditingMode.PlainText)
                return EditingMode.Wysiwyg;
            return current;
        }
    }

    internal partial class ContentEditor
    {
        /// <summary>
        /// Returns the post body as the source view would show it (smart content in editor form,
        /// the more break intact, no preview template or plugin headers/footers), or null when the
        /// editor cannot report its contents reliably yet.
        /// </summary>
        internal string ReadStudioHtml()
        {
            if (!IsStudioExchangeReady())
                return null;

            try
            {
                return SmartContentWorker.PerformOperation(Body, GetStructuredEditorHtml, true, this, true) ?? String.Empty;
            }
            catch (Exception ex)
            {
                Trace.WriteLine("Source Studio could not read the post body: " + ex);
                return null;
            }
        }

        /// <summary>
        /// Replaces the post body with resultHtml only if the body still equals expectedHtml.
        /// The change is made in the source view so the text is kept as written; the title is kept
        /// and the post is marked dirty. Returns false when nothing was applied.
        /// </summary>
        internal bool ApplyStudioHtml(string expectedHtml, string resultHtml)
        {
            StudioApplyDecision decision = StudioBridge.Decide(ReadStudioHtml(), expectedHtml, resultHtml);
            if (decision == StudioApplyDecision.Unchanged)
                return true;
            if (decision != StudioApplyDecision.Apply)
                return false;

            try
            {
                string title = _currentEditor.GetEditedTitleHtml();
                EditingMode target = StudioBridge.TargetMode(CurrentEditingMode, _codeHtmlContentEditor != null);
                if (CurrentEditingMode != target)
                {
                    // The switch carries the current title, body and dirty state to the new view.
                    if (target == EditingMode.Source)
                        ChangeToCodeMode();
                    else
                        ChangeToWysiwygMode();
                }

                if (CurrentEditingMode != target || _currentEditor == null || IsEditorLoadSuppressed || _currentEditorAccount == null)
                    return false;

                LoadEditorHtml(title, resultHtml, _currentEditorAccount.HomepageBaseUrl, true);
                _currentEditor.IsDirty = true;
                editor_IsDirtyEvent(this, EventArgs.Empty);
                return true;
            }
            catch (Exception ex)
            {
                Trace.WriteLine("Source Studio could not apply the post body: " + ex);
                return false;
            }
        }

        private bool IsStudioExchangeReady()
        {
            if (_disposed || _currentEditor == null || _currentEditorAccount == null || _editingContext == null || IsEditorLoadSuppressed)
                return false;

            // MSHTML (WYSIWYG, plain text or preview fallback) has no body until its document is ready.
            // WebView2 surfaces keep a managed snapshot, which is valid before the page is ready.
            if (_currentEditor == _normalHtmlContentEditor && !_normalHtmlContentEditor.DocumentIsReady)
                return false;

            return true;
        }
    }
}
