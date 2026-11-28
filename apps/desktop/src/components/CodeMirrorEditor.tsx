import React, { useEffect, useRef } from "react";
import { editorFindMarks } from "./editorFindBridge";
import { Compartment, EditorState } from "@codemirror/state";
import {
  EditorView,
  keymap,
  lineNumbers,
  highlightActiveLine,
  highlightActiveLineGutter,
} from "@codemirror/view";
import {
  defaultKeymap,
  history,
  historyKeymap,
  indentWithTab,
} from "@codemirror/commands";
import { markdown } from "@codemirror/lang-markdown";
import { defaultHighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { oneDark } from "@codemirror/theme-one-dark";
import type { ThemeMode } from "../types";

interface CodeMirrorEditorProps {
  value: string;
  readOnly: boolean;
  theme?: ThemeMode;
  targetLine: number | null;
  onChange: (newValue: string) => void;
  onSaveShortcut: () => void;
}

const lightThemeExtension = [
  syntaxHighlighting(defaultHighlightStyle),
  EditorView.theme({
    "&": { backgroundColor: "var(--bg)", color: "var(--text)" },
    ".cm-activeLine": { backgroundColor: "rgba(74, 92, 168, 0.08)" },
    ".cm-activeLineGutter": { backgroundColor: "var(--hover)" },
  }),
];

const darkThemeExtension = [
  oneDark,
  EditorView.theme({
    "&": { backgroundColor: "var(--bg)" },
    ".cm-gutters": { backgroundColor: "var(--panel)", borderRight: "1px solid var(--line)" },
  }),
];

export const CodeMirrorEditor: React.FC<CodeMirrorEditorProps> = ({
  value,
  readOnly,
  theme = "dark",
  targetLine,
  onChange,
  onSaveShortcut,
}) => {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const lastSyncedValueRef = useRef(value);
  const themeCompartmentRef = useRef(new Compartment());
  const readOnlyCompartmentRef = useRef(new Compartment());
  const onChangeRef = useRef(onChange);
  const onSaveRef = useRef(onSaveShortcut);

  onChangeRef.current = onChange;
  onSaveRef.current = onSaveShortcut;

  useEffect(() => {
    if (!hostRef.current) return;

    const saveKeyBinding = keymap.of([
      {
        key: "Mod-s",
        run: () => {
          onSaveRef.current();
          return true;
        },
      },
    ]);

    const updateListener = EditorView.updateListener.of((update) => {
      if (update.docChanged) {
        const nextText = update.state.doc.toString();
        lastSyncedValueRef.current = nextText;
        onChangeRef.current(nextText);
      }
    });

    lastSyncedValueRef.current = value;

    const state = EditorState.create({
      doc: value,
      extensions: [
        lineNumbers(),
        editorFindMarks,
        highlightActiveLine(),
        highlightActiveLineGutter(),
        history(),
        markdown(),
        themeCompartmentRef.current.of(
          theme === "dark" ? darkThemeExtension : lightThemeExtension
        ),
        EditorView.lineWrapping,
        readOnlyCompartmentRef.current.of(EditorState.readOnly.of(readOnly)),
        saveKeyBinding,
        keymap.of([...defaultKeymap, ...historyKeymap, indentWithTab]),
        updateListener,
      ],
    });

    const view = new EditorView({
      state,
      parent: hostRef.current,
    });

    viewRef.current = view;

    return () => {
      view.destroy();
      viewRef.current = null;
    };
  }, []);

  // Reconfigure theme without destroying editor state/undo history
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: themeCompartmentRef.current.reconfigure(
        theme === "dark" ? darkThemeExtension : lightThemeExtension
      ),
    });
  }, [theme]);

  // Reconfigure readOnly without destroying undo history
  useEffect(() => {
    const view = viewRef.current;
    if (!view) return;
    view.dispatch({
      effects: readOnlyCompartmentRef.current.reconfigure(
        EditorState.readOnly.of(readOnly)
      ),
    });
  }, [readOnly]);

  // Synchronize external value updates (e.g. tab switch or reload from disk)
  useEffect(() => {
    const view = viewRef.current;
    if (!view || value === lastSyncedValueRef.current) return;
    lastSyncedValueRef.current = value;
    const currentText = view.state.doc.toString();
    if (currentText !== value) {
      view.dispatch({
        changes: {
          from: 0,
          to: currentText.length,
          insert: value,
        },
      });
    }
  }, [value]);

  // Scroll to target line if specified
  useEffect(() => {
    const view = viewRef.current;
    if (!view || !targetLine) return;
    const lineCount = view.state.doc.lines;
    const clampedLine = Math.max(1, Math.min(targetLine, lineCount));
    const lineInfo = view.state.doc.line(clampedLine);
    view.dispatch({
      selection: { anchor: lineInfo.from },
      effects: EditorView.scrollIntoView(lineInfo.from, { y: "center" }),
    });
  }, [targetLine]);

  return <div ref={hostRef} className="codemirror-host" />;
};

export default CodeMirrorEditor;
