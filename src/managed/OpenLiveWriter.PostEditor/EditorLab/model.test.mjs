import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { JSDOM, VirtualConsole } from 'jsdom';
import { splitBlockAs, toggleMark } from 'prosemirror-commands';
import { history, redo, undo } from 'prosemirror-history';
import { EditorState, TextSelection } from 'prosemirror-state';
import { enter, safeLink, schema, SourceDocument } from './model.ts';

const preservedTail = '\r\n<!--more-->\r\n<TABLE width=900><TR><TD>&#65;</TD></TR></TABLE>\r\n';
const blocks = '<!-- wp:group {"className":"custom"} --><DIV><P>Nested</P></DIV>' +
    '<!-- wp:paragraph --><p>Gutenberg</p><!-- /wp:paragraph --><!-- /wp:group -->';
const opaque = preservedTail + blocks + '\r\n<my-element src="https://example.invalid/test">X</my-element>' +
    '<p>Hello [gallery ids="1"]</p><p><span data-custom="value">Styled</span></p>';
const html = `<P CLASS='entry' style='color: red'>原文 &amp; <B>kept</B></P>\r\n   <H2>Next</H2>${opaque}<p>Last</p>`;
const document = new JSDOM().window.document;
// Messages created inside the page belong to another realm.
const plain = value => JSON.parse(JSON.stringify(value));

function edit(source) {
    let state = EditorState.create({ doc: source.initial, plugins: [source.protection(), history()] });
    const dispatch = tr => { state = state.apply(tr); };
    return { get state() { return state; }, dispatch, command: command => command(state, dispatch),
        serialize: () => source.serialize(state.doc, document) };
}

test('untouched source and undo preserve the entire original string', () => {
    const editor = edit(new SourceDocument(html));
    assert.equal(editor.serialize(), html);
    editor.dispatch(editor.state.tr.insertText('修改 <&>', 2, 4));
    const revised = html.replace('原文 &amp; <B>kept</B>', '修改 &lt;&amp;&gt; &amp; <strong>kept</strong>');
    assert.equal(editor.serialize(), revised);
    assert.equal(editor.command(undo), true);
    assert.equal(editor.serialize(), html);
    assert.equal(editor.command(redo), true);
    assert.equal(editor.serialize(), revised);
});

test('only safe standalone runs are editable and their neighbors retain their original bytes', () => {
    const editor = edit(new SourceDocument(html));
    assert.equal(editor.state.doc.childCount, 3);
    assert.equal(editor.state.doc.child(0).childCount, 2);
    assert.equal(editor.state.doc.child(1).type.name, 'opaque');
    assert.equal(editor.state.doc.child(2).textContent, 'Last');
    const from = editor.state.doc.child(0).nodeSize;
    editor.dispatch(editor.state.tr.delete(from, from + 1));
    assert.equal(editor.serialize(), html);
    assert.equal(new SourceDocument('<!-- wp:paragraph --><p>unclosed block</p>').editable, false);
    assert.equal(new SourceDocument('<p>Before</p><!-- /wp:unknown --><p>After</p>').editable, false);
    assert.equal(new SourceDocument('<p>Implicit close').editable, false);
    assert.equal(new SourceDocument('<table><p>Foster parented</p></table>').editable, false);
    assert.equal(new SourceDocument('<p>Before <a href="java&#x73;cript:alert(1)">unsafe</a></p>').editable, false);
    assert.equal(safeLink('../image?x=1&y=2'), true);
    assert.equal(safeLink('java\nscript:alert(1)'), false);
});

test('typing in an empty article, splitting, formatting and undo work inside a run', () => {
    const blank = edit(new SourceDocument(' \r\n'));
    assert.equal(blank.serialize(), ' \r\n');
    blank.dispatch(blank.state.tr.insertText('你好'));
    assert.equal(blank.serialize(), ' \r\n<p>你好</p>');
    blank.command(undo);
    assert.equal(blank.serialize(), ' \r\n');

    const editor = edit(new SourceDocument("<H1 class='title'>One</H1>\r\n<P>Two</P>"));
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 5)));
    editor.command(splitBlockAs(node => ({ type: node.type, attrs: { level: 0 } })));
    editor.dispatch(editor.state.tr.insertText('New'));
    const { from } = editor.state.selection;
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, from - 3, from)));
    editor.command(toggleMark(schema.marks.em));
    assert.equal(editor.serialize(), "<H1 class='title'>One</H1><p><em>New</em></p>\r\n<P>Two</P>");
});

test('Enter at the start of a block leaves its id and style with the text, not the new empty paragraph', () => {
    const article = "<P id='lead' style='color: red'>Text</P>\r\n<H2 class='next'>Head</H2>";
    const editor = edit(new SourceDocument(article));
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, 2)));
    assert.equal(editor.command(enter), true);
    assert.equal(editor.serialize(), "<p></p><P id='lead' style='color: red'>Text</P>\r\n<H2 class='next'>Head</H2>");
    assert.equal(editor.state.selection.$from.parent.textContent, 'Text');
    editor.dispatch(editor.state.tr.insertText('New ', editor.state.selection.from));
    assert.equal(editor.serialize(), "<p></p><P id='lead' style='color: red'>New Text</P>\r\n<H2 class='next'>Head</H2>");
    while (editor.command(undo));
    assert.equal(editor.serialize(), article);

    const heading = editor.state.doc.child(0).child(0).nodeSize + 2;
    editor.dispatch(editor.state.tr.setSelection(TextSelection.create(editor.state.doc, heading, heading + 2)));
    assert.equal(editor.command(enter), true);
    assert.equal(editor.serialize(), "<P id='lead' style='color: red'>Text</P><p></p>\r\n<H2 class='next'>ad</H2>");

    const middle = edit(new SourceDocument("<P id='lead'>Text</P>"));
    middle.dispatch(middle.state.tr.setSelection(TextSelection.create(middle.state.doc, 4)));
    assert.equal(middle.command(enter), true);
    assert.equal(middle.serialize(), "<P id='lead'>Te</P><p>xt</p>");
});

test('changing a link and formatting serializes escaped attributes and leaves other blocks exact', () => {
    const article = "<P class='welcome'>Lead <a href='old' title='Title'><i>link</i></a></P>  <P>Last &#90;</P>";
    const editor = edit(new SourceDocument(article));
    const mark = schema.marks.link;
    editor.dispatch(editor.state.tr.removeMark(7, 11, mark).addMark(7, 11, mark.create({ href: '?a=1&b=2', title: 'a"b' })));
    assert.equal(editor.serialize(), '<P class=\'welcome\'>Lead <a href="?a=1&amp;b=2" title="a&quot;b"><em>link</em></a></P>  <P>Last &#90;</P>');
    editor.command(undo);
    assert.equal(editor.serialize(), article);
});

test('the bundled preview shows HTML as text and applies only the reviewed snapshot', async () => {
    const messages = [];
    const browserErrors = [];
    const virtualConsole = new VirtualConsole();
    virtualConsole.on('jsdomError', error => browserErrors.push(error));
    let receive;
    const shell = readFileSync(new URL('EditorLab.html', import.meta.url), 'utf8');
    const bundle = readFileSync(new URL('EditorLab.js', import.meta.url), 'utf8');
    const dom = new JSDOM(shell.replace('__LANGUAGE__', 'zh-Hant').replace('/*__EDITOR_LAB_BUNDLE__*/', () => bundle), {
        pretendToBeVisual: true, runScripts: 'dangerously', virtualConsole, beforeParse(window) {
            window.Range.prototype.getClientRects = () => [];
            window.Range.prototype.getBoundingClientRect = () => new window.DOMRect();
            window.ClipboardEvent ??= window.Event;
            window.chrome = { webview: { addEventListener(_type, listener) { receive = listener; },
                postMessage(message) { messages.push(message); } } };
        },
    });
    try {
        const article = '<P>文章</P><script>window.unsafeRan = true</script><img src=x>';
        const page = dom.window.document;
        const button = id => page.getElementById(id);
        assert.equal(messages[0].kind, 'ready');
        receive({ data: { kind: 'load', html: article } });
        assert.equal(messages[1].kind, 'loaded');
        page.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
        assert.deepEqual(plain(messages.splice(2)), [{ kind: 'cancel' }]);
        assert.equal(button('review').textContent, '預覽變更');
        assert.equal(page.querySelector('.ProseMirror img, .ProseMirror script'), null);

        const format = button('format');
        format.value = '2';
        format.dispatchEvent(new dom.window.Event('change'));
        const paste = new dom.window.ClipboardEvent('paste', { bubbles: true, cancelable: true });
        Object.defineProperty(paste, 'clipboardData', { value: { getData(type) {
            return type === 'text/plain' ? '純文字 <&> ' : '<img src="forbidden">';
        } } });
        page.querySelector('.ProseMirror').dispatchEvent(paste);
        assert.equal(paste.defaultPrevented, true);
        button('review').click();
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(button('original-html').textContent, article);
        assert.equal(button('edited-html').textContent, article.replace('<P>文章</P>', '<h2>純文字 &lt;&amp;&gt; 文章</h2>'));
        assert.equal(dom.window.unsafeRan, undefined);
        assert.deepEqual(plain(messages.splice(2)), [{ kind: 'dirty', dirty: true }]);

        button('back').click();
        button('apply').click();
        assert.equal(messages.length, 2);
        for (let undoCount = 0; undoCount < 2 && !button('undo').disabled; undoCount++) button('undo').click();
        assert.deepEqual(plain(messages.slice(2)), [{ kind: 'dirty', dirty: false }]);
        messages.splice(2);
        button('review').click();
        await new Promise(resolve => setTimeout(resolve, 100));
        assert.equal(button('edited-html').textContent, article);
        button('apply').click();
        assert.equal(messages.at(-1).kind, 'apply');
        assert.equal(messages.at(-1).html, article);
        assert.deepEqual(browserErrors, []);
    } finally {
        dom.window.close();
    }
});
