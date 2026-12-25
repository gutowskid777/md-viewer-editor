// Inkstone app shell: tabs, files, windows, sidebar, modes, themes, shortcuts.
import "./styles.css";
import { EditorView } from "@codemirror/view";
import { EditorState, Text } from "@codemirror/state";
import { undo, redo } from "@codemirror/commands";
import { openSearchPanel } from "@codemirror/search";
import { syntaxTree } from "@codemirror/language";
import { backend } from "./backend";
import { prepareText, serialize, countWords } from "./core/text.js";
import {
  createState, docText, kindOf, DocKind, previewComp, focusComp, typewriterComp, languageComp,
  focusExt, typewriterExt, sourceModeExt, markdownLang,
} from "./editor/setup";
import { livePreview, setDark, enableReveal } from "./editor/live";
import { toggleWrap, setHeading, toggleLinePrefix, insertBlock, insertLink, TABLE_TEMPLATE } from "./editor/commands";
import type { LiveOptions } from "./editor/widgets";
import { FileTree, headingsOf, renderOutline, markOutlineActive, Heading } from "./ui/sidebar";
import { ask, toast } from "./ui/modal";
import { quickOpen } from "./ui/quickopen";
import { TabStrip } from "./ui/tabs";

// ---------- settings ----------
type ThemePref = "light" | "dark" | "system";
const S = {
  get<T>(k: string, d: T): T {
    try { const v = localStorage.getItem("ink." + k); return v === null ? d : (JSON.parse(v) as T); } catch { return d; }
  },
  set(k: string, v: unknown) { localStorage.setItem("ink." + k, JSON.stringify(v)); },
};
// Tabs replaced the sidebar as the way to move between files (12-15): start with the sidebar closed once.
if (!S.get<boolean>("tabsIntro", false)) { S.set("tabsIntro", true); S.set("sidebar", false); }
const prefs = {
  theme: S.get<ThemePref>("theme", "system"),
  sidebar: S.get<boolean>("sidebar", false),
  tab: S.get<"files" | "outline">("tab", "outline"),
  width: S.get<number>("width", 250),
  fontSize: S.get<number>("fontSize", 16),
  inlineMath: S.get<boolean>("inlineMath", false),
  root: S.get<string | null>("root", null),
  expanded: S.get<string[]>("expanded", []),
  recent: S.get<string[]>("recent", []),
  focus: S.get<boolean>("focus", false),
  typewriter: S.get<boolean>("typewriter", false),
};

// ---------- document and tab state ----------
interface Doc {
  path: string | null;
  bom: boolean;
  sep: "\n" | "\r\n";
  kind: DocKind;
  readOnly: boolean;
  saved: Text;
  mtime: number;
  note: string;
}
/** Every tab owns its own editor, so switching keeps scroll position, undo history and measured layout. */
interface Tab { id: number; doc: Doc; view: EditorView; pane: HTMLElement; live: LiveOptions }

const blankDoc = (): Doc => ({ path: null, bom: false, sep: "\n", kind: "md", readOnly: false, saved: Text.empty, mtime: 0, note: "" });
let tabs: Tab[] = [];
let active: Tab;
// The active tab's document and editor. Most of the app only ever deals with these two.
let doc: Doc = blankDoc();
let view: EditorView;
let source = false;
let tabSeq = 0;
let isMainWindow = true;
let booted = false; // the session is only written once the saved one has been read back

const $ = (id: string) => document.getElementById(id)!;
const dirname = (p: string) => p.slice(0, p.lastIndexOf("/")) || "/";
const basename = (p: string) => p.slice(p.lastIndexOf("/") + 1);

function joinPath(dir: string, rel: string) {
  const parts = (dir + "/" + rel).split("/");
  const out: string[] = [];
  for (const p of parts) {
    if (p === "" && out.length) continue;
    if (p === ".") continue;
    if (p === "..") { out.pop(); continue; }
    out.push(p);
  }
  return out.join("/") || "/";
}
function relativePath(fromDir: string, to: string) {
  const a = fromDir.split("/").filter(Boolean);
  const b = to.split("/").filter(Boolean);
  let i = 0;
  while (i < a.length && i < b.length && a[i] === b[i]) i++;
  return [...a.slice(i).map(() => ".."), ...b.slice(i)].join("/");
}

/** Images resolve against the tab's own file, so a tab loaded in the background shows the right pictures. */
function liveOptsFor(tab: Tab): LiveOptions {
  return {
    resolveImage(src) {
      if (/^(https?:|data:|blob:|asset:)/i.test(src)) return src;
      let clean = src;
      try { clean = decodeURI(src); } catch { /* keep */ }
      clean = clean.replace(/^file:\/\//, "");
      if (clean.startsWith("~/")) return src;
      const p = tab.doc.path;
      const abs = clean.startsWith("/") ? clean : p ? joinPath(dirname(p), clean) : clean;
      return backend.fileUrl(abs);
    },
    openLink(href) { followLink(href); },
  };
}

function tabDirty(t: Tab) {
  return !t.doc.readOnly && !t.view.state.doc.eq(t.doc.saved);
}
function isDirty() { return tabDirty(active); }
function isBlank(t: Tab) { return !t.doc.path && t.view.state.doc.length === 0; }

// ---------- editor ----------
function makeState(tab: Tab, text: string, sep: "\n" | "\r\n", kind: DocKind, readOnly: boolean) {
  return createState({
    text, sep, kind, readOnly,
    source,
    focus: prefs.focus,
    typewriter: prefs.typewriter,
    inlineMath: prefs.inlineMath,
    live: tab.live,
    extra: [
      EditorView.updateListener.of((u) => {
        if (u.view !== view) { if (u.docChanged) scheduleTabs(); return; }
        if (u.docChanged) { updateChrome(); scheduleOutline(); scheduleCount(); }
        else if (u.selectionSet) { scheduleCount(); }
      }),
      EditorView.domEventHandlers({ paste: onPaste, scroll: () => scheduleActiveHeading() }),
    ],
  });
}

function createTab(): Tab {
  const pane = document.createElement("div");
  pane.className = "pane";
  pane.hidden = true;
  $("editor").appendChild(pane);
  const tab = { id: ++tabSeq, doc: blankDoc(), view: null as unknown as EditorView, pane, live: null as unknown as LiveOptions } as Tab;
  tab.live = liveOptsFor(tab);
  tab.view = new EditorView({ parent: pane, state: makeState(tab, "", "\n", "md", false) });
  tab.view.dispatch({ effects: setDark.of(isDarkNow()) });
  tab.doc.saved = tab.view.state.doc;
  tabs.push(tab);
  return tab;
}

function loadInto(tab: Tab, text: string, sep: "\n" | "\r\n", kind: DocKind, readOnly: boolean) {
  tab.view.setState(makeState(tab, text, sep, kind, readOnly));
  tab.view.dispatch({ effects: setDark.of(isDarkNow()) });
  tab.view.scrollDOM.scrollTop = 0;
}

function activate(tab: Tab, focus = true) {
  if (active && active !== tab) active.pane.hidden = true;
  active = tab;
  doc = tab.doc;
  view = tab.view;
  tab.pane.hidden = false;
  view.requestMeasure();
  hideBanner();
  tree.current = doc.path;
  if (doc.path) tree.reveal(doc.path); else tree.render();
  updateChrome();
  refreshOutline();
  refreshCount();
  renderTabs();
  saveSession();
  if (focus) view.focus();
  checkDisk();
}

async function closeTab(tab: Tab): Promise<boolean> {
  if (tabDirty(tab)) {
    if (tab !== active) activate(tab);
    const name = tab.doc.path ? basename(tab.doc.path) : "Untitled";
    if (!(await confirmDiscard(`Save changes to ${name} before closing it?`))) return false;
  }
  const i = tabs.indexOf(tab);
  tabs.splice(i, 1);
  tab.view.destroy();
  tab.pane.remove();
  if (!tabs.length) {
    saveSession();
    if (backend.native) {
      const { invoke } = await import("@tauri-apps/api/core");
      const { getCurrentWindow } = await import("@tauri-apps/api/window");
      await invoke("window_closed");
      await getCurrentWindow().destroy();
      return true;
    }
    activate(createTab());
    return true;
  }
  if (tab === active) activate(tabs[Math.min(i, tabs.length - 1)]);
  else { renderTabs(); saveSession(); }
  return true;
}

function cycleTab(d: number) {
  if (tabs.length < 2) return;
  const i = tabs.indexOf(active);
  activate(tabs[(i + d + tabs.length) % tabs.length]);
}

const strip = new TabStrip(document.createElement("div"), {
  activate: (id) => { const t = tabs.find((x) => x.id === id); if (t && t !== active) activate(t); },
  close: (id) => { const t = tabs.find((x) => x.id === id); if (t) closeTab(t); },
  move: (id, to) => {
    const t = tabs.find((x) => x.id === id);
    if (!t) return;
    tabs.splice(tabs.indexOf(t), 1);
    tabs.splice(Math.max(0, Math.min(to, tabs.length)), 0, t);
    renderTabs();
    saveSession();
  },
  newTab: () => runAction("new-tab", "ui"),
});
function renderTabs() {
  strip.render(tabs.map((t) => ({
    id: t.id,
    title: t.doc.path ? basename(t.doc.path) : "Untitled",
    tip: t.doc.path ?? "Not saved yet",
    dirty: tabDirty(t),
    active: t === active,
  })));
}
let tabsTimer: number | undefined;
function scheduleTabs() { clearTimeout(tabsTimer); tabsTimer = window.setTimeout(renderTabs, 120); }

/** Open tabs come back on the next launch (main window only; extra windows start empty). */
function saveSession() {
  if (!isMainWindow || !active || !booted) return;
  const paths = tabs.map((t) => t.doc.path).filter((p): p is string => !!p);
  S.set("session", { paths, active: active.doc.path });
}

// ---------- open / save ----------
/** Open a file in a tab: focus its tab if it is already open, reuse an empty Untitled tab, or add a new one. */
async function openPath(path: string, opts: { force?: boolean; background?: boolean } = {}) {
  const existing = tabs.find((t) => t.doc.path === path);
  if (existing && !opts.force) { if (existing !== active) activate(existing); return; }
  let file;
  try {
    file = await backend.readText(path);
  } catch (e: any) {
    toast(String(e?.message ?? e), 3500);
    return;
  }
  const kind = kindOf(path);
  const prep = prepareText(file.text);
  let body = prep.body;
  let note = "";
  let readOnly = kind === "json";
  if (kind === "json") {
    note = "Read only";
    const longest = body.split("\n").reduce((m, l) => Math.max(m, l.length), 0);
    if (longest > 3000) {
      try { body = JSON.stringify(JSON.parse(body), null, 2); note = "Read only, formatted view"; } catch { /* show as is */ }
    }
  }
  // Another open may have finished while this one was reading.
  const again = tabs.find((t) => t.doc.path === path);
  const tab = again ?? (active && isBlank(active) ? active : createTab());
  tab.doc = { path, bom: prep.bom, sep: prep.sep, kind, readOnly, saved: Text.empty, mtime: file.mtime, note };
  loadInto(tab, body, prep.sep, kind, readOnly);
  tab.doc.saved = tab.view.state.doc;
  remember(path);
  if (!tree.root) await setRoot(dirname(path));
  if (opts.background && active && active !== tab) { renderTabs(); saveSession(); return; }
  activate(tab);
}

async function saveDoc(saveAs = false): Promise<boolean> {
  if (doc.readOnly) { toast("This file is read only"); return false; }
  const d = doc;
  const v = view;
  let path = d.path;
  if (!path || saveAs) {
    const suggested = (d.path ? dirname(d.path) : prefs.root ?? "") + "/" + (d.path ? basename(d.path) : suggestName());
    path = await backend.pickSavePath(suggested);
    if (!path) return false;
  }
  const text = serialize(docText(v.state), d);
  try {
    // Guard against overwriting someone else's newer edit.
    if (d.path === path && d.mtime) {
      const m = await backend.stat(path);
      if (m && Math.abs(m - d.mtime) > 1) {
        const r = await ask("This file changed on disk", `${basename(path)} was changed by another app since you opened it. Overwrite it with your version?`, [
          { id: "cancel", label: "Cancel" },
          { id: "overwrite", label: "Overwrite", primary: true },
        ]);
        if (r !== "overwrite") return false;
      }
    }
    d.mtime = await backend.writeText(path, text);
  } catch (e: any) {
    toast("Could not save: " + (e?.message ?? e), 4000);
    return false;
  }
  const wasNew = d.path !== path;
  d.path = path;
  d.kind = kindOf(path);
  d.saved = v.state.doc;
  hideBanner();
  if (wasNew) { remember(path); if (!tree.root) await setRoot(dirname(path)); await tree.refresh(); await tree.reveal(path); }
  updateChrome();
  renderTabs();
  saveSession();
  toast("Saved");
  return true;
}

function suggestName() {
  const first = view.state.doc.line(1).text.replace(/^#+\s*/, "").trim();
  return (first.slice(0, 50).replace(/[\/:*?"<>|]/g, "") || "Untitled") + ".md";
}

/** Returns true if it is OK to throw away the active document. */
async function confirmDiscard(question: string): Promise<boolean> {
  if (!isDirty()) return true;
  const r = await ask("Unsaved changes", question, [
    { id: "cancel", label: "Cancel" },
    { id: "discard", label: "Don't Save" },
    { id: "save", label: "Save", primary: true },
  ]);
  if (r === "save") return saveDoc();
  return r === "discard";
}

function newTab() {
  if (isBlank(active) && !isDirty()) { view.focus(); return; }
  activate(createTab());
}

function remember(path: string) {
  prefs.recent = [path, ...prefs.recent.filter((p) => p !== path)].slice(0, 30);
  S.set("recent", prefs.recent);
}

// ---------- external changes ----------
let checking = false;
async function checkDisk() {
  if (!doc.path || checking || document.visibilityState !== "visible") return;
  checking = true;
  const tab = active;
  try {
    const m = await backend.stat(tab.doc.path!);
    if (tab !== active || !m || Math.abs(m - doc.mtime) <= 1) return;
    if (!isDirty()) await reloadFromDisk();
    else showBanner();
  } finally {
    checking = false;
  }
}
async function reloadFromDisk() {
  if (!doc.path) return;
  const file = await backend.readText(doc.path);
  const prep = prepareText(file.text);
  if (prep.sep !== doc.sep || doc.kind === "json") {
    await openPath(doc.path, { force: true });
    return;
  }
  // Replace only the part that changed so the cursor and scroll position stay put.
  const cur = docText(view.state);
  const next = prep.body;
  let a = 0;
  while (a < cur.length && a < next.length && cur[a] === next[a]) a++;
  let b = 0;
  while (b < cur.length - a && b < next.length - a && cur[cur.length - 1 - b] === next[next.length - 1 - b]) b++;
  const from = a, to = cur.length - b, insert = next.slice(a, next.length - b);
  // Positions in the editor count a CRLF as one character; map string offsets to doc positions.
  const toPos = (s: string, off: number) => (doc.sep === "\r\n" ? off - (s.slice(0, off).match(/\r\n/g) || []).length : off);
  view.dispatch({ changes: { from: toPos(cur, from), to: toPos(cur, to), insert: view.state.toText(insert) }, userEvent: "reload" });
  doc.saved = view.state.doc;
  doc.bom = prep.bom;
  doc.mtime = file.mtime;
  hideBanner();
  updateChrome();
  renderTabs();
  toast("Reloaded: changed on disk");
}
function showBanner() {
  const b = $("banner");
  b.hidden = false;
  b.innerHTML = "";
  const t = document.createElement("span");
  t.textContent = "This file changed on disk while you were editing.";
  const r = document.createElement("button");
  r.textContent = "Load disk version";
  r.onclick = () => reloadFromDisk();
  const k = document.createElement("button");
  k.textContent = "Keep mine";
  k.onclick = async () => { if (doc.path) doc.mtime = await backend.stat(doc.path); hideBanner(); };
  b.append(t, r, k);
}
function hideBanner() { $("banner").hidden = true; }

// ---------- links, paste, drop ----------
const OPENABLE = /^\/.*\.(pdf|png|jpe?g|gif|webp|heic|svg|csv|docx?|xlsx?|pptx?|pages|numbers|key|mp4|mov|mp3|m4a|wav)$/i;
function followLink(href: string) {
  if (!href) return;
  if (href.startsWith("#")) {
    const slug = href.slice(1).toLowerCase();
    const h = headingsOf(view.state).find((x) => slugify(x.text) === slug);
    if (h) jumpTo(h.from);
    return;
  }
  if (/^(https?:|mailto:|tel:)/i.test(href)) { backend.openExternal(href); return; }
  if (/^www\./i.test(href)) { backend.openExternal("https://" + href); return; }
  let p = href.split("#")[0];
  try { p = decodeURI(p); } catch { /* keep */ }
  p = p.replace(/^file:\/\//, "");
  const abs = p.startsWith("/") ? p : doc.path ? joinPath(dirname(doc.path), p) : p;
  if (/\.(md|markdown|mdown|mkd|txt|json)$/i.test(abs)) openPath(abs);
  // A link in someone else's file must never start a program: documents open, anything else is shown in Finder.
  else if (OPENABLE.test(abs)) backend.openExternal(abs);
  else backend.reveal(abs);
}
function slugify(s: string) {
  return s.toLowerCase().trim().replace(/[^\p{L}\p{N}\s-]/gu, "").replace(/\s+/g, "-");
}

function onPaste(e: ClipboardEvent, v: EditorView) {
  const file = Array.from(e.clipboardData?.files ?? []).find((f) => f.type.startsWith("image/"));
  if (!file || doc.kind !== "md") return false;
  e.preventDefault();
  if (!doc.path) { toast("Save this file first, then paste images.", 3000); return true; }
  const ext = (file.type.split("/")[1] || "png").replace("jpeg", "jpg");
  const docPath = doc.path;
  file.arrayBuffer().then(async (buf) => {
    try {
      const rel = await backend.saveImage(docPath, new Uint8Array(buf), ext);
      const r = v.state.selection.main;
      v.dispatch({ changes: { from: r.from, to: r.to, insert: `![](${rel})` }, userEvent: "input.paste" });
    } catch (err: any) {
      toast("Could not save image: " + (err?.message ?? err), 3500);
    }
  });
  return true;
}

async function onDrop(paths: string[], x: number, y: number) {
  const texts = paths.filter((p) => /\.(md|markdown|mdown|mkd|txt|json)$/i.test(p));
  const images = paths.filter((p) => /\.(png|jpe?g|gif|webp|svg)$/i.test(p));
  if (images.length && doc.kind === "md" && !doc.readOnly) {
    const pos = view.posAtCoords({ x, y }) ?? view.state.selection.main.head;
    const base = doc.path ? dirname(doc.path) : null;
    const insert = images.map((p) => `![](${base ? encodeURI(relativePath(base, p)) : encodeURI(p)})`).join("\n");
    view.dispatch({ changes: { from: pos, insert }, userEvent: "input.drop" });
    return;
  }
  if (texts.length) await openMany(texts);
}

/** Files from Finder, the Dock, or a drop: each becomes a tab here; the last one is shown. */
async function openMany(paths: string[]) {
  for (const p of paths) await openPath(p);
}

// ---------- chrome: title, status, outline ----------
function updateChrome() {
  const name = doc.path ? basename(doc.path) : "Untitled";
  const dirty = isDirty();
  document.body.classList.toggle("dirty", dirty);
  $("badge").textContent = doc.note;
  $("badge").hidden = !doc.note;
  document.title = (dirty ? "● " : "") + name;
  if (backend.native) {
    import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().setTitle(name + (dirty ? " (edited)" : ""))).catch(() => {});
  }
  const el = strip.el.querySelector(".tab.active");
  if (el) el.classList.toggle("dirty", dirty);
  const modes: string[] = [];
  if (doc.kind === "md" && source) modes.push("Source");
  if (prefs.focus && doc.kind === "md") modes.push("Focus");
  if (prefs.typewriter && doc.kind === "md") modes.push("Typewriter");
  $("modes").textContent = modes.join("  ·  ");
  document.body.classList.toggle("is-json", doc.kind === "json");
}

let countTimer: number | undefined;
function scheduleCount() { clearTimeout(countTimer); countTimer = window.setTimeout(refreshCount, 250); }
function refreshCount() {
  const sel = view.state.selection.main;
  if (!sel.empty) {
    const c = countWords(view.state.sliceDoc(sel.from, sel.to));
    $("count").textContent = `${c.words.toLocaleString()} of ${countWords(docText(view.state)).words.toLocaleString()} words selected`;
    return;
  }
  if (doc.kind === "json") {
    $("count").textContent = `${view.state.doc.lines.toLocaleString()} lines`;
    return;
  }
  const c = countWords(docText(view.state));
  $("count").textContent = `${c.words.toLocaleString()} words  ·  ${c.minutes} min read`;
  $("count").title = `${c.chars.toLocaleString()} characters, ${view.state.doc.lines.toLocaleString()} lines`;
}

let heads: Heading[] = [];
let outlineTimer: number | undefined;
function scheduleOutline() { clearTimeout(outlineTimer); outlineTimer = window.setTimeout(refreshOutline, 200); }
function refreshOutline() {
  heads = doc.kind === "md" ? headingsOf(view.state) : [];
  renderOutline($("outline-pane"), heads, (h) => jumpTo(h.from));
  scheduleActiveHeading();
}
let activeTimer: number | undefined;
function scheduleActiveHeading() {
  if (activeTimer || !prefs.sidebar) return;
  activeTimer = window.setTimeout(() => {
    activeTimer = undefined;
    if (!heads.length) return;
    const top = view.scrollDOM.getBoundingClientRect().top + 60;
    const block = view.lineBlockAtHeight(top - view.documentTop);
    let cur: Heading | null = null;
    for (const h of heads) { if (h.from <= block.to) cur = h; else break; }
    markOutlineActive($("outline-pane"), cur ? cur.from : null);
  }, 80);
}
function jumpTo(pos: number) {
  view.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "start", yMargin: 24 }) });
  view.focus();
}

// ---------- modes (apply to every tab) ----------
const mdTabs = () => tabs.filter((t) => t.doc.kind === "md");
function setSource(on: boolean) {
  if (doc.kind !== "md") return;
  source = on;
  for (const t of mdTabs()) {
    const head = t.view.state.selection.main.head;
    t.view.dispatch({
      effects: [previewComp.reconfigure(on ? sourceModeExt : livePreview(t.live)), ...(t === active ? [EditorView.scrollIntoView(head, { y: "center" })] : [])],
    });
    t.view.dispatch({ effects: [setDark.of(isDarkNow()), enableReveal.of(true)] });
  }
  updateChrome();
  view.focus();
}
function setFocusMode(on: boolean) {
  prefs.focus = on; S.set("focus", on);
  for (const t of mdTabs()) t.view.dispatch({ effects: focusComp.reconfigure(on ? focusExt : []) });
  updateChrome();
}
function setTypewriter(on: boolean) {
  prefs.typewriter = on; S.set("typewriter", on);
  for (const t of mdTabs()) t.view.dispatch({ effects: typewriterComp.reconfigure(on ? typewriterExt : []) });
  updateChrome();
}
function setInlineMath(on: boolean) {
  prefs.inlineMath = on; S.set("inlineMath", on);
  for (const t of mdTabs()) t.view.dispatch({ effects: languageComp.reconfigure(markdownLang(on)) });
  toast(on ? "Inline math ($...$) on" : "Inline math off");
}

// ---------- theme ----------
const mql = window.matchMedia("(prefers-color-scheme: dark)");
function isDarkNow() { return prefs.theme === "dark" || (prefs.theme === "system" && mql.matches); }
function applyTheme() {
  const dark = isDarkNow();
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  document.documentElement.dataset.themePref = prefs.theme;
  for (const t of tabs) t.view.dispatch({ effects: setDark.of(dark) });
  if (backend.native) {
    import("@tauri-apps/api/window").then(({ getCurrentWindow }) => getCurrentWindow().setTheme(prefs.theme === "system" ? null : prefs.theme)).catch(() => {});
  }
}
function setTheme(t: ThemePref) { prefs.theme = t; S.set("theme", t); applyTheme(); }
mql.addEventListener("change", () => { if (prefs.theme === "system") applyTheme(); });

function applyFontSize() { document.documentElement.style.setProperty("--font-size", prefs.fontSize + "px"); view?.requestMeasure(); }
function zoom(d: number) {
  prefs.fontSize = d === 0 ? 16 : Math.max(12, Math.min(26, prefs.fontSize + d));
  S.set("fontSize", prefs.fontSize);
  applyFontSize();
}

// ---------- sidebar ----------
const tree = new FileTree(document.createElement("div"), (p) => openPath(p), () => S.set("expanded", [...tree.expanded]));
async function setRoot(root: string | null) {
  prefs.root = root; S.set("root", root);
  $("root-name").textContent = root ? basename(root) : "No folder";
  $("root-name").title = root ?? "";
  await tree.setRoot(root, root === S.get<string | null>("root", null) ? prefs.expanded : []);
  fileCache = null;
}
function setSidebar(open: boolean) {
  prefs.sidebar = open; S.set("sidebar", open);
  document.body.classList.toggle("sidebar-open", open);
  view?.requestMeasure();
  if (open) scheduleActiveHeading();
}
function setTab(tab: "files" | "outline") {
  prefs.tab = tab; S.set("tab", tab);
  document.body.dataset.tab = tab;
  if (!prefs.sidebar) setSidebar(true);
}

let fileCache: string[] | null = null;
async function openQuick() {
  if (!fileCache && prefs.root) fileCache = await backend.walkFiles(prefs.root);
  const files = fileCache ?? prefs.recent;
  quickOpen(files, prefs.root, (p) => openPath(p));
  fileCache = null; // refresh next time; walking is fast
}

// ---------- actions ----------
let lastAction = { id: "", src: "", t: 0 };
const debugActions = false;
async function runAction(id: string, src: "key" | "menu" | "ui") {
  const now = performance.now();
  // A shortcut can arrive both as a key event and as a menu event: act once.
  if (lastAction.id === id && lastAction.src !== src && now - lastAction.t < 200) return;
  lastAction = { id, src, t: now };
  if (debugActions) log(`action ${id} from ${src}`);
  const md = doc.kind === "md" && !doc.readOnly;
  switch (id) {
    case "save": await saveDoc(); break;
    case "save-as": await saveDoc(true); break;
    case "open": { const p = await backend.pickFile(); if (p) await openPath(p); break; }
    case "open-folder": { const p = await backend.pickFolder(); if (p) { await setRoot(p); setTab("files"); } break; }
    case "quick-open": await openQuick(); break;
    case "new": case "new-tab": newTab(); break;
    case "new-window":
      if (backend.native) { const { invoke } = await import("@tauri-apps/api/core"); await invoke("new_window", { paths: [] }); }
      break;
    case "close-tab": await closeTab(active); break;
    case "next-tab": cycleTab(1); break;
    case "prev-tab": cycleTab(-1); break;
    case "reveal": if (doc.path) backend.reveal(doc.path); break;
    case "undo": undo(view); break;
    case "redo": redo(view); break;
    case "find": openSearchPanel(view); break;
    case "replace": openSearchPanel(view); setTimeout(() => (view.dom.querySelector(".cm-search input[name=replace]") as HTMLInputElement | null)?.focus(), 30); break;
    case "source": setSource(!source); break;
    case "focus": setFocusMode(!prefs.focus); break;
    case "typewriter": setTypewriter(!prefs.typewriter); break;
    case "sidebar": setSidebar(!prefs.sidebar); break;
    case "outline": setTab("outline"); break;
    case "files": setTab("files"); break;
    case "theme-light": setTheme("light"); break;
    case "theme-dark": setTheme("dark"); break;
    case "theme-system": setTheme("system"); break;
    case "theme-toggle": setTheme(isDarkNow() ? "light" : "dark"); break;
    case "zoom-in": zoom(1); break;
    case "zoom-out": zoom(-1); break;
    case "zoom-reset": zoom(0); break;
    case "inline-math": setInlineMath(!prefs.inlineMath); break;
    default:
      if (!md) return;
      switch (id) {
        case "bold": toggleWrap(view, "**"); break;
        case "italic": toggleWrap(view, "*"); break;
        case "strike": toggleWrap(view, "~~"); break;
        case "code": toggleWrap(view, "`"); break;
        case "link": insertLink(view); break;
        case "h0": case "h1": case "h2": case "h3": case "h4": case "h5": case "h6": setHeading(view, Number(id[1])); break;
        case "ul": toggleLinePrefix(view, "ul"); break;
        case "ol": toggleLinePrefix(view, "ol"); break;
        case "task": toggleLinePrefix(view, "task"); break;
        case "quote": toggleLinePrefix(view, "quote"); break;
        case "codeblock": insertBlock(view, "```\n\n```", 4); break;
        case "table": insertBlock(view, TABLE_TEMPLATE, 2); break;
        case "mathblock": insertBlock(view, "$$\n\n$$", 3); break;
        case "hr": insertBlock(view, "---\n", 4); break;
      }
      view.focus();
  }
}

function keyToAction(e: KeyboardEvent): string | null {
  const mac = navigator.platform.startsWith("Mac");
  const mod = e.metaKey || (e.ctrlKey && !mac);
  const c = e.code;
  if (c === "F8") return "focus";
  if (c === "F9") return "typewriter";
  // Ctrl+Tab / Ctrl+Shift+Tab switch tabs, as in a browser.
  if (c === "Tab" && e.ctrlKey && !e.metaKey && !e.altKey) return e.shiftKey ? "prev-tab" : "next-tab";
  if (!mod) return null;
  if (e.ctrlKey && e.metaKey) {
    if (c === "Digit1") return "outline";
    if (c === "Digit3") return "files";
    return null;
  }
  if (e.altKey) {
    const m: Record<string, string> = { KeyU: "ul", KeyO: "ol", KeyX: "task", KeyQ: "quote", KeyC: "codeblock", KeyT: "table", KeyB: "mathblock", KeyF: "replace" };
    return m[c] ?? null;
  }
  if (e.shiftKey) {
    const m: Record<string, string> = {
      KeyS: "save-as", KeyO: "open-folder", KeyZ: "redo", KeyL: "sidebar", KeyX: "strike", Backquote: "code",
      Digit0: "zoom-reset", KeyN: "new-window", BracketLeft: "prev-tab", BracketRight: "next-tab",
    };
    return m[c] ?? null;
  }
  const m: Record<string, string> = {
    KeyS: "save", KeyO: "open", KeyP: "quick-open", KeyN: "new", KeyT: "new-tab", KeyW: "close-tab", KeyZ: "undo",
    KeyF: "find", Slash: "source", Backslash: "sidebar",
    KeyB: "bold", KeyI: "italic", KeyK: "link", Digit0: "h0", Digit1: "h1", Digit2: "h2", Digit3: "h3",
    Digit4: "h4", Digit5: "h5", Digit6: "h6", Equal: "zoom-in", Minus: "zoom-out",
  };
  return m[c] ?? null;
}

// ---------- boot ----------
function log(line: string) {
  if (!backend.native) return;
  import("@tauri-apps/api/core").then(({ invoke }) => invoke("log_line", { line })).catch(() => {});
}
window.addEventListener("error", (e) => log("error: " + e.message + " at " + e.filename + ":" + e.lineno));
document.addEventListener("securitypolicyviolation", (e) => log(`blocked: ${e.violatedDirective} ${e.blockedURI}`));
window.addEventListener("unhandledrejection", (e) => log("rejection: " + String((e as PromiseRejectionEvent).reason)));

/** Ask about every tab with unsaved edits. True if the window may close. */
async function confirmCloseAll(): Promise<boolean> {
  for (const t of [...tabs]) {
    if (!tabDirty(t)) continue;
    activate(t);
    const name = t.doc.path ? basename(t.doc.path) : "Untitled";
    if (!(await confirmDiscard(`Save changes to ${name} before closing the window?`))) return false;
  }
  return true;
}

async function restoreSession(): Promise<void> {
  const s = S.get<{ paths: string[]; active: string | null } | null>("session", null);
  const paths = s?.paths?.length ? s.paths : prefs.recent[0] ? [prefs.recent[0]] : [];
  for (const p of paths) {
    try { await openPath(p, { background: true }); } catch { /* gone */ }
  }
  const want = tabs.find((t) => t.doc.path === s?.active) ?? tabs[tabs.length - 1];
  if (want) activate(want);
}

async function boot() {
  document.body.classList.toggle("native", backend.native);
  applyTheme();
  applyFontSize();
  document.body.dataset.tab = prefs.tab;
  setSidebar(prefs.sidebar);
  document.documentElement.style.setProperty("--sidebar-width", prefs.width + "px");

  const filesPane = $("tree");
  filesPane.replaceWith(tree.el);
  tree.el.id = "tree";
  const tabsHost = $("tabs");
  tabsHost.replaceWith(strip.el);
  strip.el.id = "tabs";
  strip.el.setAttribute("role", "tablist");
  strip.el.setAttribute("data-tauri-drag-region", "");

  activate(createTab(), false);

  // UI wiring
  document.querySelectorAll<HTMLElement>("[data-action]").forEach((b) => (b.onclick = () => runAction(b.dataset.action!, "ui")));
  document.querySelectorAll<HTMLElement>("[data-tab-btn]").forEach((b) => (b.onclick = () => setTab(b.dataset.tabBtn as any)));
  $("root-name").onclick = () => runAction("open-folder", "ui");
  initResizer();

  window.addEventListener("keydown", (e) => {
    if ((e.target as HTMLElement)?.closest?.(".qo, .modal")) return;
    const id = keyToAction(e);
    if (!id) return;
    // Let the search panel's own fields keep Cmd+Z etc.
    if ((id === "undo" || id === "redo") && (e.target as HTMLElement)?.closest?.(".cm-panel")) return;
    e.preventDefault();
    e.stopPropagation();
    runAction(id, "key");
  }, true);

  window.addEventListener("focus", () => checkDisk());
  setInterval(checkDisk, 2000);

  if (prefs.root) await setRoot(prefs.root);
  else await setRoot(null);

  if (backend.native) {
    const { invoke } = await import("@tauri-apps/api/core");
    const { listen } = await import("@tauri-apps/api/event");
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    const { getCurrentWebview } = await import("@tauri-apps/api/webview");
    const win = getCurrentWindow();
    isMainWindow = win.label === "main";
    await listen<string>("menu", (e) => {
      if (e.payload === "new-window") return;
      runAction(e.payload, "menu");
    });
    await listen<string[]>("open-paths", (e) => openMany(e.payload));
    await win.onCloseRequested(async (e) => {
      if (tabs.some(tabDirty)) {
        e.preventDefault();
        if (await confirmCloseAll()) {
          await invoke("window_closed");
          await win.destroy();
        }
      } else {
        await invoke("window_closed");
      }
    });
    await getCurrentWebview().onDragDropEvent((e) => {
      if (e.payload.type === "drop") {
        const ratio = window.devicePixelRatio || 1;
        onDrop(e.payload.paths, e.payload.position.x / ratio, e.payload.position.y / ratio);
      }
    });
    const pending = await invoke<string[]>("frontend_ready");
    if (isMainWindow) await restoreSession();
    if (pending.length) await openMany(pending);
  } else {
    const q = new URLSearchParams(location.search);
    const f = q.get("file");
    if (f) await openPath(f);
    else if (q.has("restore")) await restoreSession();
  }
  booted = true;
  saveSession();
  updateChrome();
  refreshOutline();
  refreshCount();
  renderTabs();
  view.focus();
  log(`ready: ${tabs.length} tab(s), showing ${doc.path ?? "untitled"}, ${view.state.doc.lines} lines, theme ${document.documentElement.dataset.theme}`);
  (window as any).__ink = {
    view: () => view, runAction, openPath, saveDoc, isDirty, doc: () => doc, setTheme, enableReveal, syntaxTree, EditorState,
    tabs: () => tabs.map((t) => ({ path: t.doc.path, active: t === active, dirty: tabDirty(t) })),
    closeTab: () => closeTab(active),
  };
}

function initResizer() {
  const handle = $("resizer");
  handle.onmousedown = (e) => {
    e.preventDefault();
    const startX = e.clientX;
    const startW = prefs.width;
    const move = (ev: MouseEvent) => {
      prefs.width = Math.max(180, Math.min(480, startW + ev.clientX - startX));
      document.documentElement.style.setProperty("--sidebar-width", prefs.width + "px");
    };
    const up = () => { window.removeEventListener("mousemove", move); window.removeEventListener("mouseup", up); S.set("width", prefs.width); view.requestMeasure(); };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  };
}

boot();
