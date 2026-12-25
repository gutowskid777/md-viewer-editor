// Scroll smoothness probe: wheel-scrolls long documents and records every frame where the content
// does not move by exactly the wheel distance (a visible jump), plus slow frames.
// Run: npm run build && node tests/scroll-measure.mjs [file.md ...]
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";

const APP = path.resolve(import.meta.dirname, "..");

function serve(dir) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2" };
  const srv = http.createServer((req, res) => {
    let p = decodeURIComponent(req.url.split("?")[0]);
    if (p === "/") p = "/index.html";
    const f = path.join(dir, p);
    if (!f.startsWith(dir) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { "content-type": types[path.extname(f)] || "application/octet-stream" });
    fs.createReadStream(f).pipe(res);
  });
  return new Promise((r) => srv.listen(0, () => r(srv)));
}

// Documents: the files you name, or this repo's README repeated until it is long (about 500 KB).
const files = {};
for (const f of process.argv.slice(2)) files[path.resolve(f)] = fs.readFileSync(f, "utf8");
if (!Object.keys(files).length) {
  const readme = fs.readFileSync(path.join(APP, "README.md"), "utf8") + "\n\n";
  files["/tmp/inkstone-test/big.md"] = readme.repeat(Math.ceil(500_000 / readme.length));
}

const srv = await serve(path.join(APP, "dist"));
const url = `http://localhost:${srv.address().port}/`;
const browser = await chromium.launch({ channel: "chrome" });
const results = [];
for (const file of Object.keys(files)) {
  const ctx = await browser.newContext({ viewport: { width: 1280, height: 860 }, deviceScaleFactor: 2 });
  await ctx.addInitScript(({ files }) => {
    window.__INKSTONE_MOCK__ = { files, written: {}, mtimes: {} };
    localStorage.setItem("ink.root", "null");
  }, { files });
  const page = await ctx.newPage();
  await page.goto(url);
  await page.waitForFunction(() => window.__ink);
  await page.evaluate((p) => window.__ink.openPath(p), file);
  await page.waitForTimeout(300);
  await page.evaluate(() => {
    window.__long = [];
    window.__writes = []; window.__hchanges = 0;
    const sd = window.__ink.view().scrollDOM;
    const desc = Object.getOwnPropertyDescriptor(Element.prototype, "scrollTop");
    Object.defineProperty(sd, "scrollTop", { get() { return desc.get.call(this); }, set(v) { window.__writes.push(Math.round(v - desc.get.call(this))); desc.set.call(this, v); }, configurable: true });
    let lastH = sd.scrollHeight;
    new ResizeObserver(() => { if (sd.scrollHeight !== lastH) { window.__hchanges++; lastH = sd.scrollHeight; } }).observe(window.__ink.view().contentDOM);
    new PerformanceObserver((l) => { for (const e of l.getEntries()) window.__long.push(Math.round(e.duration)); }).observe({ type: "longtask", buffered: false });
  });
  await page.mouse.move(640, 430);
  const step = 37;
  const out = { file: path.basename(file), frames: 0, jumps: 0, worst: 0, slow: 0, slowest: 0, corrected: 0 };
  // Probe: the line at the middle of the screen; after each wheel tick it must move up by exactly `step`.
  const probe = () => page.evaluate(() => {
    const v = window.__ink.view();
    const r = v.scrollDOM.getBoundingClientRect();
    const el = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(".cm-line, .ink-block, .cm-widgetBuffer") ?? null;
    window.__probe = el;
    return { top: el ? el.getBoundingClientRect().top : null, st: v.scrollDOM.scrollTop, max: v.scrollDOM.scrollHeight - v.scrollDOM.clientHeight };
  });
  const snap = () => page.evaluate(() => { const v = window.__ink.view(); const r = v.scrollDOM.getBoundingClientRect(); const pr = window.__probe; return [...v.contentDOM.children].filter((e) => !pr || e.getBoundingClientRect().top <= pr.getBoundingClientRect().top).map((e) => ({ k: e.className + "|" + e.textContent.slice(0, 40), h: Math.round(e.getBoundingClientRect().height * 10) / 10, mt: getComputedStyle(e).marginTop })); });
  let prev = await probe();
  let before = process.env.DEBUG ? await snap() : null;
  for (let i = 0; i < (process.env.STEPS ? Number(process.env.STEPS) : 4000); i++) {
    const t0 = Date.now();
    await page.mouse.wheel(0, step);
    const now = await page.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() => {
      const v = window.__ink.view();
      const el = window.__probe;
      res({ top: el && el.isConnected ? el.getBoundingClientRect().top : null, st: v.scrollDOM.scrollTop, max: v.scrollDOM.scrollHeight - v.scrollDOM.clientHeight });
    }))));
    const lh = await page.evaluate(() => { const o = window.__ink.view().viewState.heightOracle; return o.lineHeight.toFixed(2) + "/" + o.charWidth.toFixed(2); });
    if (out.lastLH && lh !== out.lastLH) { out.oracleFlips = (out.oracleFlips || 0) + 1; if (process.env.DEBUG) console.log("flip", out.lastLH, "->", lh, "at step", i); }
    out.lastLH = lh;
    const dt = Date.now() - t0;
    out.frames++;
    if (dt > 50) { out.slow++; out.slowest = Math.max(out.slowest, dt); }
    if (prev.top !== null && now.top !== null && now.st < now.max - 1) {
      const moved = prev.top - now.top;
      const err = Math.abs(moved - (now.st - prev.st));
      const off = Math.abs(moved - step);
      if (off > 1.5 && process.env.DEBUG) { const after = await snap(); const bm = new Map(before.map((x) => [x.k, x])); console.log("DIFF", after.filter((x) => bm.has(x.k) && bm.get(x.k).h !== x.h).map((x) => x.k + " " + bm.get(x.k).h + "->" + x.h), "new:", after.filter((x) => !bm.has(x.k)).map((x) => x.k + " " + x.h), "gone:", before.filter((x) => !after.some((y) => y.k === x.k)).map((x) => x.k + " " + x.h)); }
      if (off > 1.5 && process.env.DEBUG) console.log("jump", Math.round(moved), "st", prev.st, "->", now.st, await page.evaluate(() => { const v = window.__ink.view(); const r = v.scrollDOM.getBoundingClientRect(); return [...v.contentDOM.children].filter((e) => { const b = e.getBoundingClientRect(); return b.bottom > r.top - 300 && b.top < r.bottom; }).map((e) => Math.round(e.getBoundingClientRect().top - r.top) + ":" + e.className.replace("cm-line", "").trim() + ":" + e.textContent.slice(0, 30)).join("\n   "); }));
      if (off > 1.5) { out.jumps++; out.worst = Math.max(out.worst, Math.round(off)); }
      if (err > 1.5) out.corrected++;
    }
    if (now.st >= now.max - 1) break;
    prev = await probe();
    if (process.env.DEBUG) before = await snap();
  }
  const long = await page.evaluate(() => window.__long);
  const w = await page.evaluate(() => window.__writes.filter((d) => d !== 0));
  out.scrollWrites = w.length; out.writeSum = w.reduce((a, b) => a + Math.abs(b), 0);
  out.heightChanges = await page.evaluate(() => window.__hchanges);
  out.longTasks = long.length; out.longestTask = Math.max(0, ...long);
  results.push(out);
  console.log(JSON.stringify(out));
  await ctx.close();
}
await browser.close();
srv.close();
