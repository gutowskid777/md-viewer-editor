// Live preview: Markdown renders in place, and the source of whatever you are editing shows up
// inline. The document text is never transformed; this file only decorates it.
import { EditorState, StateEffect, StateField, Range, Extension, Text } from "@codemirror/state";
import { Decoration, DecorationSet, EditorView } from "@codemirror/view";
import { syntaxTree } from "@codemirror/language";
import type { SyntaxNode } from "@lezer/common";
import {
  BulletWidget, CheckboxWidget, FenceLabelWidget, FrontMatterWidget, HrWidget, ImageWidget,
  LiveOptions, MathWidget, MermaidWidget, OrderWidget, SpacerWidget, TableWidget,
} from "./widgets";

/** Set once the user clicks or types, so a freshly opened file shows fully rendered. */
export const enableReveal = StateEffect.define<boolean>();
export const revealField = StateField.define<boolean>({
  create: () => false,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(enableReveal)) v = e.value;
    if (!v && tr.selection && tr.isUserEvent("select")) v = true;
    if (!v && tr.docChanged && (tr.isUserEvent("input") || tr.isUserEvent("delete"))) v = true;
    return v;
  },
});

export const setDark = StateEffect.define<boolean>();
export const darkField = StateField.define<boolean>({
  create: () => false,
  update(v, tr) {
    for (const e of tr.effects) if (e.is(setDark)) v = e.value;
    return v;
  },
});

const hide = Decoration.replace({});
const sampleGuard = Decoration.mark({ class: "ink-m" });
const ODD_METRICS = / (ink-h|ink-code-line|ink-source-line|ink-table-src|ink-html-line|ink-ref-line|ink-collapsed|ink-hr-line) /;
const line = (cls: string) => Decoration.line({ class: cls });
const mark = (cls: string, attrs?: Record<string, string>) => Decoration.mark({ class: cls, attributes: attrs });

interface Ctx {
  state: EditorState;
  doc: Text;
  sel: { from: number; to: number }[];
  reveal: boolean;
  out: Range<Decoration>[];
  lineClasses: Map<number, Set<string>>;
  lineStyles: Map<number, string>;
  opts: LiveOptions;
  dark: boolean;
}

function touches(c: Ctx, from: number, to: number) {
  if (!c.reveal) return false;
  return c.sel.some((r) => r.to >= from && r.from <= to);
}
function lineTouched(c: Ctx, pos: number) {
  const l = c.doc.lineAt(pos);
  return touches(c, l.from, l.to);
}
function addLineClass(c: Ctx, pos: number, cls: string) {
  const from = c.doc.lineAt(pos).from;
  let s = c.lineClasses.get(from);
  if (!s) c.lineClasses.set(from, (s = new Set()));
  s.add(cls);
}
function eachLine(c: Ctx, from: number, to: number, fn: (lineFrom: number, idx: number, n: number) => void) {
  const first = c.doc.lineAt(from).number;
  const last = c.doc.lineAt(Math.max(from, to)).number;
  for (let n = first; n <= last; n++) fn(c.doc.line(n).from, n - first, last - first + 1);
}
function hideRange(c: Ctx, from: number, to: number) {
  if (to > from) c.out.push(hide.range(from, to));
}
/** Hide a mark plus one following space, e.g. "# " or "> ". */
function hideMarkAndSpace(c: Ctx, from: number, to: number) {
  const next = c.doc.sliceString(to, to + 1);
  hideRange(c, from, next === " " || next === "\t" ? to + 1 : to);
}
/** True when the block starts at the beginning of its line (only whitespace before it). */
function startsLine(c: Ctx, pos: number) {
  const l = c.doc.lineAt(pos);
  return /^\s*$/.test(c.doc.sliceString(l.from, pos));
}
/** Replace whole lines from..to with a block widget. */
function blockReplace(c: Ctx, from: number, to: number, widget: any) {
  const a = c.doc.lineAt(from).from;
  const b = c.doc.lineAt(to).to;
  c.out.push(Decoration.replace({ widget, block: true }).range(a, b));
}

function listDepth(node: SyntaxNode) {
  let d = -1;
  for (let p: SyntaxNode | null = node; p; p = p.parent) if (p.name === "BulletList" || p.name === "OrderedList") d++;
  return Math.max(0, d);
}

function handleListItem(c: Ctx, item: SyntaxNode) {
  const markNode = item.getChild("ListMark");
  if (!markNode) return;
  const l = c.doc.lineAt(markNode.from);
  const before = c.doc.sliceString(l.from, markNode.from);
  if (!/^\s*$/.test(before)) return; // inside a blockquote or similar: leave the source alone
  const depth = listDepth(item);
  const task = item.getChild("Task");
  const taskMarker = task?.getChild("TaskMarker");
  const ordered = item.parent?.name === "OrderedList";
  let prefixEnd = markNode.to;
  const after = c.doc.sliceString(markNode.to, markNode.to + 1);
  if (after === " ") prefixEnd++;
  if (taskMarker) {
    prefixEnd = taskMarker.to;
    if (c.doc.sliceString(prefixEnd, prefixEnd + 1) === " ") prefixEnd++;
  }
  // Rendered unless the cursor sits inside the marker itself.
  const editingPrefix = touches(c, l.from, prefixEnd) && c.sel.some((r) => r.from < prefixEnd && r.to >= l.from);
  if (taskMarker) {
    const checked = /x/i.test(c.doc.sliceString(taskMarker.from, taskMarker.to));
    if (checked) {
      const textEnd = c.doc.lineAt(taskMarker.to).to;
      if (textEnd > prefixEnd) c.out.push(mark("ink-task-done").range(prefixEnd, textEnd));
    }
  }
  if (editingPrefix) return;
  const units = depth + 1;
  c.lineStyles.set(l.from, `padding-left: calc(var(--list-unit) * ${units} + 6px); text-indent: calc(var(--list-unit) * -${units});`);
  addLineClass(c, l.from, "ink-li");
  if (before.length) c.out.push(Decoration.replace({ widget: new SpacerWidget(depth) }).range(l.from, markNode.from));
  else if (depth) c.out.push(Decoration.widget({ widget: new SpacerWidget(depth), side: -1 }).range(l.from));
  if (taskMarker) {
    c.out.push(Decoration.replace({}).range(markNode.from, taskMarker.from));
    c.out.push(Decoration.replace({ widget: new CheckboxWidget(/x/i.test(c.doc.sliceString(taskMarker.from, taskMarker.to))) }).range(taskMarker.from, prefixEnd));
  } else if (ordered) {
    c.out.push(Decoration.replace({ widget: new OrderWidget(c.doc.sliceString(markNode.from, markNode.to)) }).range(markNode.from, prefixEnd));
  } else {
    c.out.push(Decoration.replace({ widget: new BulletWidget(depth) }).range(markNode.from, prefixEnd));
  }
  // Continuation lines of this item (wrapped paragraphs, indented text) line up with the text.
  const firstLine = l.number;
  const lastLine = c.doc.lineAt(item.to).number;
  for (let n = firstLine + 1; n <= lastLine; n++) {
    const ln = c.doc.line(n);
    const m = /^[ \t]+/.exec(ln.text);
    if (!m || !ln.text.trim()) continue;
    // Skip lines that start a nested item; they handle themselves.
    if (/^\s*([-*+]|\d+[.)])(\s|$)/.test(ln.text)) continue;
    if (touches(c, ln.from, ln.to)) continue;
    c.out.push(Decoration.replace({ widget: new SpacerWidget(units) }).range(ln.from, ln.from + m[0].length));
  }
}

function linkTarget(c: Ctx, node: SyntaxNode): string | null {
  const url = node.getChild("URL");
  if (url) return c.doc.sliceString(url.from, url.to).replace(/^<|>$/g, "");
  return null;
}

function build(state: EditorState, opts: LiveOptions): DecorationSet {
  const c: Ctx = {
    state,
    doc: state.doc,
    sel: state.selection.ranges.map((r) => ({ from: r.from, to: r.to })),
    reveal: state.field(revealField, false) ?? true,
    out: [],
    lineClasses: new Map(),
    lineStyles: new Map(),
    opts,
    dark: state.field(darkField, false) ?? false,
  };
  const tree = syntaxTree(state);
  tree.iterate({
    enter: (ref) => {
      const node = ref.node;
      const { from, to } = ref;
      const name = ref.name;
      if (name.startsWith("ATXHeading")) {
        const level = Number(name.slice(10)) || 1;
        addLineClass(c, from, `ink-h ink-h${level}`);
        if (!lineTouched(c, from)) {
          for (let m = node.firstChild; m; m = m.nextSibling) {
            if (m.name !== "HeaderMark") continue;
            if (m.from === from) hideMarkAndSpace(c, m.from, m.to);
            else {
              // closing #s: hide with the space before them
              let s = m.from;
              while (s > from && /\s/.test(c.doc.sliceString(s - 1, s))) s--;
              hideRange(c, s, m.to);
            }
          }
        }
        return;
      }
      if (name === "SetextHeading1" || name === "SetextHeading2") {
        const level = name.endsWith("1") ? 1 : 2;
        const underline = node.getChild("HeaderMark");
        const active = touches(c, from, to);
        eachLine(c, from, underline ? underline.from - 1 : to, (lf) => addLineClass(c, lf, `ink-h ink-h${level}`));
        if (underline && !active) {
          addLineClass(c, underline.from, "ink-collapsed");
          hideRange(c, underline.from, underline.to);
        }
        return;
      }
      switch (name) {
        case "FrontMatter": {
          if (!touches(c, from, to)) {
            blockReplace(c, from, to, new FrontMatterWidget(c.doc.sliceString(from, to)));
            return false;
          }
          eachLine(c, from, to, (lf) => addLineClass(c, lf, "ink-source-line"));
          return false;
        }
        case "Emphasis":
        case "StrongEmphasis":
        case "Strikethrough":
        case "InlineCode": {
          const cls = { Emphasis: "ink-em", StrongEmphasis: "ink-strong", Strikethrough: "ink-strike", InlineCode: "ink-icode" }[name]!;
          c.out.push(mark(cls).range(from, to));
          if (!touches(c, from, to)) {
            for (let m = node.firstChild; m; m = m.nextSibling) {
              if (m.name === "EmphasisMark" || m.name === "StrikethroughMark" || m.name === "CodeMark") hideRange(c, m.from, m.to);
            }
          } else {
            for (let m = node.firstChild; m; m = m.nextSibling) {
              if (m.name === "EmphasisMark" || m.name === "StrikethroughMark" || m.name === "CodeMark") c.out.push(mark("ink-syntax").range(m.from, m.to));
            }
          }
          return name !== "InlineCode";
        }
        case "Link": {
          const href = linkTarget(c, node);
          const marks = node.getChildren("LinkMark");
          const hasLabel = !!node.getChild("LinkLabel");
          if (!href && !hasLabel) return; // plain [brackets]
          const textFrom = marks[0] ? marks[0].to : from;
          const textTo = marks[1] ? marks[1].from : to;
          if (textTo > textFrom) c.out.push(mark("ink-link", { "data-href": href ?? "", title: href ?? "" }).range(textFrom, textTo));
          if (!touches(c, from, to) && marks.length >= 2) {
            hideRange(c, from, textFrom);
            hideRange(c, textTo, to);
          } else {
            c.out.push(mark("ink-syntax").range(textTo, to));
          }
          return;
        }
        case "Image": {
          const href = linkTarget(c, node);
          const marks = node.getChildren("LinkMark");
          const alt = marks.length >= 2 ? c.doc.sliceString(marks[0].to, marks[1].from) : "";
          if (!href) return;
          if (!touches(c, from, to)) {
            c.out.push(Decoration.replace({ widget: new ImageWidget(href, alt, opts, false) }).range(from, to));
          } else {
            c.out.push(mark("ink-syntax").range(from, to));
            c.out.push(Decoration.widget({ widget: new ImageWidget(href, alt, opts, true), side: 1 }).range(to));
          }
          return false;
        }
        case "Autolink": {
          const href = linkTarget(c, node);
          if (href) c.out.push(mark("ink-link", { "data-href": href }).range(from, to));
          if (!touches(c, from, to)) for (const m of node.getChildren("LinkMark")) hideRange(c, m.from, m.to);
          return false;
        }
        case "URL": {
          const parent = node.parent?.name;
          if (parent === "Link" || parent === "Image" || parent === "LinkReference" || parent === "Autolink") return;
          const href = c.doc.sliceString(from, to);
          c.out.push(mark("ink-link", { "data-href": href }).range(from, to));
          return;
        }
        case "Blockquote": {
          eachLine(c, from, to, (lf) => addLineClass(c, lf, "ink-quote"));
          return;
        }
        case "QuoteMark": {
          if (!lineTouched(c, from)) hideMarkAndSpace(c, from, to);
          else c.out.push(mark("ink-syntax").range(from, to));
          return;
        }
        case "ListItem": {
          handleListItem(c, node);
          return;
        }
        case "HorizontalRule": {
          if (!lineTouched(c, from) && startsLine(c, from)) {
            addLineClass(c, from, "ink-hr-line");
            c.out.push(Decoration.replace({ widget: new HrWidget() }).range(from, to));
          }
          return;
        }
        case "FencedCode": {
          const info = node.getChild("CodeInfo");
          const lang = info ? c.doc.sliceString(info.from, info.to).trim().split(/\s+/)[0] : "";
          const active = touches(c, from, to);
          if (lang.toLowerCase() === "mermaid" && !active && startsLine(c, from)) {
            const text = node.getChild("CodeText");
            const code = text ? c.doc.sliceString(text.from, text.to) : "";
            blockReplace(c, from, to, new MermaidWidget(code, c.dark));
            return false;
          }
          const marks = node.getChildren("CodeMark");
          const firstLine = c.doc.lineAt(from);
          const lastLine = c.doc.lineAt(to);
          const closed = marks.length >= 2 && lastLine.number > firstLine.number;
          eachLine(c, from, to, (lf, i, n) => {
            let cls = "ink-code-line";
            if (i === 0) cls += " ink-code-first";
            if (i === n - 1) cls += " ink-code-last";
            addLineClass(c, lf, cls);
          });
          if (!active) {
            addLineClass(c, from, "ink-fence-line");
            hideRange(c, firstLine.from + (firstLine.text.length - firstLine.text.trimStart().length), firstLine.to);
            if (lang) c.out.push(Decoration.widget({ widget: new FenceLabelWidget(lang), side: 1 }).range(firstLine.to));
            if (closed) {
              addLineClass(c, lastLine.from, "ink-fence-line ink-fence-end");
              hideRange(c, lastLine.from + (lastLine.text.length - lastLine.text.trimStart().length), lastLine.to);
            }
          } else {
            for (const m of marks) c.out.push(mark("ink-syntax").range(m.from, m.to));
            if (info) c.out.push(mark("ink-syntax").range(info.from, info.to));
          }
          return false;
        }
        case "CodeBlock": {
          eachLine(c, from, to, (lf, i, n) => {
            let cls = "ink-code-line";
            if (i === 0) cls += " ink-code-first";
            if (i === n - 1) cls += " ink-code-last";
            addLineClass(c, lf, cls);
          });
          return false;
        }
        case "BlockMath": {
          if (!touches(c, from, to) && startsLine(c, from)) {
            const tex = c.doc.sliceString(from, to).replace(/^\s*\$\$/, "").replace(/\$\$\s*$/, "").trim();
            blockReplace(c, from, to, new MathWidget(tex, true));
          } else {
            eachLine(c, from, to, (lf) => addLineClass(c, lf, "ink-source-line"));
          }
          return false;
        }
        case "InlineMath": {
          if (!touches(c, from, to)) {
            c.out.push(Decoration.replace({ widget: new MathWidget(c.doc.sliceString(from + 1, to - 1), false) }).range(from, to));
          } else c.out.push(mark("ink-icode").range(from, to));
          return false;
        }
        case "Table": {
          if (!touches(c, from, to) && startsLine(c, from)) {
            const a = c.doc.lineAt(from).from;
            blockReplace(c, from, to, new TableWidget(c.doc.sliceString(a, c.doc.lineAt(to).to), opts));
            return false;
          }
          eachLine(c, from, to, (lf) => addLineClass(c, lf, "ink-table-src"));
          return false;
        }
        case "HTMLBlock":
        case "CommentBlock": {
          eachLine(c, from, to, (lf) => addLineClass(c, lf, "ink-html-line"));
          return false;
        }
        case "Comment":
        case "HTMLTag": {
          c.out.push(mark("ink-html").range(from, to));
          return false;
        }
        case "Escape": {
          if (!touches(c, from, to)) hideRange(c, from, from + 1);
          return false;
        }
        case "LinkReference": {
          eachLine(c, from, to, (lf) => addLineClass(c, lf, "ink-ref-line"));
          return false;
        }
      }
    },
  });
  // Nothing may decorate the inside of a block that a widget replaces.
  const blocks = c.out.filter((r) => (r.value as any).spec?.block && r.to > r.from).map((r) => [r.from, r.to]);
  if (blocks.length) {
    const inside = (p: number, q: number) => blocks.some(([a, b]) => p >= a && q <= b);
    c.out = c.out.filter((r) => (r.value as any).spec?.block || !inside(r.from, r.to));
    for (const pos of [...c.lineClasses.keys()]) if (inside(pos, pos)) c.lineClasses.delete(pos);
    for (const pos of [...c.lineStyles.keys()]) if (inside(pos, pos)) c.lineStyles.delete(pos);
  }
  // Lines drawn in a different font or size (code, raw table/HTML, setext headings) get an empty mark
  // around their text. CodeMirror estimates off-screen heights from a sample line: the first short
  // plain-text line on screen. If that sample is a code line one moment and body text the next, it
  // throws away every height it knows and the page jumps. Marked lines are never picked as the sample.
  for (const [pos, set] of c.lineClasses) {
    if (!(" " + [...set].join(" ") + " ").match(ODD_METRICS)) continue;
    const l = c.doc.lineAt(pos);
    if (l.to > l.from) c.out.push(sampleGuard.range(l.from, l.to));
  }
  for (const [pos, set] of c.lineClasses) {
    const style = c.lineStyles.get(pos);
    c.out.push(Decoration.line({ class: [...set].join(" "), attributes: style ? { style } : undefined }).range(pos));
  }
  for (const [pos, style] of c.lineStyles) {
    if (!c.lineClasses.has(pos)) c.out.push(Decoration.line({ attributes: { style } }).range(pos));
  }
  return Decoration.set(c.out, true);
}

export function livePreview(opts: LiveOptions): Extension {
  const field = StateField.define<DecorationSet>({
    create: (state) => build(state, opts),
    update(deco, tr) {
      const treeChanged = syntaxTree(tr.state) !== syntaxTree(tr.startState);
      if (tr.docChanged || tr.selection || treeChanged || tr.effects.length) return build(tr.state, opts);
      return deco;
    },
    provide: (f) => EditorView.decorations.from(f),
  });
  return [
    revealField,
    darkField,
    field,
    EditorView.domEventHandlers({
      mousedown(e, view) {
        const a = (e.target as HTMLElement).closest(".ink-link") as HTMLElement | null;
        if (a && (e.metaKey || e.ctrlKey)) {
          e.preventDefault();
          opts.openLink(a.dataset.href || a.textContent || "");
          return true;
        }
        if (!view.state.field(revealField)) view.dispatch({ effects: enableReveal.of(true) });
        return false;
      },
    }),
  ];
}

export { line, mark };
