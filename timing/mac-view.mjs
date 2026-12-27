import { createRequire } from "node:module";
const [repo, spec, api = "webgpu", size = "1024x768", scale = "2", rounds = "3"] = process.argv.slice(2);
const { chromium } = createRequire(`${repo}/tools/e2e/package.json`)("playwright-core");
const [width, height] = size.split("x").map(Number);
const args = process.env.CHROME_ARGS ? process.env.CHROME_ARGS.split(" ") : ["--use-angle=metal", "--ignore-gpu-blocklist", "--enable-unsafe-webgpu"];
const launch = process.env.CHROMIUM ? { executablePath: process.env.CHROMIUM } : { channel: "chrome" };
const q = (a, p) => (a.length ? [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(1) : "none");
const sites = spec.split(",").map((s) => s.split("="));
const got = {};
for (let round = 0; round < +rounds; round++) for (const [tag, url] of round % 2 ? [...sites].reverse() : sites) {
  const browser = await chromium.launch({ headless: process.env.HEADED !== "1", args, ...launch });
  const page = await (await browser.newContext({ viewport: { width, height }, deviceScaleFactor: +scale })).newPage();
  await page.goto(`${url}/?api=${api}&state=1&dev=1`);
  await page.locator('.editor[data-status="ready"]').waitFor({ timeout: 120000 });
  const emptyWorld = await page.locator(".editor").getAttribute("data-world");
  await page.locator('.welcome [data-starter="station-street"]').click();
  await page.waitForFunction((empty) => {
    const { world, meshes, farTier } = document.querySelector(".editor").dataset;
    const hud = (name) => [...document.querySelectorAll(".editor-hud dl > div")].find((r) => r.querySelector("dt")?.textContent === name)?.querySelector("dd")?.textContent ?? "";
    const all = (text) => { const m = /^(\d+) of (\d+)/.exec(text); return m !== null && m[1] === m[2] && m[1] !== "0"; };
    return world !== empty && meshes === "settled" && farTier === "ready" && all(hud("Part meshes")) && all(hud("Far model meshes"));
  }, emptyWorld, { timeout: 300000, polling: 250 });
  await page.waitForTimeout(3000);
  if (round === 0) console.log(tag, "adapter:", await page.evaluate(() => [...document.querySelectorAll(".editor-hud dl > div")].find((r) => r.querySelector("dt")?.textContent === "Adapter")?.querySelector("dd")?.textContent));
  await page.evaluate(() => {
    const el = document.querySelector(".editor"); let f = el[Object.keys(el).find((k) => k.startsWith("__reactFiber"))], e = null;
    while (f && !e) { if (f.memoizedProps?.editor?.backend) e = f.memoizedProps.editor; f = f.return; }
    const b = (globalThis.b = e.backend), px = new Uint8Array(4), { gl, device } = b.renderer.backend;
    const done = () => (gl ? (gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px), Promise.resolve()) : device.queue.onSubmittedWorkDone());
    const lp = b.pipeline, draw = lp.render.bind(lp), frame = b.renderFrame.bind(b); globalThis.log = []; let drew = false;
    lp.render = (...a) => { drew = true; draw(...a); };
    b.renderFrame = (...a) => { drew = false; const s = performance.now(); frame(...a); if (!drew) return; const { drawCalls, triangles } = b.renderer.info.render; const mine = { at: s, script: performance.now() - s, draws: drawCalls, tris: triangles / 1e6, whole: 0 }; globalThis.log.push(mine); void done().then(() => { mine.whole = performance.now() - s; }); };
    if (!b.sun.castShadow || b.sun.shadow.intensity === 0) b.setShadows(true);
  });
  const box = await page.locator("canvas.scene").boundingBox(), cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const next = (n = 1) => page.evaluate(async (n) => { for (let i = 0; i < n; i++) await new Promise((d) => requestAnimationFrame(d)); }, n);
  const clear = () => page.evaluate(() => { globalThis.log.length = 0; });
  const take = async (name, as, skip) => { const log = await page.evaluate(async () => { await new Promise((d) => setTimeout(d, 400)); return globalThis.log.splice(0); }); const g = ((got[name] ??= {})[as] ??= { script: [], whole: [], draws: [], tris: [] }); for (const x of log.slice(skip)) for (const k of Object.keys(g)) g[k].push(x[k]); };
  const wheel = async (steps, by) => { for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, by); await next(3); } };
  await page.mouse.move(cx, cy); await page.waitForTimeout(1500);
  for (const pass of ["first zoom", "same zoom again"]) { await clear(); await wheel(12, -160); await wheel(12, 160); await page.waitForTimeout(1200); await take(pass, tag, 0); }
  for (const [name, steps] of [["orbit close up", 14], ["orbit closer", 4]]) {
    await wheel(steps, -120); await page.waitForTimeout(5000);
    const orbit = async () => { await page.mouse.move(cx, cy); await page.mouse.down({ button: "right" }); for (let i = 0; i < 40; i++) { const t = i < 20 ? i : 40 - i; await page.mouse.move(cx + t * 5, cy + t); await next(2); } await page.mouse.up({ button: "right" }); };
    const pipeline = await page.evaluate(() => { const p = b.renderer.drawingPipeline; globalThis.rows = p.rows ?? null; return p.rows !== undefined && p.rows !== null; });
    for (const on of pipeline ? [false, true, false, true] : [true]) {
      if (pipeline) await page.evaluate((on) => { b.renderer.drawingPipeline.rows = on ? globalThis.rows : null; }, on);
      await orbit(); await clear(); await orbit(); await take(name, pipeline ? (on ? `${tag}, in view only` : `${tag}, whole rows`) : tag, 2); await page.waitForTimeout(800);
    }
  }
  await browser.close();
}
for (const [name, byTag] of Object.entries(got)) for (const [tag, g] of Object.entries(byTag)) console.log(`${api} ${size}@${scale} ${name.padEnd(15)} ${tag.padEnd(18)} draws ${q(g.draws, 0.5)} triangles ${q(g.tris, 0.5)}M | script median ${q(g.script, 0.5)} p95 ${q(g.script, 0.95)} worst ${q(g.script, 1)} | until the graphics chip is done median ${q(g.whole, 0.5)} p95 ${q(g.whole, 0.95)} worst ${q(g.whole, 1)} ms, over 16 ms ${g.whole.filter((x) => x > 16).length}, n ${g.script.length}`);
