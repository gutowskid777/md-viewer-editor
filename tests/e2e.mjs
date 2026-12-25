// Browser tests against the real built frontend (dist/), with a stand-in for the native file layer.
// Run: npm run build && node tests/e2e.mjs (needs Google Chrome installed)
import { chromium } from "playwright";
import fs from "node:fs";
import path from "node:path";
import http from "node:http";
import assert from "node:assert/strict";

const APP = path.resolve(import.meta.dirname, "..");
const SHOTS = path.join(APP, "tests/shots");

function serve(dir) {
  const types = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".woff2": "font/woff2", ".png": "image/png", ".svg": "image/svg+xml" };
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

// Files to round-trip: this repo's own, plus every .md under MD_DIR if it is set (read only, never written).
const FEATURES = path.join(APP, "tests/fixtures/features.md");
const NOTES = path.join(APP, "tests/fixtures/launch-week.md");
const LONG = path.join(APP, "README.md");
const targets = [NOTES, LONG];
if (process.env.MD_DIR) {
  for (const f of fs.readdirSync(process.env.MD_DIR, { recursive: true })) {
    if (f.endsWith(".md") && !/credential|node_modules/.test(f)) targets.push(path.join(process.env.MD_DIR, f));
  }
}
const files = {};
for (const t of [...targets, FEATURES]) files[t] = fs.readFileSync(t, "utf8");
files["/tmp/inkstone-test/crlf.md"] = "﻿# CRLF file\r\n\r\n- item one\r\n- item two\r\n";
files["/tmp/inkstone-test/mixed.md"] = "mixed\nline\r\nendings\rkept\n\n";
files["/tmp/inkstone-test/data.json"] = JSON.stringify({ a: 1, list: [1, 2, 3], nested: { ok: true } }, null, 2) + "\n";

files["/tmp/inkstone-test/long.md"] = Array(6).fill(files[LONG]).join("\n\n");

const srv = await serve(path.join(APP, "dist"));
const url = `http://localhost:${srv.address().port}/`;
const browser = await chromium.launch({ channel: "chrome" });
let failures = 0;
const check = async (name, fn) => {
  try { await fn(); console.log("ok   ", name); } catch (e) { failures++; console.log("FAIL ", name, "\n      ", e.message.split("\n").slice(0, 14).join("\n       ")); }
};

async function newPage(theme = "light", size = { width: 1280, height: 860 }) {
  const ctx = await browser.newContext({ viewport: size, deviceScaleFactor: 2 });
  await ctx.addInitScript(({ files, theme }) => {
    window.__INKSTONE_MOCK__ = { files, written: {}, mtimes: {} };
    if (!sessionStorage.getItem("seeded")) {
      sessionStorage.setItem("seeded", "1");
      localStorage.setItem("ink.theme", JSON.stringify(theme));
      localStorage.setItem("ink.root", JSON.stringify(null));
    }
  }, { files, theme });
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await page.goto(url);
  await page.waitForFunction(() => window.__ink);
  return { page, ctx, errors };
}

await check("round trip: every file saves byte-identical when unchanged", async () => {
  const { page, ctx, errors } = await newPage();
  const bad = [];
  for (const t of [...targets, "/tmp/inkstone-test/crlf.md", "/tmp/inkstone-test/mixed.md"]) {
    const out = await page.evaluate(async (p) => {
      await window.__ink.openPath(p);
      const dirty = window.__ink.isDirty();
      await window.__ink.saveDoc();
      return { dirty, written: window.__INKSTONE_MOCK__.written[p] };
    }, t);
    if (out.dirty || out.written !== files[t]) bad.push(path.basename(path.dirname(t)) + "/" + path.basename(t));
  }
  assert.deepEqual(errors, []);
  assert.deepEqual(bad, [], "changed on save: " + bad.join(", "));
  console.log(`      (${targets.length + 2} files)`);
  await ctx.close();
});

await check("edit is local: typing one word changes only those bytes", async () => {
  const { page, ctx } = await newPage();
  const r = await page.evaluate(async (p) => {
    await window.__ink.openPath(p);
    const v = window.__ink.view();
    const pos = v.state.doc.line(3).to;
    v.dispatch({ changes: { from: pos, insert: " EDITED" } });
    await window.__ink.saveDoc();
    return window.__INKSTONE_MOCK__.written[p];
  }, NOTES);
  const orig = files[NOTES];
  const lines = orig.split("\n");
  lines[2] += " EDITED";
  assert.equal(r, lines.join("\n"));
  await ctx.close();
});

await check("CRLF file stays CRLF after an edit, BOM kept", async () => {
  const { page, ctx } = await newPage();
  const r = await page.evaluate(async () => {
    const p = "/tmp/inkstone-test/crlf.md";
    await window.__ink.openPath(p);
    const v = window.__ink.view();
    v.dispatch({ changes: { from: v.state.doc.length, insert: v.state.lineBreak + "new line" } });
    await window.__ink.saveDoc();
    return window.__INKSTONE_MOCK__.written[p];
  });
  assert.equal(r, "﻿# CRLF file\r\n\r\n- item one\r\n- item two\r\n\r\nnew line");
  await ctx.close();
});

await check("JSON opens read only with highlighting", async () => {
  const { page, ctx } = await newPage();
  const r = await page.evaluate(async () => {
    await window.__ink.openPath("/tmp/inkstone-test/data.json");
    const v = window.__ink.view();
    return { ro: v.state.readOnly, tokens: v.dom.querySelectorAll(".tok-propertyName").length, badge: document.getElementById("badge").textContent };
  });
  assert.equal(r.ro, true);
  assert.ok(r.tokens > 0, "no highlighted keys");
  assert.match(r.badge, /Read only/);
  await ctx.close();
});

await check("theme switch: light to dark and back, remembered after reload", async () => {
  const { page, ctx } = await newPage("light");
  const bg = () => page.evaluate(() => getComputedStyle(document.querySelector(".cm-editor")).backgroundColor);
  const light = await bg();
  await page.evaluate(() => window.__ink.runAction("theme-dark", "ui"));
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  const dark = await bg();
  assert.notEqual(light, dark);
  await page.reload();
  await page.waitForFunction(() => window.__ink);
  assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), "dark");
  await page.evaluate(() => window.__ink.runAction("theme-light", "ui"));
  assert.equal(await bg(), light);
  await ctx.close();
});

await check("live rendering: marks hidden, widgets drawn, source toggle shows raw text", async () => {
  const { page, ctx, errors } = await newPage("light", { width: 1280, height: 2600 });
  await page.evaluate((p) => window.__ink.openPath(p), FEATURES);
  await page.waitForSelector(".ink-math-block .katex", { timeout: 8000 });
  await page.waitForSelector(".ink-mermaid svg", { timeout: 8000 });
  const r = await page.evaluate(() => {
    const d = window.__ink.view().dom;
    return {
      h1: d.querySelectorAll(".ink-h1").length,
      table: d.querySelectorAll("table.ink-table").length,
      checks: d.querySelectorAll(".ink-check").length,
      bullets: d.querySelectorAll(".ink-bullet").length,
      math: d.querySelectorAll(".ink-math-block .katex").length,
      mermaid: d.querySelectorAll(".ink-mermaid svg").length,
      fm: d.querySelectorAll(".ink-frontmatter").length,
      hashVisible: d.querySelector(".ink-h1").textContent.includes("#"),
      code: d.querySelectorAll(".ink-code-line .tok-keyword").length,
    };
  });
  assert.equal(r.h1, 1);
  assert.equal(r.table, 1);
  assert.equal(r.checks, 2);
  assert.ok(r.bullets >= 4);
  assert.equal(r.math, 1, "math not rendered");
  assert.equal(r.mermaid, 1, "mermaid not rendered");
  assert.equal(r.fm, 1);
  assert.equal(r.hashVisible, false);
  assert.ok(r.code > 0, "code not highlighted");
  await page.evaluate(() => window.__ink.runAction("source", "ui"));
  const src = await page.evaluate(() => ({
    tables: window.__ink.view().dom.querySelectorAll("table.ink-table").length,
    text: window.__ink.view().contentDOM.textContent.includes("| Metric |"),
  }));
  assert.equal(src.tables, 0);
  assert.equal(src.text, true);
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check("clicking a heading reveals its # marks; clicking a checkbox toggles the source", async () => {
  const { page, ctx } = await newPage();
  await page.evaluate((p) => window.__ink.openPath(p), FEATURES);
  await page.click(".ink-h2 >> nth=0");
  const shown = await page.evaluate(() => window.__ink.view().dom.querySelector(".ink-h2").textContent);
  assert.match(shown, /^## /);
  await page.click(".ink-check-wrap >> nth=1");
  const txt = await page.evaluate(() => window.__ink.view().state.doc.toString());
  assert.match(txt, /- \[x\] Open task/);
  await ctx.close();
});

await check("links: a website or a PDF opens, a link to an app or a script never runs", async () => {
  const { page, ctx } = await newPage();
  await page.evaluate(async () => {
    window.__opened = [];
    window.open = (u) => { window.__opened.push(u); return null; };
    const p = "/tmp/inkstone-test/links.md";
    window.__INKSTONE_MOCK__.files[p] = "[site](https://example.com)\n\n[pdf](docs/a.pdf)\n\n[app](/System/Applications/Calculator.app)\n\n[script](run.command)\n\n| t |\n| - |\n| [cell](x.app) |\n";
    await window.__ink.openPath(p);
  });
  for (const t of ["site", "pdf", "app", "script", "cell"]) await page.click(`.ink-link:has-text("${t}")`, { modifiers: ["Meta"] });
  assert.deepEqual(await page.evaluate(() => window.__opened), ["https://example.com", "/tmp/inkstone-test/docs/a.pdf"]);
  await ctx.close();
});

// ---------- tabs ----------
const tabsOf = (page) => page.evaluate(() => window.__ink.tabs());
const names = (ts) => ts.map((t) => (t.path ? path.basename(t.path) : "Untitled") + (t.active ? "*" : "") + (t.dirty ? "!" : ""));

await check("tabs: opening adds a tab, reopening focuses it, keys switch, Cmd+T and Cmd+W work", async () => {
  const { page, ctx, errors } = await newPage();
  await page.evaluate((p) => window.__ink.openPath(p), NOTES);
  await page.evaluate((p) => window.__ink.openPath(p), LONG);
  assert.deepEqual(names(await tabsOf(page)), ["launch-week.md", "README.md*"]);
  assert.equal(await page.locator("#tabs .tab").count(), 2);
  await page.evaluate((p) => window.__ink.openPath(p), NOTES);
  assert.deepEqual(names(await tabsOf(page)), ["launch-week.md*", "README.md"], "reopen should focus, not duplicate");
  await page.keyboard.press("Meta+Shift+BracketRight");
  assert.deepEqual(names(await tabsOf(page)), ["launch-week.md", "README.md*"]);
  await page.keyboard.press("Control+Tab");
  assert.equal((await tabsOf(page))[0].active, true, "Ctrl+Tab wraps to the first tab");
  await page.keyboard.press("Meta+Shift+BracketLeft");
  assert.equal((await tabsOf(page))[1].active, true);
  await page.click("#tabs .tab >> nth=0");
  assert.equal((await tabsOf(page))[0].active, true, "click switches");
  await page.keyboard.press("Meta+t");
  assert.deepEqual(names(await tabsOf(page)), ["launch-week.md", "README.md", "Untitled*"]);
  await page.keyboard.press("Meta+w");
  assert.equal((await tabsOf(page)).length, 2, "Cmd+W closes a clean tab without asking");
  assert.deepEqual(errors, []);
  await ctx.close();
});

await check("tabs: unsaved dot, Cmd+W asks first, Cancel keeps the tab, Don't Save closes it", async () => {
  const { page, ctx } = await newPage();
  await page.evaluate((p) => window.__ink.openPath(p), NOTES);
  await page.evaluate((p) => window.__ink.openPath(p), LONG);
  await page.evaluate(() => { const v = window.__ink.view(); v.dispatch({ changes: { from: 0, insert: "x" } }); });
  await page.waitForTimeout(200);
  assert.equal(await page.locator("#tabs .tab.active.dirty").count(), 1, "no unsaved dot");
  await page.keyboard.press("Meta+w");
  await page.waitForSelector(".modal");
  await page.click(".modal button:has-text('Cancel')");
  assert.equal((await tabsOf(page)).length, 2);
  await page.keyboard.press("Meta+w");
  await page.click(".modal button:has-text(\"Don't Save\")");
  assert.deepEqual(names(await tabsOf(page)), ["launch-week.md*"]);
  assert.equal(await page.evaluate(() => Object.keys(window.__INKSTONE_MOCK__.written).length), 0, "nothing written");
  await ctx.close();
});

await check("tabs: drag to reorder, and the open tabs come back after a relaunch", async () => {
  const { page, ctx } = await newPage();
  await page.evaluate((p) => window.__ink.openPath(p), NOTES);
  await page.evaluate((p) => window.__ink.openPath(p), LONG);
  await page.evaluate((p) => window.__ink.openPath(p), FEATURES);
  const first = await page.locator("#tabs .tab >> nth=0").boundingBox();
  const last = await page.locator("#tabs .tab >> nth=2").boundingBox();
  await page.mouse.move(first.x + 20, first.y + first.height / 2);
  await page.mouse.down();
  await page.mouse.move(first.x + 60, first.y + 10, { steps: 4 });
  await page.mouse.move(last.x + last.width - 5, first.y + 10, { steps: 8 });
  await page.mouse.up();
  assert.deepEqual(names(await tabsOf(page)), ["README.md", "features.md", "launch-week.md*"]);
  await page.goto(url + "?restore");
  await page.waitForFunction(() => window.__ink && window.__ink.tabs().length === 3);
  assert.deepEqual(names(await tabsOf(page)), ["README.md", "features.md", "launch-week.md*"]);
  await ctx.close();
});

await check("sidebar is hidden by default and Cmd+\\ toggles it", async () => {
  const { page, ctx } = await newPage();
  const open = () => page.evaluate(() => getComputedStyle(document.getElementById("sidebar")).display !== "none");
  assert.equal(await open(), false);
  await page.keyboard.press("Meta+Backslash");
  assert.equal(await open(), true);
  await page.keyboard.press("Meta+Backslash");
  assert.equal(await open(), false);
  await ctx.close();
});

await check("scrolling: the page moves exactly with the wheel, no jumps", async () => {
  const { page, ctx } = await newPage("light", { width: 1280, height: 860 });
  await page.evaluate((p) => window.__ink.openPath(p), "/tmp/inkstone-test/long.md");
  await page.mouse.move(640, 430);
  let jumps = 0;
  for (let i = 0; i < 140; i++) {
    const before = await page.evaluate(() => {
      const v = window.__ink.view();
      const r = v.scrollDOM.getBoundingClientRect();
      window.__probe = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(".cm-line, .ink-block");
      return { top: window.__probe?.getBoundingClientRect().top ?? null, end: v.scrollDOM.scrollTop >= v.scrollDOM.scrollHeight - v.scrollDOM.clientHeight - 40 };
    });
    if (before.end) break;
    await page.mouse.wheel(0, 37);
    const after = await page.evaluate(() => new Promise((res) => requestAnimationFrame(() => requestAnimationFrame(() =>
      res(window.__probe?.isConnected ? window.__probe.getBoundingClientRect().top : null)))));
    if (before.top !== null && after !== null && Math.abs(before.top - after - 37) > 1.5) jumps++;
  }
  assert.equal(jumps, 0, `${jumps} jumps while scrolling`);
  await ctx.close();
});

// ---------- screenshots ----------
for (const theme of ["light", "dark"]) {
  await check(`screenshot (browser render): features, ${theme}`, async () => {
    const { page, ctx } = await newPage(theme, { width: 1240, height: 1500 });
    await page.evaluate((p) => window.__ink.openPath(p), FEATURES);
    await page.waitForSelector(".ink-mermaid svg", { timeout: 8000 });
    await page.waitForTimeout(500);
    await page.screenshot({ path: path.join(SHOTS, `browser-features-${theme}.png`) });
    await ctx.close();
  });
}

await browser.close();
srv.close();
console.log(failures ? `\n${failures} failed` : "\nall passed");
process.exit(failures ? 1 : 0);
