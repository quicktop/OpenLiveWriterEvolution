import { invertedEffects } from "@codemirror/commands";
import { StateEffect, StateField } from "@codemirror/state";

const restoreEndings = StateEffect.define();

// CodeMirror uses one position for each line break. Store the original spelling
// of those breaks separately so editing one line does not rewrite the others.
export function preserveLineEndings(source) {
    const initialEndings = source.match(/\r\n|\r|\n/g) ?? [];
    const preferredEnding = initialEndings[0] ?? "\n";
    const initialDocument = StateField.define({ create: state => state.doc, update: value => value });
    const endings = StateField.define({
        create: () => initialEndings,
        update(previous, transaction) {
            const restored = transaction.effects.filter(effect => effect.is(restoreEndings));
            if (restored.length) return restored[restored.length - 1].value;
            if (!transaction.docChanged) return previous;

            let next;
            let copied = 0;
            transaction.changes.iterChanges((from, to, _fromNew, _toNew, inserted) => {
                const first = transaction.startState.doc.lineAt(from).number - 1;
                const last = transaction.startState.doc.lineAt(to).number - 1;
                if (first === last && inserted.lines === 1) return;
                next ??= [];
                for (let index = copied; index < first; index++) next.push(previous[index]);
                for (let line = 1; line < inserted.lines; line++) next.push(preferredEnding);
                copied = last;
            });
            return next ? next.concat(previous.slice(copied)) : previous;
        }
    });

    return {
        extension: [
            endings,
            initialDocument,
            invertedEffects.of(transaction => transaction.docChanged
                ? [restoreEndings.of(transaction.startState.field(endings))]
                : [])
        ],
        // True when the text, including every line ending, matches the source it opened with.
        unchanged(state) {
            return state.doc.eq(state.field(initialDocument)) && this.read(state) === source;
        },
        read(state) {
            const lines = [];
            const separators = state.field(endings);
            let index = 0;
            for (const line of state.doc.iterLines()) {
                if (index) lines.push(separators[index - 1]);
                lines.push(line);
                index++;
            }
            return lines.join("");
        }
    };
}
