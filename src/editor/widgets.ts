// The rendered pieces that stand in for Markdown source when the cursor is elsewhere.
// Clicking any of them puts the cursor back into the source it came from.
import { EditorView, WidgetType } from "@codemirror/view";

export interface LiveOptions {
  resolveImage: (src: string) => string;
  openLink: (href: string) => void;
}

function focusAt(view: EditorView, pos: number) {
  view.dispatch({ selection: { anchor: Math.min(pos, view.state.doc.length) }, scrollIntoView: false, userEvent: "select.pointer" });
  view.focus();
}

/** Put the cursor at (widget start + offset) on mousedown. */
function clickToSource(dom: HTMLElement, view: EditorView, offset: (e: MouseEvent) => number) {
  dom.addEventListener("mousedown", (e) => {
    if ((e.target as HTMLElement).closest("a, input, .ink-nosource")) return;
    e.preventDefault();
    const start = view.posAtDOM(dom);
    focusAt(view, start + offset(e));
  });
}

// Real heights of block widgets, remembered by content. CodeMirror asks a widget for its height before
// it is drawn (to lay out the parts of the page that are off screen); a good answer means nothing jumps
// when the widget is finally drawn. First time: an estimate. After that: the measured height.
const heights = new Map<string, number>();
const sizeWatch = typeof ResizeObserver === "undefined" ? null : new ResizeObserver((entries) => {
  for (const e of entries) {
    const el = e.target as HTMLElement;
    const key = (el as any).__inkKey as string | undefined;
    const h = el.getBoundingClientRect().height;
    if (key && h > 0) heights.set(key, h);
  }
});
function remember(el: HTMLElement, key: string) {
  (el as any).__inkKey = key;
  if (heights.size > 2000) heights.clear();
  sizeWatch?.observe(el);
}
function known(key: string, fallback: number) { return heights.get(key) ?? fallback; }

export class BulletWidget extends WidgetType {
  constructor(readonly depth: number) { super(); }
  eq(o: BulletWidget) { return o.depth === this.depth; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "ink-bullet ink-bullet-" + (this.depth % 3);
    s.setAttribute("aria-hidden", "true");
    return s;
  }
  ignoreEvent() { return false; }
}

export class OrderWidget extends WidgetType {
  constructor(readonly label: string) { super(); }
  eq(o: OrderWidget) { return o.label === this.label; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "ink-order";
    s.textContent = this.label;
    return s;
  }
  ignoreEvent() { return false; }
}

export class SpacerWidget extends WidgetType {
  constructor(readonly units: number) { super(); }
  eq(o: SpacerWidget) { return o.units === this.units; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "ink-spacer";
    s.style.width = `calc(var(--list-unit) * ${this.units})`;
    return s;
  }
  ignoreEvent() { return false; }
}

export class CheckboxWidget extends WidgetType {
  constructor(readonly checked: boolean) { super(); }
  eq(o: CheckboxWidget) { return o.checked === this.checked; }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = "ink-check-wrap";
    const box = document.createElement("span");
    box.className = "ink-check" + (this.checked ? " checked" : "");
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.checked));
    wrap.appendChild(box);
    wrap.addEventListener("mousedown", (e) => {
      e.preventDefault();
      e.stopPropagation();
      if (view.state.readOnly) return;
      const pos = view.posAtDOM(wrap);
      const text = view.state.doc.sliceString(pos, pos + 3);
      if (!/^\[[ xX]\]$/.test(text)) return;
      view.dispatch({ changes: { from: pos + 1, to: pos + 2, insert: this.checked ? " " : "x" }, userEvent: "input.toggle" });
    });
    return wrap;
  }
  ignoreEvent() { return true; }
}

export class HrWidget extends WidgetType {
  eq() { return true; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "ink-hr";
    return s;
  }
  ignoreEvent() { return false; }
}

export class FenceLabelWidget extends WidgetType {
  constructor(readonly lang: string) { super(); }
  eq(o: FenceLabelWidget) { return o.lang === this.lang; }
  toDOM() {
    const s = document.createElement("span");
    s.className = "ink-fence-label";
    s.textContent = this.lang;
    return s;
  }
  ignoreEvent() { return false; }
}

export class ImageWidget extends WidgetType {
  constructor(readonly src: string, readonly alt: string, readonly opts: LiveOptions, readonly below: boolean) { super(); }
  eq(o: ImageWidget) { return o.src === this.src && o.alt === this.alt && o.below === this.below; }
  toDOM(view: EditorView) {
    const wrap = document.createElement("span");
    wrap.className = "ink-image" + (this.below ? " below" : "");
    const img = document.createElement("img");
    img.alt = this.alt;
    img.title = this.alt || this.src;
    img.src = this.opts.resolveImage(this.src);
    img.draggable = false;
    img.onerror = () => {
      wrap.classList.add("broken");
      wrap.textContent = "Image not found: " + this.src;
    };
    img.onload = () => view.requestMeasure();
    wrap.appendChild(img);
    if (!this.below) clickToSource(wrap, view, () => 2);
    return wrap;
  }
  get estimatedHeight() { return 240; }
  ignoreEvent() { return !this.below; }
}

// ----- Tables -----

export interface TableModel {
  align: ("left" | "center" | "right" | null)[];
  rows: { cells: { text: string; offset: number }[]; header: boolean }[];
}

/** Parse a GFM pipe table (source text) into cells, keeping each cell's offset in the source. */
export function parseTable(src: string): TableModel {
  const lines = src.split("\n");
  const rows: TableModel["rows"] = [];
  let align: TableModel["align"] = [];
  let offset = 0;
  lines.forEach((line, i) => {
    const cells: { text: string; offset: number }[] = [];
    let s = line;
    let base = offset;
    const lead = s.match(/^\s*\|?/)![0];
    base += lead.length;
    s = s.slice(lead.length);
    let cur = "";
    let curStart = base;
    let j = 0;
    while (j < s.length) {
      const c = s[j];
      if (c === "\\" && j + 1 < s.length) { cur += s[j] + s[j + 1]; j += 2; continue; }
      if (c === "`") {
        const close = s.indexOf("`", j + 1);
        if (close > 0) { cur += s.slice(j, close + 1); j = close + 1; continue; }
      }
      if (c === "|") {
        cells.push({ text: cur, offset: curStart });
        cur = "";
        curStart = base + j + 1;
        j++;
        continue;
      }
      cur += c;
      j++;
    }
    if (cur.trim() !== "" || cells.length === 0) cells.push({ text: cur, offset: curStart });
    const trimmed = cells.map((c) => {
      const lead2 = c.text.length - c.text.trimStart().length;
      return { text: c.text.trim(), offset: c.offset + lead2 };
    });
    if (i === 1 && trimmed.every((c) => /^:?-+:?$/.test(c.text))) {
      align = trimmed.map((c) => {
        const l = c.text.startsWith(":");
        const r = c.text.endsWith(":");
        return l && r ? "center" : r ? "right" : l ? "left" : null;
      });
    } else if (line.trim() !== "") {
      rows.push({ cells: trimmed, header: i === 0 });
    }
    offset += line.length + 1;
  });
  return { align, rows };
}

/** Render a tiny subset of inline Markdown inside table cells and front matter. */
export function inlineHtml(md: string): string {
  const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  const parts: string[] = [];
  const re = /(`+)([\s\S]*?)\1/g;
  let last = 0;
  let m: RegExpExecArray | null;
  while ((m = re.exec(md))) {
    parts.push(fmt(esc(md.slice(last, m.index))));
    parts.push(`<code>${esc(m[2])}</code>`);
    last = m.index + m[0].length;
  }
  parts.push(fmt(esc(md.slice(last))));
  return parts.join("");
  function fmt(t: string) {
    return t
      .replace(/\\\|/g, "|")
      .replace(/!\[([^\]]*)\]\(([^)\s]+)[^)]*\)/g, (_m, a) => `<span class="ink-cell-img">[${a || "image"}]</span>`)
      .replace(/\[([^\]]+)\]\(([^)\s]+)[^)]*\)/g, (_m, a, h) => `<a class="ink-link" data-href="${h}">${a}</a>`)
      .replace(/\*\*([^*]+)\*\*|__([^_]+)__/g, (_m, a, b) => `<strong>${a ?? b}</strong>`)
      .replace(/(^|[^*\w])\*([^*\s][^*]*)\*/g, (_m, p, a) => `${p}<em>${a}</em>`)
      .replace(/(^|[^_\w])_([^_\s][^_]*)_(?!\w)/g, (_m, p, a) => `${p}<em>${a}</em>`)
      .replace(/~~([^~]+)~~/g, "<del>$1</del>")
      .replace(/&lt;br\s*\/?&gt;/gi, "<br>");
  }
}

export class TableWidget extends WidgetType {
  constructor(readonly src: string, readonly opts: LiveOptions) { super(); }
  eq(o: TableWidget) { return o.src === this.src; }
  toDOM(view: EditorView) {
    const model = parseTable(this.src);
    const wrap = document.createElement("div");
    wrap.className = "ink-block ink-table-wrap";
    const table = document.createElement("table");
    table.className = "ink-table";
    const thead = document.createElement("thead");
    const tbody = document.createElement("tbody");
    for (const row of model.rows) {
      const tr = document.createElement("tr");
      row.cells.forEach((cell, ci) => {
        const td = document.createElement(row.header ? "th" : "td");
        td.innerHTML = inlineHtml(cell.text) || "&nbsp;";
        const a = model.align[ci];
        if (a) td.style.textAlign = a;
        td.dataset.offset = String(cell.offset + cell.text.length);
        tr.appendChild(td);
      });
      (row.header ? thead : tbody).appendChild(tr);
    }
    table.append(thead, tbody);
    wrap.appendChild(table);
    wrap.addEventListener("click", (e) => {
      const a = (e.target as HTMLElement).closest("a.ink-link") as HTMLElement | null;
      if (a && (e.metaKey || e.ctrlKey)) { e.preventDefault(); this.opts.openLink(a.dataset.href || ""); }
    });
    clickToSource(wrap, view, (e) => {
      const cell = (e.target as HTMLElement).closest("td,th") as HTMLElement | null;
      return cell ? Number(cell.dataset.offset) : 0;
    });
    remember(wrap, "tb:" + this.src);
    return wrap;
  }
  get estimatedHeight() { return known("tb:" + this.src, (this.src.split("\n").length - 1) * 36 + 16); }
  ignoreEvent() { return true; }
}

// ----- Math (KaTeX, loaded on first use) -----

let katexP: Promise<any> | null = null;
function loadKatex() {
  katexP ??= Promise.all([import("katex"), import("katex/dist/katex.min.css")]).then(([k]) => k.default);
  return katexP;
}

export class MathWidget extends WidgetType {
  constructor(readonly tex: string, readonly display: boolean) { super(); }
  eq(o: MathWidget) { return o.tex === this.tex && o.display === this.display; }
  toDOM(view: EditorView) {
    const el = document.createElement(this.display ? "div" : "span");
    el.className = this.display ? "ink-block ink-math-block" : "ink-math-inline";
    el.textContent = this.tex;
    loadKatex().then((katex) => {
      try {
        katex.render(this.tex, el, { displayMode: this.display, throwOnError: false, output: "html" });
      } catch (err) {
        el.textContent = String(err);
        el.classList.add("ink-error");
      }
      view.requestMeasure();
    });
    clickToSource(el, view, () => (this.display ? 3 : 1));
    if (this.display) remember(el, "mx:" + this.tex);
    return el;
  }
  get estimatedHeight() { return this.display ? known("mx:" + this.tex, 60) : -1; }
  ignoreEvent() { return true; }
}

// ----- Mermaid (loaded on first use) -----

let mermaidP: Promise<any> | null = null;
let mermaidTheme = "";
let mermaidSeq = 0;
async function loadMermaid(dark: boolean) {
  mermaidP ??= import("mermaid").then((m) => m.default);
  const mermaid = await mermaidP;
  const theme = dark ? "dark" : "neutral";
  if (theme !== mermaidTheme) {
    mermaid.initialize({ startOnLoad: false, theme, securityLevel: "strict", fontFamily: "inherit" });
    mermaidTheme = theme;
  }
  return mermaid;
}

export class MermaidWidget extends WidgetType {
  constructor(readonly code: string, readonly dark: boolean) { super(); }
  eq(o: MermaidWidget) { return o.code === this.code && o.dark === this.dark; }
  toDOM(view: EditorView) {
    const el = document.createElement("div");
    el.className = "ink-block ink-mermaid";
    el.textContent = "Rendering diagram...";
    loadMermaid(this.dark).then(async (mermaid) => {
      try {
        const { svg } = await mermaid.render("ink-mmd-" + ++mermaidSeq, this.code);
        el.innerHTML = svg;
      } catch (err: any) {
        el.textContent = "Diagram error: " + (err?.message ?? String(err)).split("\n")[0];
        el.classList.add("ink-error");
      }
      view.requestMeasure();
    });
    clickToSource(el, view, () => 4);
    remember(el, "mm:" + this.dark + this.code);
    return el;
  }
  get estimatedHeight() { return known("mm:" + this.dark + this.code, 220); }
  ignoreEvent() { return true; }
}

export class FrontMatterWidget extends WidgetType {
  constructor(readonly src: string) { super(); }
  eq(o: FrontMatterWidget) { return o.src === this.src; }
  toDOM(view: EditorView) {
    const wrap = document.createElement("div");
    wrap.className = "ink-block ink-frontmatter-wrap";
    const el = document.createElement("div");
    el.className = "ink-frontmatter";
    wrap.appendChild(el);
    const body = this.src.split("\n").slice(1, -1);
    const dl = document.createElement("dl");
    for (const line of body) {
      const m = line.match(/^([^:]+):\s*(.*)$/);
      if (m && !/^\s/.test(line)) {
        const dt = document.createElement("dt");
        dt.textContent = m[1].trim();
        const dd = document.createElement("dd");
        dd.textContent = m[2].replace(/^["']|["']$/g, "");
        dl.append(dt, dd);
      } else if (line.trim()) {
        const dd = document.createElement("dd");
        dd.className = "cont";
        dd.textContent = line.trim();
        dl.append(document.createElement("dt"), dd);
      }
    }
    el.appendChild(dl);
    clickToSource(wrap, view, () => 4);
    remember(wrap, "fm:" + this.src);
    return wrap;
  }
  get estimatedHeight() { return known("fm:" + this.src, this.src.split("\n").length * 22 + 30); }
  ignoreEvent() { return true; }
}
