// Copyright (c) .NET Foundation. All rights reserved.
// Licensed under the MIT license. See LICENSE file in the project root for details.

const reportFormatting = (() => {
    const inlineCommands = ['bold', 'italic', 'underline', 'strikeThrough', 'superscript', 'subscript'];
    const alignmentCommands = { left: 'justifyLeft', center: 'justifyCenter', right: 'justifyRight', justify: 'justifyFull' };
    const heading = /^h[1-6]$/;
    const blocks = 'address,article,aside,blockquote,dd,div,dt,figcaption,figure,footer,h1,h2,h3,h4,h5,h6,header,li,nav,p,pre,section,td,th';
    const pointSizes = [0, 8, 10, 12, 14, 18, 24, 36];
    const sizeKeywords = ['xx-small', 'x-small', 'small', 'medium', 'large', 'x-large', 'xx-large', 'xxx-large'];

    function elementAt(node) {
        return node.nodeType === Node.ELEMENT_NODE ? node : node.parentElement;
    }

    function currentRange() {
        const selection = getSelection();
        if (!root.isContentEditable || !selection.rangeCount) return null;
        const range = selection.getRangeAt(0);
        if (root.contains(range.startContainer) && root.contains(range.endContainer) &&
            elementAt(range.startContainer).isContentEditable && elementAt(range.endContainer).isContentEditable)
            return range;
        return null;
    }

    function selectedNodes(range, includeWhitespace) {
        const ancestor = range.commonAncestorContainer;
        if (range.collapsed) return [ancestor];
        function textSelected(node) {
            const start = node === range.startContainer ? range.startOffset : 0;
            const end = node === range.endContainer ? range.endOffset : node.length;
            return end > start && (includeWhitespace || node.data.slice(start, end).trim());
        }
        if (ancestor.nodeType === Node.TEXT_NODE) return [ancestor];

        const walker = document.createTreeWalker(ancestor, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, node => {
            if (!range.intersectsNode(node)) return NodeFilter.FILTER_REJECT;
            if (node.nodeType === Node.TEXT_NODE)
                return textSelected(node) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP;
            if (!node.isContentEditable) return NodeFilter.FILTER_REJECT;
            if (node.matches(includeWhitespace ? 'img,hr,br' : 'img,hr') ||
                (!node.hasChildNodes() && node.matches(blocks))) return NodeFilter.FILTER_ACCEPT;
            return NodeFilter.FILTER_SKIP;
        });
        const nodes = [];
        while (walker.nextNode()) nodes.push(walker.currentNode);
        return nodes.length ? nodes : [range.startContainer];
    }

    function blockAt(node) {
        const block = elementAt(node).closest(blocks);
        return block && root.contains(block) ? block : root;
    }

    function uniform(items, read, fallback) {
        const first = read(items[0]);
        return items.every(item => read(item) === first) ? first : fallback;
    }

    function argb(css) {
        // Chromium reports sRGB computed colors as rgb() or rgba(). Keep the signed ARGB used by Color.ToArgb().
        const values = /^rgba?\((\d+), (\d+), (\d+)(?:, ([\d.]+))?\)$/.exec(css);
        if (!values) return 0;
        const alpha = values[4] === undefined ? 255 : Math.round(Number(values[4]) * 255);
        return alpha ? (alpha << 24) | (Number(values[1]) << 16) | (Number(values[2]) << 8) | Number(values[3]) : 0;
    }

    function pointsAt(element, computedStyle) {
        const pixels = computedStyle.fontSize;
        for (let node = element; node && node !== root && getComputedStyle(node).fontSize === pixels; node = node.parentElement) {
            const keyword = sizeKeywords.indexOf(node.style.fontSize);
            if (keyword >= 0) return pointSizes[Math.max(1, keyword)];
            if (!node.style.fontSize && node.matches('font[size]') && /^[1-7]$/.test(node.getAttribute('size')))
                return pointSizes[Number(node.getAttribute('size'))];
        }
        return Math.round(parseFloat(pixels) * 75) / 100 || 0;
    }

    function backgroundAt(element) {
        // A table or paragraph background is separate from the text highlight.
        for (let node = element; node && node !== root && !node.matches(blocks); node = node.parentElement) {
            const color = argb(getComputedStyle(node).backgroundColor);
            if (color) return color;
        }
        return 0;
    }

    function firstFontFamily(value) {
        const first = /^\s*(?:"([^"]+)"|'([^']+)'|([^,]+))/.exec(value);
        return first ? (first[1] || first[2] || first[3]).trim() : '';
    }

    function directionAt(block) {
        for (let node = block; node && root.contains(node); node = node.parentElement) {
            if (node.hasAttribute('dir') || node.style.direction) return getComputedStyle(node).direction;
        }
        return null;
    }

    function alignmentAt(block) {
        const style = getComputedStyle(block);
        const start = style.direction === 'rtl' ? 'right' : 'left';
        if (style.textAlign === 'start') return start;
        if (style.textAlign === 'end') return start === 'left' ? 'right' : 'left';
        return style.textAlign.replace('-webkit-', '');
    }

    function selectedHtml(range) {
        const container = document.createElement('div');
        container.append(range.cloneContents());
        for (const img of container.querySelectorAll('img')) {
            const source = urls.get(img.getAttribute('src'));
            if (source) img.setAttribute('src', source);
        }
        cleanInsertDom(container, true);
        return container.innerHTML;
    }

    registerCommand('home.cut', expected => {
        const selection = getSelection();
        if (!selection.rangeCount || selection.isCollapsed ||
            selection.toString() !== expected.text || selectedHtml(selection.getRangeAt(0)) !== expected.html) return;
        hide();
        document.execCommand('delete');
    });

    function readFormatting() {
        const range = currentRange();
        if (!range) return { canFormat: false, hasSelection: false, canUndo: false, canRedo: false, text: '', html: '',
            href: null, linkText: '', linkTitle: null, rel: null, newWindow: false };

        const nodes = selectedNodes(range, false);
        const elements = Array.from(new Set(nodes.map(elementAt)));
        const paragraphs = Array.from(new Set(nodes.map(blockAt)));
        const text = range.collapsed ? '' : getSelection().toString();
        const link = uniform(elements, node => node.closest('a[href]'), null);
        const state = {
            canFormat: document.queryCommandEnabled('bold'),
            hasSelection: !range.collapsed,
            canUndo: document.queryCommandEnabled('undo'),
            canRedo: document.queryCommandEnabled('redo'),
            text,
            html: range.collapsed ? '' : selectedHtml(range),
            href: link?.getAttribute('href') ?? null,
            linkText: link ? link.innerText : text,
            linkTitle: link?.getAttribute('title') ?? null,
            rel: link?.getAttribute('rel') ?? null,
            newWindow: link?.getAttribute('target')?.toLowerCase() === '_blank',
            fontFamily: range.collapsed ? firstFontFamily(document.queryCommandValue('fontName')) :
                uniform(elements, node => firstFontFamily(getComputedStyle(node).fontFamily), ''),
            fontSize: uniform(elements, node => pointsAt(node, getComputedStyle(node)), 0),
            foreColor: range.collapsed ? argb(document.queryCommandValue('foreColor')) :
                uniform(elements, node => argb(getComputedStyle(node).color), 0),
            backColor: uniform(elements, backgroundAt, 0),
            styleName: uniform(paragraphs, block => block === root ? 'p' : block.localName, null),
            alignment: uniform(paragraphs, alignmentAt, null),
            direction: uniform(paragraphs, directionAt, null),
            bulleted: document.queryCommandState('insertUnorderedList'),
            numbered: document.queryCommandState('insertOrderedList'),
            blockquoted: paragraphs.some(block => inside(block, 'blockquote')),
            canIndent: document.queryCommandEnabled('indent') && canIndent(paragraphs),
            canOutdent: paragraphs.some(block => inside(block, 'li,blockquote'))
        };
        // The native editor keeps caret-only font choices in its pending typing style.
        if (pendingSize && range.collapsed && range.startContainer === pendingSize.node &&
            range.startOffset === pendingSize.offset && document.queryCommandValue('fontSize') === String(pendingSize.value))
            state.fontSize = pointSizes[pendingSize.value];
        for (const command of inlineCommands) state[command] = document.queryCommandState(command);
        return state;
    }

    function inside(node, selector) {
        const ancestor = elementAt(node).closest(selector);
        return ancestor && ancestor !== root && root.contains(ancestor) ? ancestor : null;
    }

    function canIndent(paragraphs) {
        return paragraphs.some(block => {
            const item = inside(block, 'li');
            return !item || item.previousElementSibling?.localName === 'li';
        });
    }

    function edit(command, value = null, css = false) {
        if (!currentRange()) return;
        document.execCommand('styleWithCSS', false, css);
        document.execCommand(command, false, value);
    }

    // Retain range boundaries when a block is moved or replaced. The markers are removed before the document is saved.
    function preserveRange(range, action) {
        const start = document.createComment('');
        const end = range.collapsed ? null : document.createComment('');
        const selection = getSelection();
        const backward = !range.collapsed && selection.anchorNode === range.endContainer && selection.anchorOffset === range.endOffset;
        const point = range.cloneRange();
        if (end) {
            point.collapse(false);
            point.insertNode(end);
        }
        point.setStart(range.startContainer, range.startOffset);
        point.collapse(true);
        point.insertNode(start);
        try { action(start); }
        finally {
            point.setStartBefore(start);
            if (end) point.setEndBefore(end);
            else point.collapse(true);
            start.remove();
            end?.remove();
            if (backward) selection.setBaseAndExtent(point.endContainer, point.endOffset, point.startContainer, point.startOffset);
            else {
                selection.removeAllRanges();
                selection.addRange(point);
            }
        }
    }

    function directChild(container, node) {
        while (node.parentNode && node.parentNode !== container) node = node.parentNode;
        return node;
    }

    function lineBlock(node) {
        // Bare text and inline elements have no paragraph to carry direction or indentation.
        const isBoundary = item => item?.nodeType === Node.ELEMENT_NODE &&
            (item.matches('br,hr,ol,ul,table,' + blocks) || getComputedStyle(item).display === 'block');
        const child = directChild(root, node);
        let first = child;
        while (first.previousSibling && !isBoundary(first.previousSibling)) first = first.previousSibling;
        const block = document.createElement('div');
        root.insertBefore(block, first);
        while (block.nextSibling && !isBoundary(block.nextSibling)) block.append(block.nextSibling);
        if (child.nodeName === 'BR' && child.parentNode === root) block.append(child);
        if (!block.textContent && !block.children.length) block.append(document.createElement('br'));
        return block;
    }

    function changeBlocks(change, wrapBareLines = false, movesBlocks = true) {
        const range = currentRange();
        if (!range) return;
        const nodes = selectedNodes(range, true);
        const blocks = new Set(nodes.map(blockAt));
        const bareLines = blocks.delete(root);
        if (!movesBlocks && (!wrapBareLines || !bareLines)) {
            change(Array.from(blocks));
            return;
        }
        if (!wrapBareLines && !blocks.size) return;
        preserveRange(range, start => {
            const selectedBlocks = new Set();
            for (let node of nodes) {
                if (node === root) node = start;
                let block = blockAt(node);
                if (block === root) {
                    if (!wrapBareLines) continue;
                    block = lineBlock(node);
                }
                selectedBlocks.add(block);
            }
            change(Array.from(selectedBlocks));
        });
    }

    function resetAlignment(block) {
        block.removeAttribute('align');
        block.style.removeProperty('text-align');
        if (block.getAttribute('style') === '') block.removeAttribute('style');
    }

    function replaceTag(element, tag) {
        const replacement = document.createElement(tag);
        for (const attribute of element.attributes) replacement.setAttribute(attribute.name, attribute.value);
        while (element.firstChild) replacement.append(element.firstChild);
        element.replaceWith(replacement);
        return replacement;
    }

    function applyBlockStyle(tag) {
        const range = currentRange();
        if (!range) return;
        const selected = Array.from(new Set(selectedNodes(range, true).map(blockAt)));
        const attributes = selected.map(block => Array.from(block.attributes));
        edit('formatBlock', tag);
        const resultRange = currentRange();
        if (!resultRange) return;
        const result = Array.from(new Set(selectedNodes(resultRange, true).map(blockAt)));
        if (result.length !== selected.length) return;
        result.forEach((block, index) => {
            const original = selected[index];
            if (block.localName !== tag || original.isConnected || original === root) return;
            // The native command keeps its undo unit, but loses attributes when changing a tag.
            for (const attribute of attributes[index]) block.setAttribute(attribute.name, attribute.value);
        });
    }

    function splitContainer(container, selected, extract) {
        // Keep unselected runs in copies of the same list or quote. The original ID stays on the first run.
        let remainder = null;
        const children = Array.from(container.childNodes);
        const ordered = container.localName === 'ol';
        const step = container.reversed ? -1 : 1;
        let number = container.hasAttribute('start') ? container.start :
            step === -1 ? container.children.length : 1;
        let start = number;
        let first = true;
        for (const child of children) {
            const item = child.nodeName === 'LI';
            if (ordered && item && child.hasAttribute('value')) number = child.value;
            if (selected.has(child)) {
                if (remainder && ordered) remainder.start = start;
                remainder = null;
                container.before(extract(child));
            } else {
                if (!remainder) {
                    remainder = container.cloneNode(false);
                    if (!first) remainder.removeAttribute('id');
                    first = false;
                    start = number;
                    container.before(remainder);
                }
                remainder.append(child);
            }
            if (ordered && item) number += step;
        }
        if (remainder && ordered) remainder.start = start;
        container.remove();
    }

    function extractQuotes(paragraphs) {
        const quotes = new Map();
        for (const block of paragraphs) {
            const quote = inside(block, 'blockquote');
            if (!quote) continue;
            if (!quotes.has(quote)) quotes.set(quote, new Set());
            const selected = quotes.get(quote);
            if (block === quote) {
                // A quote may contain a bare line instead of paragraphs.
                for (const child of quote.childNodes) selected.add(child);
            } else selected.add(directChild(quote, block));
        }
        for (const [quote, selected] of quotes) {
            if (selected.size === quote.childNodes.length && quote.attributes.length) {
                replaceTag(quote, 'div');
                continue;
            }
            splitContainer(quote, selected, child => child);
        }
    }

    function extractListItems(paragraphs) {
        const lists = new Map();
        for (const block of paragraphs) {
            const item = inside(block, 'li');
            if (!item || !item.parentElement.matches('ol,ul')) continue;
            const list = item.parentElement;
            if (!lists.has(list)) lists.set(list, new Set());
            lists.get(list).add(item);
        }
        for (const [list, items] of Array.from(lists).reverse()) {
            const parent = list.parentElement;
            splitContainer(list, items, item => {
                item.removeAttribute('value');
                resetAlignment(item);
                return replaceTag(item, item.querySelector(blocks + ',ol,ul,table') ? 'div' : 'p');
            });
            if (parent.localName === 'p') replaceTag(parent, 'div');
        }
    }

    function wrapQuotes(paragraphs) {
        for (const block of paragraphs) {
            if (paragraphs.some(parent => parent !== block && parent.contains(block))) continue;
            const quote = document.createElement('blockquote');
            if (block.matches('li,td,th')) {
                // A quote inside a list or table must stay in its list item or cell.
                const firstNestedBlock = Array.from(block.children).find(child => child.matches('ol,ul,table'));
                while (block.firstChild && block.firstChild !== firstNestedBlock) quote.append(block.firstChild);
                block.insertBefore(quote, firstNestedBlock ?? null);
            } else {
                block.before(quote);
                quote.append(block);
            }
        }
    }

    function editList(command) {
        const before = currentRange();
        if (!before) return;
        if (command === 'indent' && !canIndent(selectedNodes(before, true).map(blockAt))) return;
        edit(command);
        const after = currentRange();
        if (!after) return;
        const lists = Array.from(new Set(selectedNodes(after, true).map(node => inside(node, 'ol,ul')).filter(Boolean)));
        const paragraphs = new Set(lists.map(list => list.parentElement).filter(node => node.localName === 'p'));
        const misplaced = lists.filter(list => list.parentElement.matches('ol,ul') && list.previousElementSibling?.localName === 'li');
        if (!paragraphs.size && !misplaced.length) return;
        preserveRange(after, () => {
            for (const paragraph of paragraphs) replaceTag(paragraph, 'div');
            for (const list of misplaced) list.previousElementSibling.append(list);
        });
    }

    let pendingSize;
    for (const command of inlineCommands)
        registerCommand(command, () => edit(command));
    for (const command of ['insertUnorderedList', 'insertOrderedList', 'indent', 'outdent'])
        registerCommand(command, () => editList(command));
    registerCommand('fontName', value => { if (typeof value === 'string' && value.trim()) edit('fontName', value); });
    registerCommand('fontSize', value => {
        const range = currentRange();
        if (!range || !Number.isInteger(value) || value < 1 || value > 7) return;
        edit('fontSize', value);
        const result = currentRange();
        pendingSize = result?.collapsed ? { node: result.startContainer, offset: result.startOffset, value } : null;
    });
    registerCommand('foreColor', value => { if (/^#[0-9a-f]{6}$/i.test(value)) edit('foreColor', value); });
    registerCommand('backColor', value => {
        const range = currentRange();
        if (range && !range.collapsed && (value == null || /^#[0-9a-f]{6}$/i.test(value)))
            edit('hiliteColor', value ?? 'transparent', true);
    });
    registerCommand('alignment', value => {
        if (Object.prototype.hasOwnProperty.call(alignmentCommands, value)) edit(alignmentCommands[value]);
        else if (value === 'none') changeBlocks(paragraphs => paragraphs.forEach(resetAlignment), false, false);
    });
    registerCommand('direction', value => {
        if (value === 'ltr' || value === 'rtl')
            changeBlocks(paragraphs => paragraphs.forEach(block => {
                block.style.removeProperty('direction');
                if (block.getAttribute('style') === '') block.removeAttribute('style');
                block.setAttribute('dir', value);
            }), true, false);
    });
    registerCommand('blockquote', () => {
        const range = currentRange();
        if (!range) return;
        const nodes = selectedNodes(range, true);
        if (nodes.some(node => inside(node, 'blockquote')))
            changeBlocks(extractQuotes);
        else if (nodes.some(node => inside(node, 'li,td,th')))
            changeBlocks(wrapQuotes, true);
        else {
            const existing = new Set(root.querySelectorAll('blockquote'));
            edit('indent');
            for (const quote of root.querySelectorAll('blockquote'))
                if (!existing.has(quote)) quote.removeAttribute('style');
        }
    });
    registerCommand('htmlStyle', value => {
        if (value === 'p' || heading.test(value)) applyBlockStyle(value);
    });
    registerCommand('clearFormatting', () => {
        pendingSize = null;
        edit('removeFormat');
        changeBlocks(paragraphs => {
            paragraphs = paragraphs.map(block => {
                resetAlignment(block);
                return heading.test(block.localName) ? replaceTag(block, 'p') : block;
            });
            extractQuotes(paragraphs);
            extractListItems(paragraphs.filter(block => root.contains(block)));
        });
    });

    let scheduled = false;
    let lastGeneration;
    function report() {
        scheduled = false;
        if (lastGeneration !== generation) pendingSize = null;
        lastGeneration = generation;
        if (generation) sendState(readFormatting());
    }
    function scheduleReport() {
        if (scheduled) return;
        scheduled = true;
        setTimeout(() => { if (scheduled) report(); }, 0);
    }
    document.addEventListener('selectionchange', scheduleReport);
    root.addEventListener('input', () => {
        pendingSize = null;
        scheduleReport();
    });
    return report;
})();

function refreshFormatting() {
    reportFormatting();
}
