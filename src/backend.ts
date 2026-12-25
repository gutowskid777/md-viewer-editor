// One interface for the native app (Tauri) and for a plain browser (tests, screenshots).
import { invoke, convertFileSrc } from "@tauri-apps/api/core";

export interface Entry { name: string; path: string; is_dir: boolean }
export interface TextFile { text: string; mtime: number }

export interface Backend {
  native: boolean;
  readText(path: string): Promise<TextFile>;
  writeText(path: string, text: string): Promise<number>;
  stat(path: string): Promise<number>;
  listDir(path: string): Promise<Entry[]>;
  walkFiles(root: string): Promise<string[]>;
  saveImage(docPath: string, bytes: Uint8Array, ext: string): Promise<string>;
  openExternal(target: string): Promise<void>;
  reveal(path: string): Promise<void>;
  fileUrl(path: string): string;
  pickFile(): Promise<string | null>;
  pickFolder(): Promise<string | null>;
  pickSavePath(suggested: string): Promise<string | null>;
}

const isTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const tauriBackend: Backend = {
  native: true,
  readText: (path) => invoke("read_text", { path }),
  writeText: (path, text) => invoke("write_text", { path, text }),
  stat: (path) => invoke("stat_mtime", { path }),
  listDir: (path) => invoke("list_dir", { path }),
  walkFiles: (root) => invoke("walk_files", { root, max: 20000 }),
  saveImage: (docPath, bytes, ext) => invoke("save_image", { docPath, bytes: Array.from(bytes), ext }),
  openExternal: (target) => invoke("open_external", { target }),
  reveal: (path) => invoke("reveal_in_finder", { path }),
  fileUrl: (path) => convertFileSrc(path),
  async pickFile() {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({
      multiple: false,
      filters: [
        { name: "Markdown", extensions: ["md", "markdown", "mdown", "mkd", "txt"] },
        { name: "JSON", extensions: ["json"] },
      ],
    });
    return (r as string) ?? null;
  },
  async pickFolder() {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const r = await open({ directory: true, multiple: false });
    return (r as string) ?? null;
  },
  async pickSavePath(suggested) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const r = await save({ defaultPath: suggested, filters: [{ name: "Markdown", extensions: ["md"] }] });
    return r ?? null;
  },
};

// Browser stand-in: files live in window.__INKSTONE_MOCK__ (set by tests), writes are recorded.
interface Mock { files: Record<string, string>; written: Record<string, string>; mtimes: Record<string, number> }
function mock(): Mock {
  const w = window as any;
  w.__INKSTONE_MOCK__ ??= { files: {}, written: {}, mtimes: {} };
  w.__INKSTONE_MOCK__.mtimes ??= {};
  return w.__INKSTONE_MOCK__;
}
const browserBackend: Backend = {
  native: false,
  async readText(path) {
    const m = mock();
    if (!(path in m.files)) throw new Error("Not found: " + path);
    return { text: m.files[path], mtime: m.mtimes[path] ?? 1 };
  },
  async writeText(path, text) {
    const m = mock();
    m.files[path] = text;
    m.written[path] = text;
    m.mtimes[path] = (m.mtimes[path] ?? 1) + 1;
    return m.mtimes[path];
  },
  async stat(path) { return mock().mtimes[path] ?? 1; },
  async listDir(path) {
    const m = mock();
    const pre = path.replace(/\/$/, "") + "/";
    const seen = new Map<string, Entry>();
    for (const f of Object.keys(m.files)) {
      if (!f.startsWith(pre)) continue;
      const rest = f.slice(pre.length);
      const [head, ...tail] = rest.split("/");
      seen.set(head, { name: head, path: pre + head, is_dir: tail.length > 0 });
    }
    return [...seen.values()].sort((a, b) => Number(b.is_dir) - Number(a.is_dir) || a.name.localeCompare(b.name));
  },
  async walkFiles(root) { return Object.keys(mock().files).filter((f) => f.startsWith(root)); },
  async saveImage() { return "assets/pasted.png"; },
  async openExternal(t) { window.open(t, "_blank"); },
  async reveal() {},
  fileUrl: (path) => (mock() as any).urls?.[path] ?? path,
  async pickFile() { return null; },
  async pickFolder() { return null; },
  async pickSavePath(s) { return s; },
};

export const backend: Backend = isTauri ? tauriBackend : browserBackend;
