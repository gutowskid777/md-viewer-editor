// Sidebar: a folder tree and a document outline.
import type { EditorState } from "@codemirror/state";
import { syntaxTree } from "@codemirror/language";
import { backend, Entry } from "../backend";

const SHOW_EXT = /\.(md|markdown|mdown|mkd|mkdn|txt|json)$/i;

export interface Heading { level: number; text: string; from: number }

export function headingsOf(state: EditorState): Heading[] {
  const out: Heading[] = [];
  syntaxTree(state).iterate({
    enter(n) {
      const m = /^(ATX|Setext)Heading(\d)$/.exec(n.name);
      if (m) {
        let text = state.sliceDoc(n.from, n.to);
        if (m[1] === "ATX") text = text.replace(/^\s*#+\s*/, "").replace(/\s+#+\s*$/, "");
        else text = text.split(/\r?\n/)[0];
        text = text.replace(/[*_`~]|\[([^\]]*)\]\([^)]*\)/g, (_s, a) => a ?? "").trim();
        out.push({ level: Number(m[2]), text: text || "(empty heading)", from: n.from });
        return false;
      }
      if (n.name === "FencedCode" || n.name === "Table" || n.name === "BlockMath" || n.name === "FrontMatter") return false;
    },
  });
  return out;
}

export function renderOutline(el: HTMLElement, heads: Heading[], onPick: (h: Heading) => void) {
  el.textContent = "";
  if (!heads.length) {
    const p = document.createElement("div");
    p.className = "sb-empty";
    p.textContent = "No headings yet";
    el.appendChild(p);
    return;
  }
  const min = Math.min(...heads.map((h) => h.level));
  for (const h of heads) {
    const d = document.createElement("div");
    d.className = "ol-item ol-l" + h.level;
    d.style.paddingLeft = 14 + (h.level - min) * 14 + "px";
    d.textContent = h.text;
    d.title = h.text;
    d.dataset.from = String(h.from);
    d.onclick = () => onPick(h);
    el.appendChild(d);
  }
}

export function markOutlineActive(el: HTMLElement, from: number | null) {
  let active: HTMLElement | null = null;
  for (const c of Array.from(el.children) as HTMLElement[]) {
    const on = from !== null && Number(c.dataset.from) === from;
    c.classList.toggle("active", on);
    if (on) active = c;
  }
  if (active) {
    const r = active.getBoundingClientRect();
    const p = el.getBoundingClientRect();
    if (r.top < p.top || r.bottom > p.bottom) active.scrollIntoView({ block: "nearest" });
  }
}

// ----- Folder tree -----

export class FileTree {
  root: string | null = null;
  expanded = new Set<string>();
  current: string | null = null;
  cache = new Map<string, Entry[]>();
  constructor(readonly el: HTMLElement, readonly onOpen: (path: string) => void, readonly onChange: () => void) {}

  async setRoot(root: string | null, expanded: string[] = []) {
    this.root = root;
    this.cache.clear();
    this.expanded = new Set(expanded);
    await this.render();
  }

  async refresh() {
    this.cache.clear();
    await this.render();
  }

  private async entries(dir: string) {
    let e = this.cache.get(dir);
    if (!e) {
      try {
        e = (await backend.listDir(dir)).filter((x) => x.is_dir || SHOW_EXT.test(x.name));
      } catch {
        e = [];
      }
      this.cache.set(dir, e);
    }
    return e;
  }

  async reveal(path: string) {
    this.current = path;
    if (this.root && path.startsWith(this.root + "/")) {
      const parts = path.slice(this.root.length + 1).split("/");
      let acc = this.root;
      for (const p of parts.slice(0, -1)) {
        acc += "/" + p;
        this.expanded.add(acc);
      }
    }
    await this.render();
    const el = this.el.querySelector(".ft-item.current") as HTMLElement | null;
    el?.scrollIntoView({ block: "nearest" });
  }

  async render() {
    const frag = document.createDocumentFragment();
    if (this.root) await this.renderDir(this.root, 0, frag);
    this.el.textContent = "";
    if (!this.root) {
      const p = document.createElement("div");
      p.className = "sb-empty";
      p.innerHTML = "No folder open.<br><span class='hint'>File, Open Folder (Cmd+Shift+O)</span>";
      this.el.appendChild(p);
    }
    this.el.appendChild(frag);
  }

  private async renderDir(dir: string, depth: number, into: DocumentFragment) {
    for (const e of await this.entries(dir)) {
      const row = document.createElement("div");
      row.className = "ft-item" + (e.is_dir ? " dir" : " file") + (e.path === this.current ? " current" : "");
      row.style.paddingLeft = 10 + depth * 14 + "px";
      row.title = e.path;
      const icon = document.createElement("span");
      icon.className = "ft-icon";
      if (e.is_dir) icon.classList.add(this.expanded.has(e.path) ? "open" : "closed");
      else if (/\.json$/i.test(e.name)) icon.classList.add("json");
      const name = document.createElement("span");
      name.className = "ft-name";
      name.textContent = e.is_dir ? e.name : e.name.replace(/\.(md|markdown)$/i, "");
      if (!e.is_dir && !/\.(md|markdown)$/i.test(e.name)) {
        const ext = document.createElement("span");
        ext.className = "ft-ext";
        ext.textContent = "." + e.name.split(".").pop();
        name.appendChild(ext);
      }
      row.append(icon, name);
      row.onclick = async () => {
        if (e.is_dir) {
          if (this.expanded.has(e.path)) this.expanded.delete(e.path);
          else this.expanded.add(e.path);
          this.onChange();
          await this.render();
        } else {
          this.onOpen(e.path);
        }
      };
      into.appendChild(row);
      if (e.is_dir && this.expanded.has(e.path)) await this.renderDir(e.path, depth + 1, into);
    }
  }
}
