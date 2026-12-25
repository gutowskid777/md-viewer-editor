// Cmd+P: type a few letters of a file name, press Enter.

function score(q: string, path: string): number {
  const p = path.toLowerCase();
  const base = p.slice(p.lastIndexOf("/") + 1);
  if (!q) return 1;
  let s = 0;
  if (base.startsWith(q)) s += 100;
  else if (base.includes(q)) s += 60;
  else if (p.includes(q)) s += 30;
  // subsequence match
  let i = 0;
  let last = -1;
  for (const ch of q) {
    const j = p.indexOf(ch, i);
    if (j < 0) return 0;
    if (j === last + 1) s += 3;
    if (j > p.lastIndexOf("/")) s += 2;
    last = j;
    i = j + 1;
  }
  return s + 10 - Math.min(10, p.split("/").length);
}

export function quickOpen(files: string[], root: string | null, onPick: (path: string) => void) {
  const rootEl = document.getElementById("modal-root")!;
  const back = document.createElement("div");
  back.className = "modal-back qo-back";
  const box = document.createElement("div");
  box.className = "qo";
  const input = document.createElement("input");
  input.placeholder = "Open a file by name";
  input.spellcheck = false;
  const list = document.createElement("div");
  list.className = "qo-list";
  box.append(input, list);
  back.appendChild(box);
  rootEl.appendChild(back);
  input.focus();
  let sel = 0;
  let shown: string[] = [];
  const rel = (p: string) => (root && p.startsWith(root + "/") ? p.slice(root.length + 1) : p);
  const draw = () => {
    const q = input.value.trim().toLowerCase();
    shown = files
      .map((f) => ({ f, s: score(q, rel(f)) }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s)
      .slice(0, 60)
      .map((x) => x.f);
    sel = Math.min(sel, Math.max(0, shown.length - 1));
    list.textContent = "";
    shown.forEach((f, i) => {
      const r = rel(f);
      const row = document.createElement("div");
      row.className = "qo-item" + (i === sel ? " sel" : "");
      const name = document.createElement("span");
      name.className = "qo-name";
      name.textContent = r.slice(r.lastIndexOf("/") + 1);
      const dir = document.createElement("span");
      dir.className = "qo-dir";
      dir.textContent = r.includes("/") ? r.slice(0, r.lastIndexOf("/")) : "";
      row.append(name, dir);
      row.onmousedown = (e) => { e.preventDefault(); close(); onPick(f); };
      list.appendChild(row);
    });
    if (!shown.length) {
      const e = document.createElement("div");
      e.className = "sb-empty";
      e.textContent = files.length ? "No match" : "Open a folder first (Cmd+Shift+O)";
      list.appendChild(e);
    }
    (list.children[sel] as HTMLElement | undefined)?.scrollIntoView({ block: "nearest" });
  };
  const close = () => back.remove();
  input.oninput = () => { sel = 0; draw(); };
  input.onkeydown = (e) => {
    if (e.key === "ArrowDown") { sel = Math.min(shown.length - 1, sel + 1); draw(); e.preventDefault(); }
    else if (e.key === "ArrowUp") { sel = Math.max(0, sel - 1); draw(); e.preventDefault(); }
    else if (e.key === "Enter") { e.preventDefault(); const f = shown[sel]; close(); if (f) onPick(f); }
    else if (e.key === "Escape") { e.preventDefault(); close(); }
    e.stopPropagation();
  };
  back.onmousedown = (e) => { if (e.target === back) close(); };
  draw();
}
