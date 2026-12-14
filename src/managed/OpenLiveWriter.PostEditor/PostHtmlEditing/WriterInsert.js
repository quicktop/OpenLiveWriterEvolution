    const insertToken = Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16)).join('-');
    const insertControlMarker = 'data-writer-insert-' + insertToken;
    const insertMoreMarker = 'data-writer-more-' + insertToken;
    const insertCaretPrefix = 'writer-insert-' + insertToken + ':';
    let insertSequence = 0;

    function findInsertComment(container, predicate) {
        const walker = document.createTreeWalker(container, NodeFilter.SHOW_COMMENT);
        while (walker.nextNode()) {
            if (predicate(walker.currentNode.data)) return walker.currentNode;
        }
        return null;
    }

    function hasInsertMarkers() {
        return insertSequence > 0 && (!!root.querySelector('[' + insertMoreMarker + '],[' + insertControlMarker + ']') ||
            !!findInsertComment(root, text => text.startsWith(insertCaretPrefix)));
    }

    function cleanInsertDom(copy, selectionOnly = false) {
        let restructured = false;
        let caret;
        while ((caret = findInsertComment(copy, text => text.startsWith(insertCaretPrefix)))) {
            caret.remove();
            restructured = true;
        }
        for (const control of copy.querySelectorAll('[' + insertControlMarker + ']'))
            control.removeAttribute(insertControlMarker);
        for (const marker of copy.querySelectorAll('[' + insertMoreMarker + ']')) {
            // Publishing splits the source at this comment, so each side needs balanced markup.
            const listOrTable = marker.closest('table,ol,ul');
            if (!selectionOnly && listOrTable && copy.contains(listOrTable)) {
                listOrTable.after(marker);
                restructured = true;
            }
            while (!selectionOnly && marker.parentNode !== copy) {
                restructured = true;
                const parent = marker.parentNode;
                const tail = parent.cloneNode(false);
                tail.removeAttribute('id');
                while (marker.nextSibling) tail.append(marker.nextSibling);
                parent.after(marker);
                if (tail.hasChildNodes()) marker.after(tail);
                if (!parent.hasChildNodes()) parent.remove();
            }
            marker.replaceWith(document.createComment(marker.getAttribute(insertMoreMarker) || 'more'));
        }
        return restructured;
    }

    function createInsertMoreMarker() {
        const marker = document.createElement('hr');
        marker.setAttribute(insertMoreMarker, '');
        marker.style.cssText = 'border:0;border-top:2px dashed currentColor';
        return marker;
    }

    function showInsertMoreMarkers() {
        for (const child of Array.from(root.childNodes)) {
            if (child.nodeType !== Node.COMMENT_NODE || !/^more(\s|$)/.test(child.data)) continue;
            const marker = createInsertMoreMarker();
            marker.setAttribute(insertMoreMarker, child.data);
            child.replaceWith(marker);
            insertSequence++;
        }
    }

    function setInsertSelection(range) {
        const selection = getSelection();
        selection.removeAllRanges();
        selection.addRange(range);
    }

    function insertBodyEdge(atStart) {
        const range = document.createRange();
        range.selectNodeContents(root);
        range.collapse(atStart);
        return range;
    }

    function insertHtmlFragment(options) {
        const selection = getSelection();
        let target;
        if (options.atStart || options.atEnd) target = insertBodyEdge(!!options.atStart);
        else if (selection.rangeCount && root.contains(selection.getRangeAt(0).commonAncestorContainer))
            target = selection.getRangeAt(0).cloneRange();
        else target = insertBodyEdge(false);

        hide();
        setInsertSelection(target);
        if (!options.html) {
            if (!target.collapsed) document.execCommand('delete');
            return;
        }

        const fragment = document.createElement('template');
        fragment.innerHTML = options.html;
        const next = ++insertSequence;
        const caretText = insertCaretPrefix + next;
        const caret = document.createComment(caretText);
        if (options.after) fragment.content.append(caret);
        else fragment.content.prepend(caret);

        const controlSelector = options.firstCell ? 'table' : options.selectControl ?
            'img,table,hr,input,iframe,object,embed,button,select,textarea,video,audio' : null;
        const control = controlSelector && fragment.content.querySelector(controlSelector);
        if (control) control.setAttribute(insertControlMarker, next);

        // Blink keeps the replacement and the original selection together in its undo history.
        const originalStart = target.cloneRange();
        originalStart.collapse(true);
        if (!document.execCommand('insertHTML', false, fragment.innerHTML)) return;

        const insertedCaret = findInsertComment(root, text => text === caretText);
        const insertedControl = control && root.querySelector('[' + insertControlMarker + '="' + next + '"]');
        const cell = options.firstCell && insertedControl && insertedControl.querySelector('td,th');
        const finalRange = document.createRange();
        if (cell) {
            finalRange.selectNodeContents(cell);
            finalRange.collapse(true);
        } else if (options.selectControl && insertedControl) finalRange.selectNode(insertedControl);
        else if (insertedCaret) {
            finalRange.setStartBefore(insertedCaret);
            finalRange.collapse(true);
        } else if (!options.after && root.contains(originalStart.startContainer)) {
            finalRange.setStart(originalStart.startContainer, originalStart.startOffset);
            finalRange.collapse(true);
        }

        if (insertedCaret) insertedCaret.remove();
        if (insertedControl) insertedControl.removeAttribute(insertControlMarker);
        if (root.contains(finalRange.commonAncestorContainer)) setInsertSelection(finalRange);
    }

    registerCommand('insert.html', insertHtmlFragment);
    registerCommand('insert.caret', atStart => {
        hide();
        setInsertSelection(insertBodyEdge(atStart));
    });
    registerCommand('insert.more', () => {
        if (root.querySelector('[' + insertMoreMarker + ']') || findInsertComment(root, text => /^more(\s|$)/.test(text))) return;
        const selection = getSelection();
        if (selection.rangeCount && root.contains(selection.getRangeAt(0).commonAncestorContainer))
            selection.collapseToStart();
        insertHtmlFragment({ html: createInsertMoreMarker().outerHTML, after: true });
    });
