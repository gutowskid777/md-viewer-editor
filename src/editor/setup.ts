// Builds the CodeMirror editor state for a Markdown, JSON, or plain-text file.
import { Compartment, EditorState, Extension, Text } from "@codemirror/state";
import {
  EditorView, keymap, drawSelection, dropCursor, highlightActiveLine, ViewPlugin, ViewUpdate,
  Decoration, DecorationSet, lineNumbers, rectangularSelection, crosshairCursor,
} from "@codemirror/view";
import { history, defaultKeymap, indentMore, indentLess, insertTab } from "@codemirror/commands";
import { syntaxHighlighting, syntaxTree, foldGutter, foldKeymap, bracketMatching, indentUnit, ensureSyntaxTree } from "@codemirror/language";
import { classHighlighter } from "@lezer/highlight";
import { markdown, markdownLanguage, markdownKeymap } from "@codemirror/lang-markdown";
import { languages } from "@codemirror/language-data";
import { json } from "@codemirror/lang-json";
import { search, searchKeymap, highlightSelectionMatches } from "@codemirror/search";
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete";
import { livePreview } from "./live";

// The app owns Cmd+/ (source mode) and Cmd+I (italic); drop CodeMirror's own bindings for them.
const baseKeymap = defaultKeymap.filter((b) => !["Mod-/", "Mod-i", "Mod-Alt-/", "Shift-Alt-a"].includes(b.key ?? ""));
import { blockMath, frontMatter, inlineMath } from "./mdext";
import { tableTab } from "./commands";
import type { LiveOptions } from "./widgets";

export const previewComp = new Compartment();
export const languageComp = new Compartment();
export const focusComp = new Compartment();
export const typewriterComp = new Compartment();

export type DocKind = "md" | "json" | "text";

export function kindOf(path: string | null): DocKind {
  if (!path) return "md";
  const ext = path.toLowerCase().split(".").pop() || "";
  if (ext === "json") return "json";
  if (["md", "markdown", "mdown", "mkd", "mkdn", "mdtext"].includes(ext)) return "md";
  return "text";
}

export function markdownLang(withInlineMath: boolean) {
  return markdown({
    base: markdownLanguage,
    codeLanguages: languages,
    extensions: withInlineMath ? [frontMatter, blockMath, inlineMath] : [frontMatter, blockMath],
    addKeymap: true,
  });
}

// ----- Focus mode: dim everything except the block being edited -----
const BLOCKS = new Set([
  "Paragraph", "ATXHeading1", "ATXHeading2", "ATXHeading3", "ATXHeading4", "ATXHeading5", "ATXHeading6",
  "SetextHeading1", "SetextHeading2", "FencedCode", "CodeBlock", "Table", "HTMLBlock", "BlockMath",
  "FrontMatter", "HorizontalRule", "CommentBlock", "LinkReference",
]);
const focusPlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    constructor(view: EditorView) { this.decorations = this.build(view); }
    update(u: ViewUpdate) {
      if (u.docChanged || u.selectionSet || u.viewportChanged) this.decorations = this.build(u.view);
    }
    build(view: EditorView) {
      const { state } = view;
      const head = state.selection.main.head;
      let from = state.doc.lineAt(head).from;
      let to = state.doc.lineAt(head).to;
      for (let n: any = syntaxTree(state).resolveInner(head, -1); n; n = n.parent) {
        if (BLOCKS.has(n.name)) { from = n.from; to = n.to; break; }
      }
      const out = [];
      const a = state.doc.lineAt(from).number;
      const b = state.doc.lineAt(to).number;
      for (let i = a; i <= b; i++) out.push(Decoration.line({ class: "ink-focus-on" }).range(state.doc.line(i).from));
      return Decoration.set(out);
    }
  },
  { decorations: (v) => v.decorations },
);
export const focusExt: Extension = [focusPlugin, EditorView.editorAttributes.of({ class: "focus-mode" })];

// ----- Typewriter mode: keep the caret line in the middle of the window -----
export const typewriterExt: Extension = [
  EditorState.transactionExtender.of((tr) =>
    tr.selection || tr.docChanged
      ? { effects: EditorView.scrollIntoView(tr.newSelection.main.head, { y: "center" }) }
      : null,
  ),
  EditorView.editorAttributes.of({ class: "typewriter-mode" }),
];

export interface StateOptions {
  text: string;
  sep: "\n" | "\r\n";
  kind: DocKind;
  readOnly: boolean;
  source: boolean;
  focus: boolean;
  typewriter: boolean;
  inlineMath: boolean;
  live: LiveOptions;
  extra: Extension[];
}

export function createState(o: StateOptions): EditorState {
  const base: Extension[] = [
    EditorState.lineSeparator.of(o.sep),
    history(),
    drawSelection(),
    dropCursor(),
    EditorView.lineWrapping,
    syntaxHighlighting(classHighlighter),
    search({ top: true }),
    highlightSelectionMatches(),
    EditorState.allowMultipleSelections.of(true),
    rectangularSelection(),
    crosshairCursor(),
    indentUnit.of("  "),
    EditorView.contentAttributes.of({ spellcheck: o.kind === "md" ? "true" : "false", autocorrect: "off", autocapitalize: "off" }),
    ...o.extra,
  ];
  if (o.sep === "\r\n") base.push(EditorView.clipboardInputFilter.of((t) => t.replace(/\r?\n/g, "\r\n")));
  if (o.readOnly) base.push(EditorState.readOnly.of(true));

  if (o.kind === "json") {
    base.push(
      json(),
      lineNumbers(),
      foldGutter({ openText: "▾", closedText: "▸" }),
      bracketMatching(),
      highlightActiveLine(),
      keymap.of([...foldKeymap, ...searchKeymap, ...baseKeymap]),
      EditorView.editorAttributes.of({ class: "kind-json" }),
    );
  } else if (o.kind === "text") {
    base.push(keymap.of([...searchKeymap, ...baseKeymap]), EditorView.editorAttributes.of({ class: "kind-text source-mode" }));
  } else {
    base.push(
      languageComp.of(markdownLang(o.inlineMath)),
      previewComp.of(o.source ? sourceModeExt : livePreview(o.live)),
      focusComp.of(o.focus ? focusExt : []),
      typewriterComp.of(o.typewriter ? typewriterExt : []),
      closeBrackets(),
      EditorState.languageData.of(() => [{ closeBrackets: { brackets: ["(", "[", "{", "`"] } }]),
      keymap.of([
        { key: "Tab", run: (v) => tableTab(v, false) || listIndent(v, true) || insertTab(v) },
        { key: "Shift-Tab", run: (v) => tableTab(v, true) || indentLess(v) },
        ...closeBracketsKeymap,
        ...markdownKeymap,
        ...searchKeymap,
        ...baseKeymap,
      ]),
      EditorView.editorAttributes.of({ class: "kind-md" }),
    );
  }
  const state = EditorState.create({ doc: o.text, extensions: base });
  ensureSyntaxTree(state, state.doc.length, 400);
  return state;
}

export const sourceModeExt: Extension = EditorView.editorAttributes.of({ class: "source-mode" });

function listIndent(view: EditorView, _forward: boolean) {
  const line = view.state.doc.lineAt(view.state.selection.main.head);
  if (/^\s*([-*+]|\d+[.)])\s/.test(line.text) || !view.state.selection.main.empty) return indentMore(view);
  return false;
}

/** The document as file text. sliceDoc joins lines with the file's own line separator
 *  (doc.toString() would always use "\n", which would break CRLF files). */
export function docText(state: EditorState): string {
  return state.sliceDoc(0, state.doc.length);
}

export function sameText(a: Text, b: Text) {
  return a === b || a.eq(b);
}
