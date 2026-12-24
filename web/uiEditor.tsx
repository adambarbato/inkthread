import CodeMirror, {
  EditorView,
  type ReactCodeMirrorRef,
} from "@uiw/react-codemirror";
import { markdown } from "@codemirror/lang-markdown";
import { useEffect, useRef } from "react";

const extensions = [markdown()];

export default function Editor({
  source,
  onChange,
  target,
}: {
  source: string;
  onChange: (source: string) => void;
  target?: { line: number };
}) {
  const editor = useRef<ReactCodeMirrorRef>(null);

  function jump(view?: EditorView) {
    if (!view || !target) return;
    const line = view.state.doc.line(
      Math.min(target.line, view.state.doc.lines),
    );
    view.dispatch({
      selection: { anchor: line.from },
      effects: EditorView.scrollIntoView(line.from, { y: "center" }),
    });
    view.dom.scrollIntoView({ block: "center" });
    view.focus();
  }

  useEffect(() => {
    jump(editor.current?.view);
  }, [target]);

  return (
    <CodeMirror
      ref={editor}
      aria-label="Markdown source"
      value={source}
      minHeight="15rem"
      maxHeight="33rem"
      onCreateEditor={jump}
      extensions={extensions}
      onChange={onChange}
      basicSetup={{ foldGutter: false, highlightActiveLine: true }}
    />
  );
}
