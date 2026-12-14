    // This module runs inside the WriterEditor closure. Its parsing document is inert, so
    // verification cannot execute article markup or fetch its resources.
    const fidelityDocument = document.createElement('template').content.ownerDocument;
    const fidelityVoid = new Set('area base br col embed hr img input link meta param source track wbr'.split(' '));
    const fidelityRaw = new Set('iframe noembed noframes noscript script style textarea title xmp'.split(' '));
    const fidelityOptionalEnd = new Set('colgroup dd dt li optgroup option p rp rt tbody td tfoot th thead tr'.split(' '));
    const fidelityClosesParagraph = new Set(
        'address article aside blockquote details dialog div dl fieldset figcaption figure footer form h1 h2 h3 h4 h5 h6 header hgroup hr main menu nav ol p pre search section table ul'.split(' '));
    let fidelity;

    function sourceFidelityRanges(html) {
        const tree = { name: '', children: [] };
        const stack = [tree];
        const startTag = /<([a-z][a-z0-9:._-]*)(?=[\t\n\f\r />])(?:[^"'<>]|"[^"]*"|'[^']*')*>/iy;
        const endTag = /<\/([a-z][a-z0-9:._-]*)[\t\n\f\r ]*>/iy;
        const commentEnd = /--!?>/g;
        let cursor = 0;
        let textStart = 0;
        const current = () => stack[stack.length - 1];
        const close = (end, closeStart = end) => Object.assign(stack.pop(), { end, closeStart });
        const addText = end => {
            if (textStart < end)
                current().children.push({ type: Node.TEXT_NODE, start: textStart, end });
        };

        while ((cursor = html.indexOf('<', cursor)) !== -1) {
            if (html.startsWith('<!' + '--', cursor)) {
                commentEnd.lastIndex = cursor + 4;
                if (!commentEnd.exec(html)) return null;
                addText(cursor);
                current().children.push({ type: Node.COMMENT_NODE, start: cursor, end: commentEnd.lastIndex });
                textStart = cursor = commentEnd.lastIndex;
                continue;
            }

            endTag.lastIndex = startTag.lastIndex = cursor;
            const ending = endTag.exec(html);
            const starting = ending ? null : startTag.exec(html);
            if (!ending && !starting) {
                if (/^[!/?a-z]/i.test(html[cursor + 1] || '')) return null;
                cursor++;
                continue;
            }
            addText(cursor);
            const name = (ending || starting)[1].toLowerCase();
            if (ending) {
                while (current().name !== name && fidelityOptionalEnd.has(current().name))
                    close(cursor);
                if (current().name !== name) return null;
                close(endTag.lastIndex, cursor);
                textStart = cursor = endTag.lastIndex;
                continue;
            }

            if ((current().name === 'p' && fidelityClosesParagraph.has(name)) ||
                (name === current().name && (name === 'li' || name === 'option')) ||
                ((name === 'dt' || name === 'dd') && (current().name === 'dt' || current().name === 'dd')))
                close(cursor);

            const foreign = name === 'svg' || name === 'math' || current().foreign;
            const range = {
                type: Node.ELEMENT_NODE, name, start: cursor, openEnd: startTag.lastIndex,
                end: startTag.lastIndex, children: [], foreign
            };
            current().children.push(range);
            textStart = cursor = startTag.lastIndex;
            if ((!foreign && fidelityVoid.has(name)) || (foreign && starting[0].endsWith('/>')))
                continue;
            if (!foreign && fidelityRaw.has(name)) {
                const rawEnd = new RegExp('</' + name + '[\\t\\n\\f\\r ]*>', 'ig');
                rawEnd.lastIndex = cursor;
                const rawClose = rawEnd.exec(html);
                if (!rawClose) return null;
                range.end = rawEnd.lastIndex;
                textStart = cursor = range.end;
                continue;
            }
            if (stack.length >= 128 || name === 'plaintext') return null;
            stack.push(range);
        }

        addText(html.length);
        while (fidelityOptionalEnd.has(current().name)) close(html.length);
        return stack.length === 1 ? tree.children : null;
    }

    function bindFidelityRanges(state, node, ranges) {
        if (!ranges || ranges.length !== node.childNodes.length) return;
        const children = Array.from(node.childNodes);
        if (!children.every((child, i) =>
            (node === root && ranges[i].type === Node.COMMENT_NODE && child.nodeType === Node.ELEMENT_NODE &&
                child.hasAttribute(insertMoreMarker)) ||
            child.nodeType === ranges[i].type &&
            (child.nodeType !== Node.ELEMENT_NODE || child.localName.toLowerCase() === ranges[i].name)))
            return;

        children.forEach((child, i) => {
            const range = ranges[i];
            state.ranges.set(child, range);
            // Chromium may insert wrappers such as TBODY. Keep the original outer range
            // while it is intact, and use Chromium's markup if its interior is edited.
            if (range.closeStart !== undefined && range.name !== 'template')
                range.mappedChildren = bindFidelityRanges(state, child, range.children);
        });
        return true;
    }

    function resetFidelity(html, generation) {
        fidelity = null;
        try {
            const state = {
                html, generation, baseline: fidelityDocument.importNode(root, true),
                originals: new WeakMap(), ranges: new WeakMap()
            };
            const pending = [[root, state.baseline]];
            while (pending.length) {
                const [live, original] = pending.pop();
                state.originals.set(live, original);
                if (live instanceof HTMLTemplateElement)
                    pending.push([live.content, original.content]);
                for (let i = 0; i < live.childNodes.length; i++)
                    pending.push([live.childNodes[i], original.childNodes[i]]);
            }
            bindFidelityRanges(state, root, sourceFidelityRanges(html));
            fidelity = state;
        } catch {
            // The editor can still save its complete native snapshot.
        }
    }

    function sameFidelityAttributes(node, original) {
        return original && node.attributes.length === original.attributes.length &&
            Array.from(node.attributes).every(attribute =>
                original.getAttributeNS(attribute.namespaceURI, attribute.localName) === attribute.value);
    }

    function unchangedFidelityTree(state, live, original) {
        if (state.originals.get(live) !== original || !live.isEqualNode(original)) return false;
        const pending = [[live, original]];
        while (pending.length) {
            const [node, baseline] = pending.pop();
            if (node instanceof HTMLTemplateElement) {
                if (!node.content.isEqualNode(baseline.content)) return false;
                pending.push([node.content, baseline.content]);
            }
            for (let i = 0; i < node.childNodes.length; i++) {
                const child = node.childNodes[i];
                const prior = baseline.childNodes[i];
                if (state.originals.get(child) !== prior) return false;
                if (child.hasChildNodes() || child instanceof HTMLTemplateElement) pending.push([child, prior]);
            }
        }
        return true;
    }

    function fidelityNativeNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE) return node.outerHTML;
        const parent = node.parentNode;
        const shell = fidelityDocument.createElementNS(parent.namespaceURI, parent.localName);
        shell.appendChild(fidelityDocument.importNode(node, true));
        return shell.innerHTML;
    }

    function mergeFidelityChildren(state, live, projected) {
        return Array.from(live.childNodes, (child, i) =>
            mergeFidelityNode(state, child, projected.childNodes[i])).join('');
    }

    function mergeFidelityNode(state, live, projected) {
        const original = state.originals.get(live);
        const range = state.ranges.get(live);
        if (!range || original.parentNode !== state.originals.get(live.parentNode))
            return fidelityNativeNode(projected);
        if (unchangedFidelityTree(state, live, original))
            return state.html.slice(range.start, range.end);
        if (!range.mappedChildren) return fidelityNativeNode(projected);

        const children = mergeFidelityChildren(state, live, projected);
        if (sameFidelityAttributes(live, original))
            return state.html.slice(range.start, range.openEnd) + children +
                state.html.slice(range.closeStart, range.end);

        const shell = fidelityDocument.importNode(projected, false).outerHTML;
        const close = shell.lastIndexOf('</');
        return close < 0 ? fidelityNativeNode(projected) : shell.slice(0, close) + children + shell.slice(close);
    }

    function serializeFidelity(projected, generation) {
        const native = projected.innerHTML;
        const state = fidelity;
        if (!state || state.generation !== generation) return native;
        try {
            if (unchangedFidelityTree(state, root, state.baseline)) return state.html;
            const merged = mergeFidelityChildren(state, root, projected);
            if (merged === native) return native;
            // Optional end tags and repaired markup can change how neighboring content parses.
            // Keep the complete native edit whenever the merged fragment changes that result.
            const check = fidelityDocument.createElement('main');
            check.innerHTML = merged;
            return check.innerHTML === native ? merged : native;
        } catch {
            return native;
        }
    }
