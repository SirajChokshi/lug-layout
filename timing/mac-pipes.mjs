import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
const [repo, url, size = "1024x768", scale = "2", rounds = "5", out = "mac-pipes.json", modeList = "fresh,compiled,returning"] = process.argv.slice(2);
const { chromium } = createRequire(`${repo}/tools/e2e/package.json`)("playwright-core");
const [width, height] = size.split("x").map(Number);
const args = process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split(" ") : ["--use-angle=metal", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu"];
const launch = { headless: process.env.HEADED !== "1", args, ...(process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : { channel: "chrome" }) };
const view = { viewport: { width, height }, deviceScaleFactor: +scale };

function record(skip) {
  if (typeof GPUDevice === "undefined") return;
  const G = (globalThis.__gpu = { frames: [], recipes: [], ids: new Map(), on: false });
  const add = (key, n = 1) => { const f = G.frames[G.frames.length - 1]; if (G.on && f) f[key] = (f[key] ?? 0) + n; };
  const id = (object) => { if (!object) return -1; if (!G.ids.has(object)) G.ids.set(object, G.ids.size); return G.ids.get(object); };
  G.kept = { modules: new Map(), groups: new Map(), layouts: new Map() };
  const wrap = (proto, name, after) => { const real = proto[name]; proto[name] = function (...a) { const r = real.apply(this, a); after(a, r, this); return r; }; };
  const D = GPUDevice.prototype;
  wrap(D, "createShaderModule", (a, r) => { G.kept.modules.set(id(r), a[0].code); add("shaders"); });
  wrap(D, "createBindGroupLayout", (a, r) => { G.kept.groups.set(id(r), JSON.parse(JSON.stringify(a[0]))); });
  wrap(D, "createPipelineLayout", (a, r) => { G.kept.layouts.set(id(r), [...a[0].bindGroupLayouts].map(id)); });
  const realPipe = D.createRenderPipeline;
  D.createRenderPipeline = function (d) {
    if (G.on && !G.ahead) {
      add("pipelines");
      const { layout, vertex, fragment, ...rest } = d;
      const groups = (G.kept.layouts.get(id(layout)) ?? []).map((g) => G.kept.groups.get(g));
      G.recipes.push(JSON.parse(JSON.stringify({ rest, groups, vertex: { ...vertex, module: G.kept.modules.get(id(vertex.module)) }, fragment: fragment ? { ...fragment, module: G.kept.modules.get(id(fragment.module)) } : null })));
    }
    return realPipe.call(this, d);
  };
  wrap(D, "createBindGroup", () => add("bindGroups"));
  wrap(D, "createBuffer", (a) => { add("buffers"); add("bytes", a[0].size); const f = G.frames[G.frames.length - 1]; if (G.on && f) (f.made ??= []).push([a[0].size, a[0].usage, a[0].mappedAtCreation ? 1 : 0]); });
  wrap(D, "createTexture", () => add("textures"));
  wrap(GPUQueue.prototype, "submit", () => add("submits"));
  for (const n of ["draw", "drawIndexed"]) { const real = GPURenderPassEncoder.prototype[n]; GPURenderPassEncoder.prototype[n] = function (...a) { add("draws"); if (!(skip && G.on)) real.apply(this, a); }; }
}

async function open(context) {
  await context.addInitScript(record, process.env.SKIP === "1");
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
    const b = e.backend, G = globalThis.__gpu, queue = (G.device = b.renderer.backend.device).queue;
    const lp = b.pipeline, draw = lp.render.bind(lp), frame = b.renderFrame.bind(b); let drew = false;
    lp.render = (...a) => { drew = true; draw(...a); };
    b.renderFrame = (...a) => {
      drew = false; const mine = { at: performance.now() }; G.frames.push(mine);
      frame(...a); mine.script = performance.now() - mine.at; mine.drew = drew;
      if (drew) void queue.onSubmittedWorkDone().then(() => { mine.whole = performance.now() - mine.at; });
    };
    if (!b.sun.castShadow || b.sun.shadow.intensity === 0) b.setShadows(true);
  });
  return page;
}

async function zoom(page) {
  const box = await page.locator("canvas.scene").boundingBox();
  const next = (n) => page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise((d) => requestAnimationFrame(d)); }, n);
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2); await page.waitForTimeout(1500);
  await page.evaluate(async () => { const G = globalThis.__gpu; await G.device.queue.onSubmittedWorkDone(); G.frames.length = 0; G.recipes.length = 0; G.on = true; });
  for (const by of [-160, 160]) for (let i = 0; i < 12; i++) { await page.mouse.wheel(0, by); await next(3); }
  await page.waitForTimeout(1500);
  return page.evaluate(() => { const G = globalThis.__gpu; G.on = false; return { frames: G.frames.splice(0), recipes: G.recipes.splice(0) }; });
}

function makeBuffers(page, made) {
  return page.evaluate(async (made) => {
    const { device } = globalThis.__gpu, { queue } = device, out = [];
    const make = (list) => list.map(([size, usage, mapped]) => { const b = device.createBuffer({ size, usage, mappedAtCreation: mapped === 1 }); if (mapped) { new Uint8Array(b.getMappedRange()).fill(1); b.unmap(); } else queue.writeBuffer(b, 0, new Uint8Array(size)); return b; });
    const bytes = made.reduce((n, [size]) => n + size, 0), usage = made.reduce((u, [, use]) => u | (use & ~3), 0);
    for (let round = 0; round < 5; round++) for (const [name, list] of [["asMade", made], ["asOne", [[Math.ceil(bytes / 4) * 4, usage, 1]]]]) {
      await queue.onSubmittedWorkDone(); await new Promise((d) => setTimeout(d, 200));
      const s = performance.now(), buffers = make(list), script = performance.now() - s; queue.submit([]); await queue.onSubmittedWorkDone(); out.push({ name, script, whole: performance.now() - s });
      for (const b of buffers) b.destroy();
    }
    return out;
  }, made);
}

function compile(page, recipes) {
  return page.evaluate(async (recipes) => {
    const G = globalThis.__gpu, device = G.device, times = []; G.alive = []; await device.queue.onSubmittedWorkDone();
    const build = (r) => ({ ...r.rest, layout: device.createPipelineLayout({ bindGroupLayouts: r.groups.map((g) => device.createBindGroupLayout(g)) }), vertex: { ...r.vertex, module: device.createShaderModule({ code: r.vertex.module }) }, ...(r.fragment ? { fragment: { ...r.fragment, module: device.createShaderModule({ code: r.fragment.module }) } } : {}) });
    for (const r of recipes) for (const again of [false, true]) {
      const d = build(r), s = performance.now(); G.alive.push(await device.createRenderPipelineAsync(d));
      times.push({ label: r.rest.label, again, ms: performance.now() - s });
    }
    await device.queue.onSubmittedWorkDone();
    return times;
  }, recipes);
}

async function forget(page) {
  await page.waitForTimeout(2000); await page.goto("about:blank");
  const cdp = await page.context().newCDPSession(page);
  await cdp.send("Storage.clearDataForOrigin", { origin: new URL(url).origin, storageTypes: "cookies,file_systems,indexeddb,local_storage,service_workers,cache_storage" });
  await page.waitForTimeout(1000);
}

const drew = (run) => run.frames.map((f, k) => ({ k, ...f })).filter((f) => f.drew);
const show = (f) => `#${f.k} ${f.whole?.toFixed(0)} ms (script ${f.script.toFixed(0)}, draws ${f.draws ?? 0}, pipelines ${f.pipelines ?? 0}, buffers ${f.buffers ?? 0}, ${((f.bytes ?? 0) / 1e6).toFixed(1)} MB, bind groups ${f.bindGroups ?? 0}, textures ${f.textures ?? 0})`;
const recipes = [], known = new Set(), all = []; const modes = modeList.split(",");
for (let round = 0; round <= +rounds; round++) for (const mode of round === 0 ? ["fresh"] : round % 2 ? modes : [...modes].reverse()) {
  let run, times = null;
  if (mode === "returning") {
    const dir = mkdtempSync(join(tmpdir(), "pipes-"));
    for (let visit = 0; visit < 2; visit++) { const context = await chromium.launchPersistentContext(dir, { ...launch, ...view }); const page = await open(context); run = await zoom(page); if (visit === 0) await forget(page); await context.close(); }
    rmSync(dir, { recursive: true, force: true });
  } else {
    const browser = await chromium.launch(launch); const page = await open(await browser.newContext(view));
    if (mode === "compiled") times = await compile(page, recipes);
    run = await zoom(page);
    if (mode === "fresh") { const busiest = run.frames.reduce((a, b) => ((b.buffers ?? 0) > (a.buffers ?? 0) ? b : a)); run.bench = await makeBuffers(page, busiest.made ?? []); }
    await browser.close();
  }
  for (const r of run.recipes) { const { rest: { label, ...rest }, ...others } = r, key = JSON.stringify({ rest, ...others }); if (known.has(key)) continue; known.add(key); recipes.push(r); console.log(`round ${round} ${mode} builds a pipeline not seen before: ${r.rest.label} | vertex ${r.vertex.module.length} characters, fragment ${r.fragment?.module.length ?? 0} | ${r.vertex.buffers.map((b) => b.arrayStride + (b.stepMode === "instance" ? "i" : "")).join(" ")}`); }
  const top = drew(run).sort((a, b) => b.whole - a.whole).slice(0, 4);
  console.log(`round ${round} ${mode}\n  longest: ${top.map(show).join("\n           ")}\n  frames that built a pipeline: ${drew(run).filter((f) => f.pipelines).map(show).join("; ") || "none"}${times ? `\n  compiled ahead: ${times.map((t) => `${t.label}${t.again ? " again" : ""} ${t.ms.toFixed(0)} ms`).join(", ")}` : ""}`);
  if (run.bench) for (const name of ["asMade", "asOne"]) { const mine = run.bench.filter((b) => b.name === name).map((b) => b.whole).sort((a, b) => a - b); console.log(`  the busiest frame's buffers again, ${name === "asMade" ? "one by one" : "as one buffer"}: ${mine.map((x) => x.toFixed(1)).join(" ")} ms`); }
  if (round > 0) all.push({ round, mode, times, bench: run.bench, frames: run.frames.map(({ made, ...f }) => f) });
}
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;
for (const mode of modes) { const runs = all.filter((r) => r.mode === mode).map((r) => drew(r).map((f) => f.whole).sort((a, b) => b - a)); console.log(`${mode.padEnd(10)} longest ${mean(runs.map((r) => r[0])).toFixed(0)}, second ${mean(runs.map((r) => r[1])).toFixed(0)}, third ${mean(runs.map((r) => r[2])).toFixed(0)}, median ${mean(runs.map((r) => r[r.length >> 1])).toFixed(1)} ms | per round ${runs.map((r) => r[0].toFixed(0)).join(" ")}`); }
writeFileSync(out, JSON.stringify({ recipes, all }));
