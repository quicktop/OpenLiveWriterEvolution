import assert from "node:assert/strict";
import { test } from "node:test";
import { history, redo, undo } from "@codemirror/commands";
import { EditorState, Transaction } from "@codemirror/state";
import { preserveLineEndings } from "./line-endings.mjs";

function open(doc) {
    const endings = preserveLineEndings(doc);
    const editor = {
        state: EditorState.create({ doc, extensions: [history(), endings.extension] }),
        dispatch(transaction) { editor.state = transaction.state; },
        read() { return endings.read(editor.state); },
        unchanged() { return endings.unchanged(editor.state); },
        change(changes) { editor.dispatch(editor.state.update({ changes })); }
    };
    return editor;
}

test("preserves untouched text, mixed line endings, and trailing blank lines", () => {
    for (const source of ["", "single line", "<P>你好</P>\r\n\n<!--more-->\r末\r\n\n"]) {
        assert.equal(open(source).read(), source);
    }
});

test("keeps unrelated line endings during a multiple-range replace", () => {
    const editor = open("a\r\na\na\ra");
    editor.change([{ from: 0, to: 1, insert: "甲" }, { from: 4, to: 5, insert: "乙" }]);
    assert.equal(editor.read(), "甲\r\na\n乙\ra");
});

test("new line breaks use the first original style, or LF in single-line documents", () => {
    const mixed = open("a\r\nb\nc");
    mixed.change({ from: 3, insert: "\rZ\n" });
    assert.equal(mixed.read(), "a\r\nb\r\nZ\r\n\nc");

    const single = open("a");
    single.change({ from: 1, insert: "\r\n" });
    assert.equal(single.read(), "a\n");
});

test("restores removed line endings on undo and redo, including grouped edits", () => {
    const editor = open("a\r\nb\nc\rd");
    editor.dispatch(editor.state.update({
        changes: { from: 3, to: 4 },
        annotations: [Transaction.userEvent.of("delete.backward"), Transaction.time.of(1)]
    }));
    editor.dispatch(editor.state.update({
        changes: { from: 2, to: 3 },
        annotations: [Transaction.userEvent.of("delete.backward"), Transaction.time.of(2)]
    }));
    assert.equal(editor.read(), "a\r\nc\rd");
    assert.equal(undo(editor), true);
    assert.equal(editor.read(), "a\r\nb\nc\rd");
    assert.equal(redo(editor), true);
    assert.equal(editor.read(), "a\r\nc\rd");
});

test("reports changes until the exact source, including its line endings, is restored", () => {
    const editor = open("a\r\nb");
    assert.equal(editor.unchanged(), true);
    editor.change({ from: 1, insert: "x" });
    assert.equal(editor.unchanged(), false);
    editor.change({ from: 1, to: 2 });
    assert.equal(editor.unchanged(), true);
    editor.change({ from: 1, to: 2 });
    editor.change({ from: 1, insert: "\n" });
    assert.equal(editor.read(), "a\r\nb");
    assert.equal(editor.unchanged(), true);

    // Same text, but the retyped break uses the preferred LF instead of the original CRLF.
    const mixed = open("a\nb\r\nc");
    mixed.change({ from: 3, to: 4 });
    mixed.change({ from: 3, insert: "\n" });
    assert.equal(mixed.read(), "a\nb\nc");
    assert.equal(mixed.unchanged(), false);
});

test("undo recovers multiple distinct line endings from a whole-document replacement", () => {
    const source = "<p>A</p>\r\n<!--more-->\n中\r";
    const editor = open(source);
    editor.change({ from: 0, to: editor.state.doc.length, insert: "<b>B</b>\n" });
    assert.equal(editor.read(), "<b>B</b>\r\n");
    assert.equal(undo(editor), true);
    assert.equal(editor.read(), source);
    assert.equal(redo(editor), true);
    assert.equal(editor.read(), "<b>B</b>\r\n");
});
