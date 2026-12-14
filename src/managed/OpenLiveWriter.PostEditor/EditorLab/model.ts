import { parseFragment, type DefaultTreeAdapterTypes as Html } from 'parse5';
import { splitBlockAs } from 'prosemirror-commands';
import { DOMSerializer, Schema, type Mark, type Node as PMNode } from 'prosemirror-model';
import { Plugin, type Command } from 'prosemirror-state';

export const schema = new Schema({
    nodes: {
        doc: { content: '(run | opaque)+' },
        run: {
            attrs: { id: { default: null } }, content: 'block+', isolating: true,
            toDOM: () => ['div', { class: 'editable-run' }, 0],
        },
        opaque: {
            attrs: { id: {} }, atom: true, selectable: false,
            toDOM: () => ['div', { class: 'protected-source', contenteditable: 'false' }],
        },
        block: {
            attrs: { level: { default: 0 }, source: { default: null } }, content: 'inline*',
            parseDOM: [{ tag: 'p' }, ...[1, 2, 3, 4, 5, 6].map(level => ({ tag: `h${level}`, attrs: { level } }))],
            toDOM: node => [node.attrs.level ? `h${node.attrs.level}` : 'p', 0],
        },
        text: { group: 'inline' },
        hard_break: { group: 'inline', inline: true, selectable: false, parseDOM: [{ tag: 'br' }], toDOM: () => ['br'] },
    },
    marks: {
        link: {
            attrs: { href: {}, title: { default: null } }, inclusive: false,
            parseDOM: [{ tag: 'a[href]', getAttrs: node => {
                const href = node.getAttribute('href')!;
                return safeLink(href) ? { href, title: node.getAttribute('title') } : false;
            } }],
            toDOM: mark => ['a', { href: mark.attrs.href, title: mark.attrs.title }, 0],
        },
        strong: { parseDOM: [{ tag: 'strong' }, { tag: 'b' }], toDOM: () => ['strong', 0] },
        em: { parseDOM: [{ tag: 'em' }, { tag: 'i' }], toDOM: () => ['em', 0] },
    },
});

const serializer = DOMSerializer.fromSchema(schema);
const htmlNamespace = 'http://www.w3.org/1999/xhtml';
const outerAttributes = new Set(['class', 'id', 'lang', 'dir', 'style']);
const isSpace = (value: string) => /^[\t\n\f\r ]*$/.test(value);

export function safeLink(value: string): boolean {
    if (!value.trim() || /[\u0000-\u001f\u007f]/.test(value)) return false;
    try {
        return ['https:', 'http:', 'mailto:', 'tel:'].includes(new URL(value, 'https://editor-lab.invalid/').protocol);
    } catch {
        return false;
    }
}

const splitBlock = splitBlockAs((node, atEnd) => ({ type: node.type, attrs: { level: atEnd ? 0 : node.attrs.level } }));

// Enter at the start of a nonempty block inserts an empty paragraph above it. The existing block keeps its
// source identity, so its original tag and attributes such as id and style stay with its text.
export const enter: Command = (state, dispatch) => {
    const { $from, $to } = state.selection;
    if ($from.depth < 2 || $to.depth < 2 || $from.start(1) !== $to.start(1)) return splitBlock(state, dispatch);
    const transaction = state.tr.deleteSelection();
    const { $from: cursor } = transaction.selection;
    const block = cursor.parent;
    if (block.type !== schema.nodes.block || cursor.parentOffset !== 0 || !block.content.size) return splitBlock(state, dispatch);
    if (dispatch) dispatch(transaction.insert(cursor.before(), schema.nodes.block.create()).scrollIntoView());
    return true;
};

type Location = { startOffset: number; endOffset: number };
type SourceBlock = Location & { open: string; close: string; html: string; leading: string; original: PMNode };
type RawPart = { type: 'opaque'; html: string };
type EditablePart = { type: 'run'; blocks: SourceBlock[] };
type Part = RawPart | EditablePart;

function element(node: Html.ChildNode): node is Html.Element {
    return 'tagName' in node && node.namespaceURI === htmlNamespace;
}

function inlineContent(parent: Html.Element, start: number, end: number, marks: readonly Mark[]): PMNode[] | null {
    const content: PMNode[] = [];
    let offset = start;
    for (const node of parent.childNodes) {
        const loc = node.sourceCodeLocation;
        if (!loc || loc.startOffset !== offset || loc.endOffset > end) return null;
        offset = loc.endOffset;
        if ('value' in node) {
            if (node.value) content.push(schema.text(node.value, marks));
            continue;
        }
        if (!element(node)) return null;
        const tag = node.tagName;
        if (tag === 'br' && node.attrs.length === 0) {
            content.push(schema.nodes.hard_break.create(null, null, marks));
            continue;
        }
        const range = node.sourceCodeLocation;
        if (!range?.startTag || !range.endTag) return null;
        let mark: Mark;
        if (tag === 'a' && node.attrs.every(attr => attr.name === 'href' || attr.name === 'title')) {
            const href = node.attrs.find(attr => attr.name === 'href')?.value;
            if (!href || !safeLink(href)) return null;
            mark = schema.marks.link.create({ href, title: node.attrs.find(attr => attr.name === 'title')?.value ?? null });
        } else if ((tag === 'em' || tag === 'i' || tag === 'strong' || tag === 'b') && node.attrs.length === 0) {
            mark = schema.marks[tag === 'em' || tag === 'i' ? 'em' : 'strong'].create();
        } else {
            return null;
        }
        // Explicit, nonempty inline tags have a representation in the editing model.
        if (mark.type.isInSet(marks)) return null;
        const children = inlineContent(node, range.startTag.endOffset, range.endTag.startOffset, mark.addToSet(marks));
        if (!children?.length) return null;
        content.push(...children);
    }
    return offset === end ? content : null;
}

function sourceBlock(node: Html.ChildNode, source: string): SourceBlock | null {
    if (!element(node) || !/^(p|h[1-6])$/.test(node.tagName)) return null;
    const loc = node.sourceCodeLocation;
    if (!loc?.startTag || !loc.endTag || loc.endOffset > source.length) return null;
    if (node.attrs.some(attr => !outerAttributes.has(attr.name))) return null;
    const open = source.slice(loc.startOffset, loc.startTag.endOffset);
    const close = source.slice(loc.endTag.startOffset, loc.endOffset);
    const html = source.slice(loc.startOffset, loc.endOffset);
    if (/\[[^\]]+\]/.test(html) || /\u0000/.test(html)) return null;
    const children = inlineContent(node, loc.startTag.endOffset, loc.endTag.startOffset, []);
    if (!children) return null;
    const level = node.tagName === 'p' ? 0 : Number(node.tagName[1]);
    return { startOffset: loc.startOffset, endOffset: loc.endOffset, open, close, html, leading: '',
        original: schema.nodes.block.create({ level }, children) };
}

function gutenbergRanges(fragment: Html.DocumentFragment, length: number): Location[] {
    const comments: { location: Location; name: string; closing: boolean; standalone: boolean }[] = [];
    const pending: Html.ChildNode[] = [...fragment.childNodes];
    while (pending.length) {
        const node = pending.pop()!;
        if ('childNodes' in node) {
            for (const child of node.childNodes) pending.push(child);
        }
        if (!('data' in node) || !node.sourceCodeLocation) continue;
        const marker = /^\s*(\/?)wp:([^\s/]+(?:\/[^\s/]+)?)(?=\s|\/|$)/.exec(node.data);
        if (marker) comments.push({ location: node.sourceCodeLocation, name: marker[2],
            closing: marker[1] === '/', standalone: /\/\s*$/.test(node.data) });
    }
    comments.sort((a, b) => a.location.startOffset - b.location.startOffset);
    const ranges: Location[] = [];
    const stack: string[] = [];
    let start = 0;
    for (const comment of comments) {
        if (comment.closing) {
            if (stack.pop() !== comment.name) return [{ startOffset: 0, endOffset: length }];
            if (!stack.length) ranges.push({ startOffset: start, endOffset: comment.location.endOffset });
        } else if (!comment.standalone) {
            if (!stack.length) start = comment.location.startOffset;
            stack.push(comment.name);
        }
    }
    if (stack.length) ranges.push({ startOffset: start, endOffset: length });
    return ranges;
}

function collectParts(source: string): Part[] {
    if (isSpace(source)) return source ? [{ type: 'opaque', html: source }, { type: 'run', blocks: [] }] : [{ type: 'run', blocks: [] }];

    const fragment = parseFragment(source, { sourceCodeLocationInfo: true });
    const protectedRanges = gutenbergRanges(fragment, source.length);
    const candidates: SourceBlock[] = [];
    for (const node of fragment.childNodes) {
        const block = sourceBlock(node, source);
        if (block) candidates.push(block);
        else if (node.sourceCodeLocation) protectedRanges.push(node.sourceCodeLocation);
    }

    protectedRanges.sort((a, b) => a.startOffset - b.startOffset);
    candidates.sort((a, b) => a.startOffset - b.startOffset);
    const parts: Part[] = [];
    let offset = 0;
    let rangeIndex = 0;
    for (const block of candidates) {
        while (protectedRanges[rangeIndex]?.endOffset <= block.startOffset) rangeIndex++;
        if (protectedRanges[rangeIndex]?.startOffset < block.endOffset) continue;
        // HTML error recovery can produce overlapping positions. Keep that region as source.
        if (block.startOffset < offset) return [{ type: 'opaque', html: source }];
        const gap = source.slice(offset, block.startOffset);
        const last = parts.at(-1);
        if (last?.type === 'run' && isSpace(gap)) {
            block.leading = gap;
            last.blocks.push(block);
        } else {
            if (gap) parts.push({ type: 'opaque', html: gap });
            parts.push({ type: 'run', blocks: [block] });
        }
        offset = block.endOffset;
    }
    if (offset < source.length) parts.push({ type: 'opaque', html: source.slice(offset) });
    return parts;
}

export class SourceDocument {
    readonly original: string;
    readonly initial: PMNode;
    readonly editable: boolean;
    private readonly parts: Part[];

    constructor(original: string) {
        this.original = original;
        this.parts = collectParts(original);
        this.editable = this.parts.some(part => part.type === 'run');
        this.initial = schema.nodes.doc.create(null, this.parts.map((part, id) => {
            if (part.type === 'opaque') return schema.nodes.opaque.create({ id });
            return schema.nodes.run.create({ id }, part.blocks.length ? part.blocks.map((block, source) => {
                block.original = block.original.type.create({ ...block.original.attrs, source }, block.original.content);
                return block.original;
            }) : schema.nodes.block.create());
        }));
    }

    private conforms(doc: PMNode): boolean {
        if (doc.childCount !== this.parts.length) return false;
        return this.parts.every((part, id) => {
            const node = doc.child(id);
            if (node.type.name !== part.type || node.attrs.id !== id) return false;
            if (part.type === 'opaque') return true;
            let last = -1;
            for (let index = 0; index < node.childCount; index++) {
                const source = node.child(index).attrs.source;
                if (source === null) continue;
                if (!Number.isInteger(source) || source <= last || source >= part.blocks.length) return false;
                last = source;
            }
            return true;
        });
    }

    protection(): Plugin {
        return new Plugin({ filterTransaction: tr => !tr.docChanged || this.conforms(tr.doc) });
    }

    opaqueText(id: number): string {
        const part = this.parts[id];
        return part.type === 'opaque' ? part.html : '';
    }

    serialize(doc: PMNode, document: Document): string {
        if (!this.conforms(doc)) throw new Error('Invalid protected content');
        const output: string[] = [];
        this.parts.forEach((part, id) => {
            if (part.type === 'opaque') {
                output.push(part.html);
                return;
            }
            const run = doc.child(id);
            if (!part.blocks.length && run.childCount === 1 && run.firstChild!.eq(schema.nodes.block.create())) return;
            let gapIndex = 0;
            run.forEach(node => {
                const source = node.attrs.source;
                const block = source === null ? null : part.blocks[source];
                if (block) {
                    while (gapIndex <= source) output.push(part.blocks[gapIndex++].leading);
                    if (node.eq(block.original)) {
                        output.push(block.html);
                        return;
                    }
                }
                const container = document.createElement('div');
                container.appendChild(serializer.serializeFragment(node.content, { document }));
                const tag = node.attrs.level ? `h${node.attrs.level}` : 'p';
                const sameTag = block?.original.attrs.level === node.attrs.level;
                const open = sameTag ? block!.open : (block?.open.replace(/^<[A-Za-z0-9]+/, `<${tag}`) ?? `<${tag}>`);
                output.push(open, container.innerHTML, sameTag ? block!.close : `</${tag}>`);
            });
            while (gapIndex < part.blocks.length) output.push(part.blocks[gapIndex++].leading);
        });
        return output.join('');
    }
}
