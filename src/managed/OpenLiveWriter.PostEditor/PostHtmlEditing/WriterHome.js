    const handlers = new Map();
    let savedRange = null, lastState = null;
    function registerCommand(name, handler) { handlers.set(name, handler); }
    function sendState(state) {
        const json = JSON.stringify({ ...state, generation });
        if (generation && lastState !== json) {
            lastState = json;
            view.postMessage('state:' + json);
        }
    }
    function rememberSelection() {
        const s = getSelection();
        if (s.rangeCount && root.contains(s.getRangeAt(0).commonAncestorContainer))
            savedRange = s.getRangeAt(0).cloneRange();
    }
    document.addEventListener('selectionchange', rememberSelection);
    root.addEventListener('focusout', rememberSelection);
    function restoreSelection() {
        const range = savedRange;
        root.focus();
        if (!range || !root.contains(range.commonAncestorContainer)) return;
        const s = getSelection();
        s.removeAllRanges();
        s.addRange(range);
    }
    function runCommand(data) {
        if (data.generation !== generation || !handlers.has(data.command)) return;
        const before = serialize();
        restoreSelection();
        try {
            handlers.get(data.command)(data.value);
        } finally {
            rememberSelection();
            const after = serialize();
            if (before !== after) {
                try { view.hostObjects.sync.writer.UpdateBody(generation, after); }
                catch { fail(); }
            }
            refreshFormatting();
        }
    }
    for (const op of ['delete', 'undo', 'redo', 'insertText', 'insertHTML'])
        registerCommand('home.' + op, value => {
            hide();
            document.execCommand(op, false, value);
        });
    registerCommand('home.paste', ({html, mode}) => {
        const fragment = document.createElement('template');
        fragment.innerHTML = html;
        const allowed = new Set('p div span br hr blockquote pre code em strong b i u s sup sub h1 h2 h3 h4 h5 h6 a ol ul li table thead tbody tfoot tr th td img figure figcaption'.split(' '));
        for (const el of fragment.content.querySelectorAll('*')) {
            if (!allowed.has(el.localName) || el.namespaceURI !== 'http://www.w3.org/1999/xhtml') {
                if (el.matches('script,style,iframe,object,template,svg,math')) el.remove();
                else el.replaceWith(...el.childNodes);
                continue;
            }
            for (const {name,value} of Array.from(el.attributes)) {
                if (/^(alt|title|colspan|rowspan|width|height|dir)$/.test(name)) continue;
                if (/^(href|src)$/.test(name) && /^(https?:|mailto:|#)/i.test(value.trim())) continue;
                if (name === 'style' && mode === 'KeepFormatting') {
                    for (const key of Array.from(el.style)) {
                        if (!/^(font(-family|-size|-weight|-style)?|text-align|text-decoration|background-color|color|line-height)$/.test(key))
                            el.style.removeProperty(key);
                    }
                    continue;
                }
                el.removeAttribute(name);
            }
        }
        if (mode === 'RemoveFormatting') {
            for (const el of fragment.content.querySelectorAll('br,p,div,li,tr')) el.after('\n');
            document.execCommand('insertText', false, fragment.content.textContent);
        } else document.execCommand('insertHTML', false, fragment.innerHTML);
    });
    registerCommand('home.selectAll', () => {
        hide();
        getSelection().selectAllChildren(root);
    });
    registerCommand('home.collapse', () => {
        hide();
        if (getSelection().rangeCount) getSelection().collapseToEnd();
    });
