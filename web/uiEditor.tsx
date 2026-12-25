import CodeMirror, {
  EditorView,
  type ReactCodeMirrorRef,
} from "@uiw/react-codemirror";
import { markdown } from "@codemirror/lang-markdown";
import { useEffect, useRef } from "react";

const extensions = [markdown()];

function SourceEditor({
  source,
  onChange,
  target,
  theme = "light",
}: {
  source: string;
  onChange: (source: string) => void;
  target?: { line: number };
  theme?: "light" | "dark";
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
      theme={theme}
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

import {
  EditorContent,
  useEditor,
  type Editor as RichEditor,
} from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import { Markdown } from "@tiptap/markdown";
import { unified } from "unified";
import parse from "remark-parse";
import gfm from "remark-gfm";
import { useState } from "react";
import type { Review } from "../src/types";
import { Reader } from "./Reader";

const parser = unified().use(parse).use(gfm);
function split(source: string) {
  const parts: { text: string; editable: boolean; line: number }[] = [];
  let offset = 0;
  for (const block of parser.parse(source).children) {
    const { start, end } = block.position!;
    const text = source.slice(start.offset!, end.offset!);
    if (start.offset! > offset)
      parts.push({
        line: 0,
        text: source.slice(offset, start.offset),
        editable: false,
      });
    const editable =
      ["paragraph", "heading", "blockquote", "list"].includes(block.type) &&
      !/(?:!\[|<|\]\[|\[\^|\[[ xX]\] |\.steps\.json|\.(?:mp4|webm|mmd)\b|["']include["']|\x60\x60\x60)/.test(
        text,
      );
    parts.push({ text, line: start.line, editable });
    offset = end.offset!;
  }
  if (!parts.length) parts.push({ text: source, line: 1, editable: true });
  else if (offset < source.length)
    parts.push({ text: source.slice(offset), line: 0, editable: false });
  return parts;
}
function Prose({
  text,
  change,
  focus,
  activate,
}: {
  text: string;
  change: (value: string) => void;
  focus: boolean;
  activate: (e: RichEditor) => void;
}) {
  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        link: { openOnClick: false, autolink: false },
        trailingNode: false,
      }),
      Markdown,
    ],
    content: text,
    contentType: "markdown",
    onUpdate: ({ editor }) => change(editor.getMarkdown()),
    onFocus: ({ editor }) => activate(editor),
    editorProps: { attributes: { "aria-label": "Edit proposal text" } },
  });
  useEffect(() => {
    if (editor && focus) {
      editor.commands.focus("start");
      editor.view.dom.scrollIntoView({ block: "center" });
    }
  }, [editor, focus]);
  return <EditorContent editor={editor} />;
}

type Props = Parameters<typeof SourceEditor>[0] & {
  visual: boolean;
  review: Review;
  assetUrl: (path: string) => string;
};
export default function Editor(props: Props) {
  const [parts] = useState(() => split(props.source));
  const [active, setActive] = useState<RichEditor>();
  if (!props.visual) return <SourceEditor {...props} />;
  const controls = [
    "Bold",
    "Italic",
    "Strike",
    "Heading",
    "Paragraph",
    "List",
  ] as const;
  return (
    <div className="visual">
      <div className="format-bar" role="toolbar" aria-label="Format text">
        {controls.map((label) => (
          <button
            key={label}
            type="button"
            disabled={!active}
            className="button"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => {
              if (!active) return;
              const chain = active.chain().focus();
              switch (label) {
                case "Bold":
                  chain.toggleBold().run();
                  break;
                case "Italic":
                  chain.toggleItalic().run();
                  break;
                case "Strike":
                  chain.toggleStrike().run();
                  break;
                case "Heading":
                  chain.toggleHeading({ level: 2 }).run();
                  break;
                case "Paragraph":
                  chain.setParagraph().run();
                  break;
                case "List":
                  chain.toggleBulletList().run();
              }
            }}
          >
            {label}
          </button>
        ))}
      </div>
      <div className="reader-document">
        {parts.map((part, i) =>
          !part.line ? null : part.editable ? (
            <Prose
              key={i}
              text={part.text}
              activate={setActive}
              focus={props.target?.line === part.line}
              change={(value) => {
                part.text = value;
                props.onChange(parts.map((p) => p.text).join(""));
              }}
            />
          ) : (
            <div
              key={i}
              className="protected-block"
              title="Switch to Markdown source to change this block"
            >
              <Reader
                review={{ ...props.review, source: part.text }}
                assetUrl={props.assetUrl}
                theme={props.theme}
                onOpen={() => {}}
                onTarget={() => {}}
              />
            </div>
          ),
        )}
      </div>
    </div>
  );
}
