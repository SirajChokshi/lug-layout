import { createRequire } from "node:module";
const [repo, url, api = "webgl2", size = "1024x768", scale = "2", rounds = "2"] = process.argv.slice(2);
const { chromium } = createRequire(`${repo}/tools/e2e/package.json`)("playwright-core");
const [width, height] = size.split("x").map(Number);
const args = process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split(" ") : ["--use-angle=metal", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu"];
const launch = process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : { channel: "chrome" };
const q = (a, p) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(1) : "none");
const got = {};
const put = (name, on, log) => { const g = ((got[name] ??= {})[on ? "in view only" : "whole rows"] ??= { script: [], whole: [], draws: [], tris: [] }); for (const x of log) for (const k of Object.keys(g)) g[k].push(x[k]); };
for (let round = 0; round < +rounds; round++) {
  const browser = await chromium.launch({ headless: process.env.HEADED !== "1", args, ...launch });
  const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: +scale })).newPage();
  await page.goto(`${url}/?api=${api}&state=1&dev=1`);
  await page.locator('.editor[data-status="ready"]').waitFor({ timeout: 120000 });
  const empty = await page.locator(".editor").getAttribute("data-world");
  await page.locator('.welcome [data-starter="station-street"]').click();
  await page.waitForFunction((empty) => {
    const { world, meshes, farTier } = document.querySelector(".editor").dataset;
    const hud = (name) => [...document.querySelectorAll(".editor-hud dl > div")].find((r) => r.querySelector("dt")?.textContent === name)?.querySelector("dd")?.textContent ?? "";
    const all = (text) => { const m = /^(\d+) of (\d+)/.exec(text); return m !== null && m[1] === m[2] && m[1] !== "0"; };
    return world !== empty && meshes === "settled" && farTier === "ready" && all(hud("Part meshes")) && all(hud("Far model meshes"));
  }, empty, { timeout: 300000, polling: 250 });
  await page.waitForTimeout(3000);
  if (process.env.NODRAW) await page.evaluate(() => { for (const k of ["drawElements", "drawArrays", "drawElementsInstanced", "drawArraysInstanced"]) WebGL2RenderingContext.prototype[k] = () => {}; });
  if (round === 0) console.log("adapter:", await page.evaluate(() => [...document.querySelectorAll(".editor-hud dl > div")].find((r) => r.querySelector("dt")?.textContent === "Adapter")?.querySelector("dd")?.textContent));
  await page.evaluate(() => {
    const el = document.querySelector(".editor"); let f = el[Object.keys(el).find((k) => k.startsWith("__reactFiber"))], e = null;
    while (f && !e) { if (f.memoizedProps?.editor?.backend) e = f.memoizedProps.editor; f = f.return; }
    const b = (globalThis.b = e.backend), px = new Uint8Array(4), { gl, device } = b.renderer.backend;
    const done = () => (gl ? (gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px), Promise.resolve()) : device.queue.onSubmittedWorkDone());
    const lp = b.pipeline, draw = lp.render.bind(lp), frame = b.renderFrame.bind(b); globalThis.log = []; globalThis.last = Promise.resolve(); let drew = false;
    lp.render = (...a) => { drew = true; draw(...a); };
    b.renderFrame = (...a) => { drew = false; const s = performance.now(); frame(...a); if (!drew) return; const { drawCalls, triangles } = b.renderer.info.render; const mine = { at: s, script: performance.now() - s, draws: drawCalls, tris: triangles / 1e6, whole: 0 }; globalThis.log.push(mine); globalThis.last = done().then(() => { mine.whole = performance.now() - s; }); };
    if (!b.sun.castShadow || b.sun.shadow.intensity === 0) b.setShadows(true);
    globalThis.rows = b.renderer.drawingPipeline.rows;
    globalThis.only = (on) => { b.renderer.drawingPipeline.rows = on ? globalThis.rows : null; };
    globalThis.eye = () => Math.hypot(b.view[0] - b.view[3], b.view[1] - b.view[4], b.view[2] - b.view[5]);
    globalThis.frames = async (n) => { for (let i = 0; i < n; i++) { b.changed = true; await new Promise((d) => requestAnimationFrame(d)); await globalThis.last; } };
  });
  const box = await page.locator("canvas.scene").boundingBox(), cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const next = (n) => page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise((d) => requestAnimationFrame(d)); }, n);
  await page.mouse.move(cx, cy);
  for (const [name, near] of [["a building fills the view", 800], ["closer", 400]]) {
    for (let i = 0; i < 120 && (await page.evaluate(() => globalThis.eye())) > near; i++) { await page.mouse.wheel(0, -120); await next(3); }
    await page.waitForTimeout(6000);
    if (round === 0) console.log(`${name}: eye ${Math.round(await page.evaluate(() => globalThis.eye()))} LDU away`);
    await page.evaluate(async () => { globalThis.only(true); await globalThis.frames(60); });
    const still = await page.evaluate(async () => { const taken = { true: [], false: [] }; for (let i = 0; i < 160; i++) { const on = i % 2 === 0; globalThis.only(on); globalThis.log.length = 0; await globalThis.frames(1); if (i > 9 && globalThis.log.length === 1) taken[on].push(globalThis.log[0]); } return taken; });
    for (const on of [false, true]) put(`${name}, still`, on, still[on]);
    const orbit = async () => { await page.mouse.move(cx, cy); await page.mouse.down({ button: "right" }); for (let i = 0; i < 40; i++) { const t = i < 20 ? i : 40 - i; await page.mouse.move(cx + t * 5, cy + t); await next(2); } await page.mouse.up({ button: "right" }); };
    for (const on of round % 2 ? [true, false, true, false, true, false] : [false, true, false, true, false, true]) {
      await page.evaluate((on) => globalThis.only(on), on);
      await orbit(); await page.waitForTimeout(400); await page.evaluate(() => { globalThis.log.length = 0; }); await orbit();
      put(`${name}, orbiting`, on, (await page.evaluate(async () => { await new Promise((d) => setTimeout(d, 400)); return globalThis.log.splice(0); })).slice(2)); await page.waitForTimeout(400);
    }
  }
  await browser.close();
}
for (const [name, byMode] of Object.entries(got)) for (const [mode, g] of Object.entries(byMode)) console.log(`${api} ${size}@${scale} ${name.padEnd(35)} ${mode.padEnd(12)} draws ${q(g.draws, 0.5)} triangles ${q(g.tris, 0.5)}M | script median ${q(g.script, 0.5)} p95 ${q(g.script, 0.95)} | until the graphics chip is done median ${q(g.whole, 0.5)} p25 ${q(g.whole, 0.25)} p75 ${q(g.whole, 0.75)} p95 ${q(g.whole, 0.95)} ms, n ${g.script.length}`);
