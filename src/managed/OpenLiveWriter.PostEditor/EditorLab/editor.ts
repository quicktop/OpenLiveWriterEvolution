import { baseKeymap, toggleMark } from 'prosemirror-commands';
import { history, redo, redoDepth, undo, undoDepth } from 'prosemirror-history';
import { keymap } from 'prosemirror-keymap';
import { EditorState, TextSelection, type Command } from 'prosemirror-state';
import { EditorView } from 'prosemirror-view';
import { enter, safeLink, schema, SourceDocument } from './model.ts';

interface Bridge {
    addEventListener(type: 'message', receive: (event: MessageEvent) => void): void;
    postMessage(message: { kind: 'ready' | 'loaded' | 'failed' | 'cancel' } | { kind: 'apply'; html: string } |
        { kind: 'dirty'; dirty: boolean }): void;
}

const bridge = (window as Window & { chrome?: { webview?: Bridge } }).chrome?.webview;
const zh = document.documentElement.lang === 'zh-Hant';

const translations = {
    format: ['Block format', '區塊格式'], paragraph: ['Paragraph', '段落'],
    bold: ['Bold', '粗體'], italic: ['Italic', '斜體'], link: ['Edit link', '編輯連結'],
    undo: ['Undo', '復原'], redo: ['Redo', '重做'], review: ['Review changes', '預覽變更'],
    before: ['Original HTML', '原始 HTML'], after: ['Edited HTML', '修改後的 HTML'],
    back: ['Back to editing', '返回編輯'], apply: ['Apply changes', '套用變更'],
    url: ['Link address', '連結網址'], remove: ['Remove link', '移除連結'], cancel: ['Cancel', '取消'],
    editor: ['Article copy', '文章副本'], saveLink: ['Save link', '儲存連結'],
    protected: ['Protected HTML', '受保護的 HTML'],
    noChanges: ['No HTML changes.', 'HTML 沒有變更。'],
    guide: ['Edit paragraphs and headings. Protected HTML is kept as written. Paste inserts plain text.',
        '可編輯段落和標題。受保護的 HTML 會保留原文。貼上會插入純文字。'],
    locked: ['This copy contains only protected HTML.', '此副本僅包含受保護的 HTML。'],
    select: ['Select the text for your link.', '請選取要加入連結的文字。'],
    invalidUrl: ['Enter an HTTP, HTTPS, mail, phone, or relative link.', '請輸入 HTTP、HTTPS、郵件、電話或相對連結。'],
    composing: ['Finish composing the current text, then review again.', '請先完成目前的輸入組字，再預覽變更。'],
    previewFailed: ['Could not prepare the HTML preview. Your original is still available in Writer.',
        '無法準備 HTML 預覽。原文仍保留在 Writer。'],
} as const;
type Label = keyof typeof translations;
const local = (label: Label) => translations[label][zh ? 1 : 0];
const find = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;

document.querySelectorAll<HTMLElement>('[data-label]').forEach(node => node.textContent = local(node.dataset.label as Label));
const format = find<HTMLSelectElement>('format');
const review = find<HTMLButtonElement>('review');
const apply = find<HTMLButtonElement>('apply');
const stage = find('stage');
const compare = find('compare');
const status = find('status');
const linkDialog = find<HTMLDialogElement>('link-dialog');
const address = find<HTMLInputElement>('address');
const urlStatus = find('url-status');
const remove = find<HTMLButtonElement>('remove');
const initialStatus = (source: SourceDocument) => local(source.editable ? 'guide' : 'locked');

for (let level = 0; level <= 6; level++) {
    const option = document.createElement('option');
    option.value = String(level);
    option.textContent = level === 0 ? local('paragraph') : zh ? `標題 ${level}` : `Heading ${level}`;
    format.appendChild(option);
}

const selectRun: Command = (state, dispatch) => {
    if (!withinRun(state)) return false;
    const { $from } = state.selection;
    if (dispatch) dispatch(state.tr.setSelection(TextSelection.between(state.doc.resolve($from.start(1)), state.doc.resolve($from.end(1)))));
    return true;
};

function withinRun(state: EditorState): boolean {
    const { $from, $to } = state.selection;
    return $from.depth > 1 && $to.depth > 1 && $from.start(1) === $to.start(1);
}

let view: EditorView;
let source: SourceDocument;
let reviewedHtml: string | null = null;
let pendingReview = false;
let dirty = false;

// The host asks before closing while the copy differs from the article it opened.
function reportDirty(): void {
    const changed = !view.state.doc.eq(source.initial);
    if (changed === dirty) return;
    dirty = changed;
    bridge?.postMessage({ kind: 'dirty', dirty });
}

function updateControls(): void {
    const { state } = view;
    const { selection, storedMarks } = state;
    const edit = withinRun(state);
    format.disabled = !edit;
    format.value = edit ? String(selection.$from.parent.attrs.level) : '0';
    for (const name of ['bold', 'italic'] as const) {
        const mark = schema.marks[name === 'bold' ? 'strong' : 'em'];
        const active = selection.empty ? mark.isInSet(storedMarks || selection.$from.marks()) !== undefined
            : state.doc.rangeHasMark(selection.from, selection.to, mark);
        const button = find<HTMLButtonElement>(name);
        button.disabled = !edit;
        button.setAttribute('aria-pressed', String(edit && active));
    }
    find<HTMLButtonElement>('link').disabled = !edit;
    find<HTMLButtonElement>('undo').disabled = undoDepth(state) === 0;
    find<HTMLButtonElement>('redo').disabled = redoDepth(state) === 0;
}

function run(command: Command): boolean {
    return command(view.state, view.dispatch, view);
}

function changeLevel(level: number): void {
    if (!withinRun(view.state)) return;
    const { from, to } = view.state.selection;
    const transaction = view.state.tr;
    view.state.doc.nodesBetween(from, to, (node, position) => {
        if (node.type !== schema.nodes.block) return true;
        if (node.attrs.level !== level) transaction.setNodeMarkup(position, null, { ...node.attrs, level });
        return false;
    });
    if (transaction.docChanged) view.dispatch(transaction);
}

function lineBreak(): boolean {
    if (!withinRun(view.state)) return false;
    const marks = view.state.storedMarks || view.state.selection.$from.marks();
    view.dispatch(view.state.tr.replaceSelectionWith(schema.nodes.hard_break.create(null, null, marks), false).scrollIntoView());
    return true;
}

type LinkSpan = { from: number; to: number; href: string; title: string | null };

function linkAtSelection(): LinkSpan | undefined {
    const { from, to, $from } = view.state.selection;
    const link = schema.marks.link;
    if (!$from.parent.inlineContent || to > $from.end()) return;
    const spans: LinkSpan[] = [];
    $from.parent.forEach((node, position) => {
        const mark = link.isInSet(node.marks);
        if (!mark) return;
        const begin = $from.start() + position;
        const end = begin + node.nodeSize;
        const { href, title } = mark.attrs;
        const last = spans.at(-1);
        if (last && last.to === begin && last.href === href && last.title === title) last.to = end;
        else spans.push({ from: begin, to: end, href, title });
    });
    return spans.find(span => span.from <= from && span.to >= to);
}

let linkRange: { from: number; to: number; title: string | null } | null = null;

function openLink(): boolean {
    const { from, to } = view.state.selection;
    if (!withinRun(view.state)) return false;
    const existing = linkAtSelection();
    if (!existing && from === to) {
        status.textContent = local('select');
        return true;
    }
    linkRange = from === to ? existing! : { from, to, title: existing?.title ?? null };
    address.value = existing?.href ?? '';
    remove.disabled = !view.state.doc.rangeHasMark(linkRange!.from, linkRange!.to, schema.marks.link);
    urlStatus.textContent = '';
    linkDialog.showModal();
    address.select();
    return true;
}

function editLink(href: string | null): void {
    if (!linkRange) return;
    const { from, to, title } = linkRange;
    const link = schema.marks.link;
    const transaction = view.state.tr.removeMark(from, to, link);
    if (href !== null) transaction.addMark(from, to, link.create({ href, title }));
    view.dispatch(transaction);
    linkDialog.close();
}

find('link-form').addEventListener('submit', event => {
    event.preventDefault();
    const href = address.value.trim();
    if (safeLink(href)) editLink(href);
    else {
        urlStatus.textContent = local('invalidUrl');
        address.focus();
    }
});
remove.addEventListener('click', () => editLink(null));
find('dismiss-link').addEventListener('click', () => linkDialog.close());
linkDialog.addEventListener('close', () => { linkRange = null; view.focus(); });

function showExcerpt(target: HTMLElement, value: string, start: number, tail: number): void {
    const changed = document.createElement('mark');
    changed.textContent = value.slice(start, value.length - tail);
    target.replaceChildren(value.slice(0, start), changed, value.slice(value.length - tail));
    target.scrollTop = Math.max(0, changed.offsetTop - target.offsetTop - 50);
}

function showPreview(): void {
    if (pendingReview) return;
    pendingReview = true;
    // Let ProseMirror settle the DOM composition before taking the review snapshot.
    window.setTimeout(() => {
        pendingReview = false;
        if (view.composing) {
            status.textContent = local('composing');
            return;
        }
        try {
            const edited = source.serialize(view.state.doc, document);
            const original = source.original;
            const shortest = Math.min(edited.length, original.length);
            let start = 0;
            while (start < shortest && original[start] === edited[start]) start++;
            let tail = 0;
            while (tail < shortest - start && original[original.length - tail - 1] === edited[edited.length - tail - 1]) tail++;
            reviewedHtml = edited;
            stage.hidden = true;
            compare.hidden = false;
            find('review-status').textContent = original === edited ? local('noChanges') : '';
            showExcerpt(find('original-html'), original, start, tail);
            showExcerpt(find('edited-html'), edited, start, tail);
            find('back').focus();
        } catch (error) {
            console.error(error);
            status.textContent = local('previewFailed');
        }
    }, 50);
}

function leavePreview(): void {
    reviewedHtml = null;
    compare.hidden = true;
    stage.hidden = false;
    review.focus();
}

review.addEventListener('click', showPreview);
find('back').addEventListener('click', leavePreview);
apply.addEventListener('click', () => {
    if (reviewedHtml === null) return;
    bridge?.postMessage({ kind: 'apply', html: reviewedHtml });
    apply.disabled = true;
});
document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || event.isComposing || view?.composing || linkDialog.open) return;
    event.preventDefault();
    if (!compare.hidden) leavePreview();
    else bridge?.postMessage({ kind: 'cancel' });
});

format.addEventListener('change', () => { changeLevel(Number(format.value)); view.focus(); });
for (const [name, command] of Object.entries({ bold: toggleMark(schema.marks.strong), italic: toggleMark(schema.marks.em),
    link: openLink, undo, redo })) {
    const button = find<HTMLButtonElement>(name);
    button.addEventListener('mousedown', event => event.preventDefault());
    button.addEventListener('click', () => { if (name !== 'link') view.focus(); run(command); });
}

function load(html: string): void {
    source = new SourceDocument(html);
    const state = EditorState.create({ doc: source.initial, plugins: [source.protection(), history(), keymap({
        'Mod-z': undo, 'Mod-Shift-z': redo, 'Mod-y': redo, 'Mod-b': toggleMark(schema.marks.strong),
        'Mod-i': toggleMark(schema.marks.em), 'Mod-k': openLink, 'Mod-a': selectRun,
        Enter: enter, 'Shift-Enter': lineBreak,
    }), keymap(baseKeymap)] });
    view = new EditorView(find('editor'), {
        state,
        editable: () => source.editable,
        attributes: { 'aria-label': local('editor'), role: 'textbox', 'aria-multiline': 'true' },
        dispatchTransaction(transaction) {
            const next = view.state.apply(transaction);
            view.updateState(next);
            if (transaction.docChanged && transaction.doc.eq(next.doc)) status.textContent = initialStatus(source);
            if (transaction.docChanged) reportDirty();
            updateControls();
        },
        nodeViews: {
            opaque(node) {
                const dom = document.createElement('div');
                dom.className = 'protected-source';
                dom.contentEditable = 'false';
                const html = source.opaqueText(node.attrs.id);
                if (!html.trim()) {
                    dom.classList.add('source-spacing');
                    dom.setAttribute('aria-hidden', 'true');
                } else {
                    const caption = document.createElement('span');
                    caption.textContent = local('protected');
                    const excerpt = document.createElement('code');
                    excerpt.textContent = html.trim().slice(0, 130);
                    dom.append(caption, excerpt);
                }
                return { dom };
            },
        },
        handleDrop: () => true,
        handleDOMEvents: {
            paste(editor, event) {
                event.preventDefault();
                const text = event.clipboardData?.getData('text/plain');
                if (text && withinRun(editor.state)) editor.pasteText(text);
                return true;
            },
            click(_editor, event) {
                if (!(event.target instanceof Element) || !event.target.closest('a')) return false;
                event.preventDefault();
                return true;
            },
        },
    });
    status.textContent = initialStatus(source);
    updateControls();
    review.disabled = false;
}

bridge?.addEventListener('message', event => {
    if (view || event.data?.kind !== 'load' || typeof event.data.html !== 'string') return;
    try { load(event.data.html); bridge.postMessage({ kind: 'loaded' }); }
    catch (error) { console.error(error); bridge.postMessage({ kind: 'failed' }); }
});
bridge?.postMessage({ kind: 'ready' });
