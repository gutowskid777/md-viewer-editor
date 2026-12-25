// The tab strip at the top of the window: one tab per open file, like a browser.
// Click to switch, drag to reorder, x (or middle-click) to close, double-click the empty strip for a new tab.

export interface TabInfo {
  id: number;
  title: string;
  tip: string;
  dirty: boolean;
  active: boolean;
}

export interface TabStripEvents {
  activate(id: number): void;
  close(id: number): void;
  move(id: number, toIndex: number): void;
  newTab(): void;
}

export class TabStrip {
  private items: TabInfo[] = [];
  private dragging = false;

  constructor(readonly el: HTMLElement, readonly on: TabStripEvents) {
    el.addEventListener("dblclick", (e) => {
      if (e.target === el) on.newTab();
    });
  }

  render(items: TabInfo[]) {
    this.items = items;
    if (this.dragging) return;
    this.el.textContent = "";
    for (const t of items) this.el.appendChild(this.tabEl(t));
    const act = this.el.querySelector(".tab.active") as HTMLElement | null;
    act?.scrollIntoView({ block: "nearest", inline: "nearest" });
  }

  private tabEl(t: TabInfo) {
    const d = document.createElement("div");
    d.className = "tab" + (t.active ? " active" : "") + (t.dirty ? " dirty" : "");
    d.dataset.id = String(t.id);
    d.title = t.tip;
    d.setAttribute("role", "tab");
    d.setAttribute("aria-selected", String(t.active));
    const name = document.createElement("span");
    name.className = "tab-name";
    name.textContent = t.title;
    const x = document.createElement("span");
    x.className = "tab-close";
    x.title = "Close tab (Cmd+W)";
    x.setAttribute("aria-label", "Close tab");
    x.addEventListener("mousedown", (e) => e.stopPropagation());
    x.addEventListener("click", (e) => {
      e.stopPropagation();
      this.on.close(t.id);
    });
    d.append(name, x);
    d.addEventListener("auxclick", (e) => {
      if (e.button === 1) { e.preventDefault(); this.on.close(t.id); }
    });
    d.addEventListener("mousedown", (e) => {
      if (e.button !== 0) return;
      e.preventDefault();
      this.on.activate(t.id);
      this.startDrag(e, t.id);
    });
    return d;
  }

  /** Pointer-based reordering (HTML drag and drop is taken by the window's file drop). */
  private startDrag(e: MouseEvent, id: number) {
    const startX = e.clientX;
    const el = this.el.querySelector(`.tab[data-id="${id}"]`) as HTMLElement | null;
    if (!el) return;
    let moved = false;
    const move = (ev: MouseEvent) => {
      const dx = ev.clientX - startX;
      if (!moved && Math.abs(dx) < 5) return;
      if (!moved) { moved = true; this.dragging = true; el.classList.add("dragging"); }
      el.style.transform = `translateX(${dx}px)`;
      // Where would it land? Compare the pointer with the middle of every other tab.
      const others = (Array.from(this.el.children) as HTMLElement[]).filter((c) => c !== el);
      let index = 0;
      for (const o of others) {
        const r = o.getBoundingClientRect();
        if (ev.clientX > r.left + r.width / 2) index++;
      }
      el.dataset.target = String(index);
    };
    const up = () => {
      window.removeEventListener("mousemove", move);
      window.removeEventListener("mouseup", up);
      if (!moved) return;
      this.dragging = false;
      const target = Number(el.dataset.target ?? -1);
      el.style.transform = "";
      el.classList.remove("dragging");
      if (target >= 0) this.on.move(id, target);
      else this.render(this.items);
    };
    window.addEventListener("mousemove", move);
    window.addEventListener("mouseup", up);
  }
}
