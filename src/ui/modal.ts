// Small in-app dialogs and toasts (no browser alert/confirm in a native webview).

export function ask(title: string, body: string, buttons: { id: string; label: string; primary?: boolean }[]): Promise<string> {
  return new Promise((resolve) => {
    const root = document.getElementById("modal-root")!;
    const back = document.createElement("div");
    back.className = "modal-back";
    const box = document.createElement("div");
    box.className = "modal";
    box.setAttribute("role", "dialog");
    const h = document.createElement("div");
    h.className = "modal-title";
    h.textContent = title;
    const p = document.createElement("div");
    p.className = "modal-body";
    p.textContent = body;
    const row = document.createElement("div");
    row.className = "modal-buttons";
    const done = (id: string) => {
      back.remove();
      document.removeEventListener("keydown", onKey, true);
      resolve(id);
    };
    for (const b of buttons) {
      const btn = document.createElement("button");
      btn.textContent = b.label;
      if (b.primary) btn.className = "primary";
      btn.onclick = () => done(b.id);
      row.appendChild(btn);
    }
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); done("cancel"); }
      if (e.key === "Enter") {
        e.preventDefault(); e.stopPropagation();
        done(buttons.find((b) => b.primary)?.id ?? buttons[0].id);
      }
    };
    document.addEventListener("keydown", onKey, true);
    box.append(h, p, row);
    back.appendChild(box);
    root.appendChild(back);
    (row.querySelector("button.primary") as HTMLButtonElement | null)?.focus();
  });
}

let toastTimer: number | undefined;
export function toast(msg: string, ms = 1800) {
  let el = document.getElementById("toast");
  if (!el) {
    el = document.createElement("div");
    el.id = "toast";
    document.body.appendChild(el);
  }
  el.textContent = msg;
  el.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el!.classList.remove("show"), ms);
}
