import { defaultKeymap, history, historyKeymap } from "@codemirror/commands";
import { bracketMatching, HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { EditorState } from "@codemirror/state";
import { languages, type Language } from "./languages";
import { EditorView, highlightActiveLine, keymap, lineNumbers, placeholder } from "@codemirror/view";
import { tags } from "@lezer/highlight";
import { useEffectEvent, useLayoutEffect, useRef } from "react";

const colors = HighlightStyle.define([
  { tag: tags.comment, color: "var(--muted)", fontStyle: "italic" },
  { tag: tags.string, color: "var(--success)" },
  { tag: [tags.keyword, tags.controlKeyword], color: "#d7a4ff" },
  { tag: [tags.standard(tags.variableName), tags.function(tags.variableName), tags.typeName], color: "var(--accent)" },
  { tag: tags.variableName, color: "#82ceff" },
  { tag: [tags.number, tags.bool, tags.atom], color: "#ffca81" },
  { tag: [tags.operator, tags.attributeName], color: "#f499af" },
]);

export function ScriptEditor({ language, code, onChange }: { language: Language; code: string; onChange: (code: string) => void }) {
  const host = useRef<HTMLDivElement>(null);
  const initial = useEffectEvent(() => code);
  const update = useEffectEvent(onChange);
  useLayoutEffect(() => {
    const { label, mode } = languages[language];
    const view = new EditorView({
      parent: host.current!,
      doc: initial(),
      extensions: [
        EditorState.tabSize.of(4), mode, syntaxHighlighting(colors), lineNumbers(), highlightActiveLine(), bracketMatching(),
        history(), keymap.of([...defaultKeymap, ...historyKeymap]),
        EditorView.contentAttributes.of({ "aria-label": label + " code", spellcheck: "false" }),
        placeholder("Write your " + label + " script…"),
        EditorView.updateListener.of(change => {
          if (change.docChanged) update(change.state.doc.toString());
        }),
      ],
    });
    return () => view.destroy();
  }, [language]);
  return <div className="script-editor" ref={host} />;
}
