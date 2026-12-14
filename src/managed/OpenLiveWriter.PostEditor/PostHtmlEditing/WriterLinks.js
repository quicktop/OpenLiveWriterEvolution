    (() => {
        const allowedSchemes = new Set(['http:', 'https:', 'ftp:', 'mailto:', 'tel:', 'file:']);

        function isSafeLink(href) {
            if (typeof href !== 'string' || !href.trim() || /[\u0000-\u001f\u007f-\u009f\\]/.test(href)) return false;
            try {
                const url = new URL(href, 'https://example.invalid/');
                return allowedSchemes.has(url.protocol) && (url.protocol !== 'file:' || /^file:/i.test(href.trim()));
            } catch {
                return false;
            }
        }

        function editableRange() {
            const selection = getSelection();
            const range = selection.rangeCount && selection.getRangeAt(0);
            return range && root.contains(range.commonAncestorContainer) ? range.cloneRange() : null;
        }

        function linkForNode(node) {
            const element = node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
            const anchor = element?.closest('a[href]');
            return anchor && root.contains(anchor) ? anchor : null;
        }

        function rangeLinks(range) {
            const enclosing = linkForNode(range.commonAncestorContainer);
            if (enclosing) return [enclosing];
            if (range.collapsed) return [];
            return Array.from(root.querySelectorAll('a[href]')).filter(anchor => range.intersectsNode(anchor));
        }

        function selectRange(range) {
            const selection = getSelection();
            selection.removeAllRanges();
            selection.addRange(range);
        }

        function trimTextRange(range) {
            const node = range.startContainer;
            if (node !== range.endContainer || node.nodeType !== Node.TEXT_NODE) return;
            const content = range.toString();
            if (!content.trim()) return;
            range.setStart(node, range.startOffset + content.length - content.trimStart().length);
            range.setEnd(node, range.endOffset - (content.length - content.trimEnd().length));
        }

        function expandToLink(range, anchor) {
            const linkRange = document.createRange();
            linkRange.selectNode(anchor);
            if (range.compareBoundaryPoints(Range.START_TO_START, linkRange) > 0) range.setStartBefore(anchor);
            if (range.compareBoundaryPoints(Range.END_TO_END, linkRange) < 0) range.setEndAfter(anchor);
        }

        function setLink({ href, text, title, rel, newWindow }) {
            if (!isSafeLink(href)) return;
            const range = editableRange();
            if (!range) return;
            trimTextRange(range);

            const links = rangeLinks(range);
            if (links.length > 1) return;
            const existing = links[0];
            if (existing) expandToLink(range, existing);

            const contents = range.cloneContents();
            const selectedText = range.toString();
            const images = contents.querySelectorAll('img');
            if (images.length > 1 || (images.length && selectedText.trim())) return;

            // Copy the existing attributes and selected formatting before replacing the range as one undoable edit.
            const link = existing ? existing.cloneNode(false) : document.createElement('a');
            if (images.length || (!range.collapsed && (text == null || text.trim() === selectedText.trim()))) {
                for (const nested of contents.querySelectorAll('a')) nested.replaceWith(...nested.childNodes);
                link.appendChild(contents);
            } else {
                link.textContent = text || href;
            }

            link.setAttribute('href', href);
            if (title) link.setAttribute('title', title); else link.removeAttribute('title');
            if (rel) link.setAttribute('rel', rel); else link.removeAttribute('rel');
            if (newWindow) link.setAttribute('target', '_blank'); else link.removeAttribute('target');

            hide();
            selectRange(range);
            document.execCommand('insertHTML', false, link.outerHTML);
        }

        function removeLink() {
            const range = editableRange();
            if (!range) return;
            const links = rangeLinks(range);
            if (!links.length) return;
            hide();
            if (links.length > 1) {
                document.execCommand('unlink');
                return;
            }

            const anchor = links[0];
            range.selectNode(anchor);
            selectRange(range);
            if (anchor.hasChildNodes()) document.execCommand('insertHTML', false, anchor.innerHTML);
            else document.execCommand('delete');
        }

        root.writerFind = request => {
            if (request.generation !== generation || typeof request.text !== 'string' || !request.text.length) return false;
            hide();
            restoreSelection();
            const previous = editableRange();
            const found = window.find(request.text, false, request.backwards, true) && !!editableRange();
            if (found) rememberSelection();
            else if (previous) selectRange(previous);
            refreshFormatting();
            return found;
        };

        registerCommand('link.set', setLink);
        registerCommand('link.remove', removeLink);
    })();
