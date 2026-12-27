import { writeFileSync } from "node:fs";
import { createRequire } from "node:module";
const [repo, spec, size = "1024x768", scale = "2", rounds = "3", keep = ""] = process.argv.slice(2);
const { chromium } = createRequire(`${repo}/tools/e2e/package.json`)("playwright-core");
const [width, height] = size.split("x").map(Number);
const args = process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split(" ") : ["--use-angle=metal", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu"];
const launch = { headless: process.env.HEADED !== "1", args, ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : { channel: "chrome" }) };
const sites = spec.split(",").map((s) => (s.includes("=") ? s.split("=") : ["page", s]));
const view = { viewport: { width, height }, deviceScaleFactor: +scale };

async function open(context, url) {
  const page = await context.newPage();
  await page.goto(`${url}/?api=webgpu&state=1&dev=1`);
  await page.locator('.editor[data-status="ready"]').waitFor({ timeout: 300000 });
  const empty = await page.locator(".editor").getAttribute("data-world");
  await page.locator('.welcome [data-starter="station-street"]').click();
  await page.waitForFunction((empty) => {
    const { world, meshes, farTier } = document.querySelector(".editor").dataset;
    const hud = (name) => [...document.querySelectorAll(".editor-hud dl > div")].find((r) => r.querySelector("dt")?.textContent === name)?.querySelector("dd")?.textContent ?? "";
    const all = (text) => { const m = /^(\d+) of (\d+)/.exec(text); return m !== null && m[1] === m[2] && m[1] !== "0"; };
    return world !== empty && meshes === "settled" && farTier === "ready" && all(hud("Part meshes")) && all(hud("Far model meshes"));
  }, empty, { timeout: 300000, polling: 250 });
  await page.waitForTimeout(3000);
  await page.evaluate(() => {
    const el = document.querySelector(".editor"); let f = el[Object.keys(el).find((k) => k.startsWith("__reactFiber"))], e = null;
    while (f && !e) { if (f.memoizedProps?.editor?.backend) e = f.memoizedProps.editor; f = f.return; }
    if (!e.backend.renderer.backend.device) throw new Error("this browser fell back to WebGL2");
    const b = e.backend, G = (globalThis.__gpu = { frames: [] }), queue = (G.device = b.renderer.backend.device).queue;
    const lp = b.pipeline, draw = lp.render.bind(lp), frame = b.renderFrame.bind(b); let drew = false;
    lp.render = (...a) => { drew = true; draw(...a); };
    b.renderFrame = (...a) => {
      drew = false; const mine = { at: performance.now() }; const k = G.frames.push(mine) - 1; performance.mark(`frame ${k}`);
      frame(...a); if (globalThis.__busy) while (performance.now() - mine.at < globalThis.__busy); mine.script = performance.now() - mine.at; mine.drew = drew; performance.mark(`frame ${k} ${drew ? "drew" : "idle"}`);
      if (drew) void queue.onSubmittedWorkDone().then(() => { mine.whole = performance.now() - mine.at; performance.mark(`done ${k}`); });
    };
    if (!b.sun.castShadow || b.sun.shadow.intensity === 0) b.setShadows(true);
  });
  return page;
}

async function zoom(page) {
  const box = await page.locator("canvas.scene").boundingBox();
  const next = (n) => page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise((d) => requestAnimationFrame(d)); }, n);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.waitForTimeout(1500);
  if (process.env.BUSY) await page.evaluate((busy) => { globalThis.__busy = busy; for (const n of ["draw", "drawIndexed"]) GPURenderPassEncoder.prototype[n] = () => {}; }, +process.env.BUSY);
  await page.evaluate(async () => { const G = globalThis.__gpu; await G.device.queue.onSubmittedWorkDone(); G.frames.length = 0; });
  for (const by of [-160, 160]) for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, by); await next(3); }
  await page.waitForTimeout(1200);
  return page.evaluate(() => globalThis.__gpu.frames.splice(0));
}

const q = (list, p) => (list.length ? [...list].sort((a, b) => a - b)[Math.min(list.length - 1, Math.floor(list.length * p))] : NaN);
const gaps = (list) => list.slice(1).map((x, k) => x - list[k]);
const widest = (list) => Math.max(0, ...gaps(list));

function read(frames, trace) {
  const process = new Map(), thread = new Map();
  for (const e of trace) if (e.ph === "M") { if (e.name === "process_name") process.set(e.pid, e.args.name); if (e.name === "thread_name") thread.set(`${e.pid} ${e.tid}`, e.args.name); }
  const on = (e) => thread.get(`${e.pid} ${e.tid}`), ms = (ts) => ts / 1000, marks = new Map();
  let page = null;
  for (const e of trace) if (e.cat.includes("blink.user_timing") && /^(frame|done) \d+/.test(e.name)) { marks.set(e.name, ms(e.ts)); page = e.pid; }
  const sent = new Map(), heard = [];
  for (const e of trace) if (e.name === "DawnReturnCommands") { const id = e.id ?? e.id2?.local ?? e.id2?.global ?? e.bind_id; if (e.ph === "s") sent.set(id, ms(e.ts)); else if (e.ph === "f" && e.pid === page) heard.push([ms(e.ts), id]); }
  heard.sort((a, b) => a[0] - b[0]);
  const tasks = (name, pid) => trace.filter((e) => e.name === "RunTask" && e.ph === "X" && on(e) === name && (pid === null || e.pid === pid)).map((e) => ({ at: ms(e.ts), dur: e.dur / 1000 })).sort((a, b) => a.at - b.at);
  const main = tasks("CrRendererMain", page), chip = tasks("CrGpuMain", null);
  const begun = new Map(), shown = [], states = {};
  for (const e of trace) if (e.name === "PipelineReporter" && e.pid === page) {
    const id = e.id ?? e.id2?.local ?? e.id2?.global, info = e.args?.frame_reporter ?? e.args?.chrome_frame_reporter;
    if (e.ph === "b") begun.set(id, info?.state); else if (e.ph === "e") { const state = begun.get(id); if (/PRESENTED_ALL/.test(state ?? "")) shown.push(ms(e.ts)); states[state] = (states[state] ?? 0) + 1; }
  }
  shown.sort((a, b) => a - b);
  const list = [];
  frames.forEach((f, k) => {
    if (!f.drew || !marks.has(`frame ${k}`) || !marks.has(`done ${k}`)) return;
    const at = marks.get(`frame ${k}`), told = marks.get(`done ${k}`); let id = null;
    for (const [ts, flow] of heard) { if (ts > told) break; id = flow; }
    list.push({ k, at, script: f.script, told: told - at, chip: (sent.get(id) ?? NaN) - at, shown: (shown.find((s) => s >= at + f.script) ?? NaN) - at });
  });
  const from = list[0].at, to = Math.max(...list.map((f) => f.at + f.told)), inside = (t) => t >= from && t <= to;
  return { list, main: main.filter((t) => inside(t.at)), chip: chip.filter((t) => inside(t.at)), shown: shown.filter(inside), states };
}

const CATEGORIES = ["blink.user_timing", "disabled-by-default-devtools.timeline", "disabled-by-default-devtools.timeline.frame", "disabled-by-default-gpu.dawn"];
const all = [];
for (let round = 1; round <= +rounds; round++) for (const [tag, url] of round % 2 ? sites : [...sites].reverse()) {
  const browser = await chromium.launch(launch), page = await open(await browser.newContext(view), url);
  await browser.startTracing(page, { categories: CATEGORIES, screenshots: false }); const frames = await zoom(page); const raw = await browser.stopTracing();
  await browser.close(); if (keep) writeFileSync(`${keep}-${tag}-${round}.json`, raw);
  const { list, main, chip, shown, states } = read(frames, JSON.parse(raw.toString()).traceEvents);
  const top = list.reduce((a, b) => (b.told > a.told ? b : a)), from = list.indexOf(top), n = (x) => x.toFixed(0);
  const row = { tag, told: top.told, chip: Math.max(...list.map((f) => f.chip).filter(Number.isFinite)), start: widest(list.map((f) => f.at)), done: widest(list.map((f) => f.at + f.chip).filter(Number.isFinite)), shown: widest(shown), main: Math.max(...main.map((t) => t.dur)), gpu: Math.max(...chip.map((t) => t.dur)) };
  all.push(row);
  console.log(`round ${round} ${tag}: ${list.length} frames drawn, ${shown.length} shown | longest until the page is told ${n(row.told)}, until the graphics process is done ${n(row.chip)} | widest gap between starts ${n(row.start)}, between finishes ${n(row.done)}, between frames on screen ${n(row.shown)} | longest task: page ${n(row.main)}, graphics process ${n(row.gpu)} ms | ${JSON.stringify(states)}`);
  for (const f of list.slice(Math.max(0, from - 2), from + 8)) { const busy = (tasks) => tasks.reduce((sum, t) => sum + Math.max(0, Math.min(t.at + t.dur, f.at + f.told) - Math.max(t.at, f.at)), 0); console.log(`  frame ${f.k} starts ${n(f.at - top.at)} | script ${n(f.script)}, graphics process done ${n(f.chip)}, page told ${n(f.told)}, next frame on screen ${n(f.shown)} ms | busy until told: page ${n(busy(main))}, graphics process ${n(busy(chip))} ms`); }
}
const mean = (list) => list.reduce((a, b) => a + b, 0) / list.length;
for (const [tag] of sites) { const mine = all.filter((r) => r.tag === tag); console.log(`${tag}: mean of ${mine.length} rounds: ${[["told", "longest until the page is told"], ["chip", "until the graphics process is done"], ["start", "widest gap between starts"], ["done", "between finishes"], ["shown", "between frames on screen"], ["main", "longest page task"], ["gpu", "longest graphics process task"]].map(([k, name]) => `${name} ${mean(mine.map((r) => r[k])).toFixed(1)} (${mine.map((r) => r[k].toFixed(0)).join(" ")})`).join(", ")} ms`); }
