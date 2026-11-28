import { StateEffect, StateField } from "@codemirror/state";
import { Decoration, EditorView } from "@codemirror/view";

export const setEditorFindMarks = StateEffect.define<ReturnType<typeof Decoration.set>>();

export const editorFindMarks = StateField.define<ReturnType<typeof Decoration.set>>({
  create: () => Decoration.none,
  update(marks, transaction) {
    marks = marks.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (effect.is(setEditorFindMarks)) marks = effect.value;
    }
    return marks;
  },
  provide: (field) => EditorView.decorations.from(field),
});

export function getEditorViewFromStage(stage: HTMLElement): EditorView | null {
  const dom = stage.querySelector<HTMLElement>(".cm-editor");
  return dom ? EditorView.findFromDOM(dom) : null;
}

export function applyEditorFindMarks(
  editor: EditorView,
  ranges: Array<{ from: number; to: number }>,
  active: number
): () => void {
  editor.dispatch({
    effects: [
      setEditorFindMarks.of(
        Decoration.set(
          ranges.map(({ from, to }, i) =>
            Decoration.mark({
              class: i === active ? "document-find-current" : "document-find-match",
            }).range(from, to)
          )
        )
      ),
      EditorView.scrollIntoView(ranges[active].from, { y: "center" }),
    ],
  });
  return () => {
    if (editor.dom.isConnected) {
      editor.dispatch({ effects: setEditorFindMarks.of(Decoration.none) });
    }
  };
}
