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
  const wheel = async (steps, by) => { for (let i = 0; i < steps; i++) { await page.mouse.wheel(0, by); await next(3); } };
  await page.mouse.move(cx, cy); await page.waitForTimeout(1500);
  await clear(); await wheel(12, -160); await wheel(12, 160); await page.waitForTimeout(1200);
  const log = await page.evaluate(() => globalThis.log.splice(0)); const top = (k) => log.map((x) => x[k]).sort((a, b) => b - a).slice(0, 5).map((x) => x.toFixed(1)).join(" ");
  console.log(`${api} round ${round + 1} ${tag.padEnd(8)} longest five: script ${top("script")} | until the graphics chip is done ${top("whole")} ms`);
  const g = ((got["first zoom"] ??= {})[tag] ??= { script: [], whole: [], draws: [], tris: [] }); for (const x of log) for (const k of Object.keys(g)) g[k].push(x[k]);
  await browser.close();
}
for (const [name, byTag] of Object.entries(got)) for (const [tag, g] of Object.entries(byTag)) console.log(`${api} ${size}@${scale} ${name.padEnd(15)} ${tag.padEnd(18)} draws ${q(g.draws, 0.5)} triangles ${q(g.tris, 0.5)}M | script median ${q(g.script, 0.5)} p95 ${q(g.script, 0.95)} worst ${q(g.script, 1)} | until the graphics chip is done median ${q(g.whole, 0.5)} p95 ${q(g.whole, 0.95)} worst ${q(g.whole, 1)} ms, over 16 ms ${g.whole.filter((x) => x > 16).length}, n ${g.script.length}`);
