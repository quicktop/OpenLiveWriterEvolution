import { basicSetup, EditorView } from "codemirror";
import { Compartment, EditorState } from "@codemirror/state";
import { html } from "@codemirror/lang-html";
import { foldAll, unfoldAll } from "@codemirror/language";
import { openSearchPanel } from "@codemirror/search";
import { preserveLineEndings } from "./line-endings.mjs";

const zhPhrases = {
    "Control character": "控制字元",
    "Find": "搜尋",
    "Replace": "取代",
    "next": "下一個",
    "previous": "上一個",
    "all": "全選",
    "match case": "區分大小寫",
    "regexp": "正規表示式",
    "by word": "全字相符",
    "replace": "取代",
    "replace all": "全部取代",
    "close": "關閉",
    "current match": "目前符合項目",
    "matches": "個符合項目",
    "Go to line": "前往行號",
    "go": "前往",
    "Fold line": "折疊此行",
    "Unfold line": "展開此行",
    "Folded lines": "已折疊行",
    "Unfolded lines": "已展開行",
    "folded code": "已折疊的程式碼",
    "unfold": "展開",
    "No matches": "找不到符合項目",
    "replaced $ matches": "已取代 $ 個符合項目",
    "replaced match on line $": "已取代第 $ 行的符合項目",
    "to": "到",
    "on line": "行號",
    "Selection deleted": "已刪除選取範圍"
};

const bridge = window.chrome.webview;
let view;
let lineEndings;
let previewEnabled = false;
let previewTimer;
let dirty = false;

// The host asks before closing while the text differs from the HTML it sent.
function reportDirty(state) {
    const changed = !lineEndings.unchanged(state);
    if (changed === dirty) return;
    dirty = changed;
    bridge.postMessage(changed ? "dirty" : "clean");
}

function sendPreview() {
    clearTimeout(previewTimer);
    if (previewEnabled) bridge.postMessage("preview:" + lineEndings.read(view.state));
}

function initialize(source, chinese) {
    const labels = chinese
        ? ["搜尋／取代", "全部折疊", "全部展開", "自動換行", "HTML 原始碼"]
        : ["Find / replace", "Fold all", "Unfold all", "Word wrap", "HTML source"];
    document.documentElement.lang = chinese ? "zh-Hant" : "en";

    lineEndings = preserveLineEndings(source);
    const wrap = new Compartment();
    view = new EditorView({
        parent: document.getElementById("editor"),
        state: EditorState.create({
            doc: source,
            extensions: [
                basicSetup,
                html(),
                EditorState.phrases.of(chinese ? zhPhrases : {}),
                EditorView.contentAttributes.of({ "aria-label": labels[4], spellcheck: "false" }),
                EditorView.theme({
                    "&": { height: "100%" },
                    ".cm-scroller": { overflow: "auto" }
                }),
                lineEndings.extension,
                wrap.of([]),
                EditorView.updateListener.of(update => {
                    if (update.docChanged) reportDirty(update.state);
                    if (update.docChanged && previewEnabled) {
                        clearTimeout(previewTimer);
                        previewTimer = setTimeout(sendPreview, 200);
                    }
                })
            ]
        })
    });

    function addButton(label, action) {
        const button = document.createElement("button");
        button.type = "button";
        button.textContent = label;
        button.addEventListener("click", action);
        document.getElementById("toolbar").append(button);
        return button;
    }

    addButton(labels[0], () => openSearchPanel(view));
    addButton(labels[1], () => { foldAll(view); view.focus(); });
    addButton(labels[2], () => { unfoldAll(view); view.focus(); });
    const wrapButton = addButton(labels[3], () => {
        const enabled = wrapButton.getAttribute("aria-pressed") !== "true";
        wrapButton.setAttribute("aria-pressed", String(enabled));
        view.dispatch({ effects: wrap.reconfigure(enabled ? EditorView.lineWrapping : []) });
        view.focus();
    });
    wrapButton.setAttribute("aria-pressed", "false");
    // CodeMirror consumes Escape when it closes a panel or a completion list; any other Escape asks to close.
    document.addEventListener("keydown", event => {
        if (event.key !== "Escape" || event.defaultPrevented || event.isComposing || view.composing) return;
        event.preventDefault();
        bridge.postMessage("cancel");
    });
    view.focus();
    bridge.postMessage("loaded");
}

bridge.addEventListener("message", ({ data }) => {
    if (data.type === "load" && !view) {
        initialize(data.html, data.chinese);
        return;
    }
    if (!view) return;
    if (data.type === "accept") bridge.postMessage("accept:" + lineEndings.read(view.state));
    if (data.type === "preview") {
        previewEnabled = data.enabled;
        sendPreview();
    }
});
bridge.postMessage("ready");
