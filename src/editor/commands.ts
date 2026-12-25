// Formatting commands. Each one edits only the text it touches.
import { EditorSelection, EditorState } from "@codemirror/state";
import { EditorView } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";

export function toggleWrap(view: EditorView, markText: string): boolean {
  const { state } = view;
  const n = markText.length;
  const tr = state.changeByRange((range) => {
    const before = state.sliceDoc(range.from - n, range.from);
    const after = state.sliceDoc(range.to, range.to + n);
    if (before === markText && after === markText) {
      return {
        changes: [{ from: range.from - n, to: range.from }, { from: range.to, to: range.to + n }],
        range: EditorSelection.range(range.from - n, range.to - n),
      };
    }
    const inner = state.sliceDoc(range.from, range.to);
    if (inner.length >= 2 * n && inner.startsWith(markText) && inner.endsWith(markText)) {
      return {
        changes: { from: range.from, to: range.to, insert: inner.slice(n, inner.length - n) },
        range: EditorSelection.range(range.from, range.to - 2 * n),
      };
    }
    if (range.empty) {
      // Wrap the word under the cursor, or insert an empty pair.
      const word = state.wordAt(range.head);
      if (word) {
        return {
          changes: [{ from: word.from, insert: markText }, { from: word.to, insert: markText }],
          range: EditorSelection.cursor(range.head + n),
        };
      }
      return { changes: { from: range.from, insert: markText + markText }, range: EditorSelection.cursor(range.from + n) };
    }
    return {
      changes: [{ from: range.from, insert: markText }, { from: range.to, insert: markText }],
      range: EditorSelection.range(range.from + n, range.to + n),
    };
  });
  view.dispatch(state.update(tr, { userEvent: "input.format", scrollIntoView: true }));
  return true;
}

function selectedLines(state: EditorState) {
  const lines = new Set<number>();
  for (const r of state.selection.ranges) {
    const a = state.doc.lineAt(r.from).number;
    const b = state.doc.lineAt(r.to).number;
    for (let i = a; i <= b; i++) lines.add(i);
  }
  return [...lines].sort((x, y) => x - y).map((i) => state.doc.line(i));
}

export function setHeading(view: EditorView, level: number): boolean {
  const changes = selectedLines(view.state).map((line) => {
    const m = /^(\s{0,3})(#{1,6}[ \t]+|#{1,6}$)?/.exec(line.text)!;
    const current = m[2] ? m[2].trim().length : 0;
    const target = current === level ? 0 : level;
    const insert = target ? "#".repeat(target) + " " : "";
    return { from: line.from + m[1].length, to: line.from + m[0].length, insert };
  });
  view.dispatch({ changes, userEvent: "input.format" });
  return true;
}

const LINE_PREFIX: Record<string, { re: RegExp; insert: (i: number) => string }> = {
  ul: { re: /^(\s*)([-*+])[ \t]+(?!\[[ xX]\])/, insert: () => "- " },
  ol: { re: /^(\s*)(\d+[.)])[ \t]+/, insert: (i) => `${i + 1}. ` },
  task: { re: /^(\s*)([-*+][ \t]+\[[ xX]\])[ \t]+/, insert: () => "- [ ] " },
  quote: { re: /^(\s*)(>)[ \t]?/, insert: () => "> " },
};

export function toggleLinePrefix(view: EditorView, kind: keyof typeof LINE_PREFIX): boolean {
  const spec = LINE_PREFIX[kind];
  const lines = selectedLines(view.state).filter((l, _i, all) => all.length === 1 || l.text.trim() !== "");
  const allHave = lines.every((l) => spec.re.test(l.text));
  const anyList = /^(\s*)([-*+]([ \t]+\[[ xX]\])?|\d+[.)])[ \t]+/;
  const changes = lines.map((line, i) => {
    if (allHave) {
      const m = spec.re.exec(line.text)!;
      return { from: line.from + m[1].length, to: line.from + m[0].length, insert: "" };
    }
    const existing = kind === "quote" ? null : anyList.exec(line.text);
    if (existing) return { from: line.from + existing[1].length, to: line.from + existing[0].length, insert: spec.insert(i) };
    const indent = /^\s*/.exec(line.text)![0].length;
    return { from: line.from + indent, insert: spec.insert(i) };
  });
  view.dispatch({ changes, userEvent: "input.format" });
  return true;
}

export function insertBlock(view: EditorView, text: string, cursorOffset: number): boolean {
  const { state } = view;
  const r = state.selection.main;
  const line = state.doc.lineAt(r.head);
  const nl = state.lineBreak;
  const blank = line.text.trim() === "";
  const prefix = blank ? "" : nl + nl;
  const at = blank ? line.from : line.to;
  const body = text.split("\n").join(nl);
  const insert = prefix + body + (state.doc.length > at && !blank ? "" : "");
  view.dispatch({
    changes: { from: at, to: blank ? line.to : at, insert },
    selection: { anchor: at + prefix.length + cursorOffset },
    userEvent: "input.format",
    scrollIntoView: true,
  });
  return true;
}

export function insertLink(view: EditorView): boolean {
  const { state } = view;
  const r = state.selection.main;
  const text = state.sliceDoc(r.from, r.to);
  if (/^https?:\/\/\S+$/.test(text)) {
    view.dispatch({ changes: { from: r.from, to: r.to, insert: `[](${text})` }, selection: { anchor: r.from + 1 }, userEvent: "input.format" });
  } else {
    const insert = `[${text}]()`;
    view.dispatch({ changes: { from: r.from, to: r.to, insert }, selection: { anchor: r.from + insert.length - 1 }, userEvent: "input.format" });
  }
  return true;
}

/** Tab inside a table's source moves to the next cell. */
export function tableTab(view: EditorView, backward: boolean): boolean {
  const { state } = view;
  const pos = state.selection.main.head;
  let node = syntaxTree(state).resolveInner(pos, -1);
  let inTable = false;
  for (let n: any = node; n; n = n.parent) if (n.name === "Table") { inTable = true; break; }
  if (!inTable) return false;
  const line = state.doc.lineAt(pos);
  const pipes: number[] = [];
  for (let i = 0; i < line.text.length; i++) if (line.text[i] === "|" && line.text[i - 1] !== "\\") pipes.push(line.from + i);
  if (!backward) {
    const next = pipes.find((p) => p >= pos);
    const after = next !== undefined ? pipes.find((p) => p > next) : undefined;
    if (next !== undefined && after !== undefined) {
      view.dispatch({ selection: { anchor: next + 2 > after ? after : next + 2 } });
      return true;
    }
    // jump to the next row's first cell
    if (line.number < state.doc.lines) {
      const nl = state.doc.line(line.number + 1);
      if (nl.text.includes("|")) {
        const skip = /^\s*:?-/.test(nl.text.replace(/^\s*\|/, "")) && line.number + 2 <= state.doc.lines ? state.doc.line(line.number + 2) : nl;
        const first = skip.text.indexOf("|");
        view.dispatch({ selection: { anchor: skip.from + (first >= 0 ? first + 2 : 0) } });
        return true;
      }
    }
    return true;
  }
  const prev = [...pipes].reverse().find((p) => p < pos - 1);
  const before = prev !== undefined ? [...pipes].reverse().find((p) => p < prev) : undefined;
  if (before !== undefined) view.dispatch({ selection: { anchor: before + 2 } });
  return true;
}

export const TABLE_TEMPLATE = "| Column | Column |\n| ------ | ------ |\n|        |        |\n";
