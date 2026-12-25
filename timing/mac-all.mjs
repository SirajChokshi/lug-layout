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
    const lp = b.pipeline, draw = lp.render.bind(lp); globalThis.log = []; let frame = null;
    lp.render = (...a) => { const s = performance.now(); draw(...a); frame = { script: performance.now() - s, draws: b.renderer.info.render.drawCalls, whole: 0 }; const mine = frame; globalThis.log.push(mine); void done().then(() => { mine.whole = performance.now() - s; }); };
    if (!b.sun.castShadow || b.sun.shadow.intensity === 0) b.setShadows(true);
  });
  const box = await page.locator("canvas.scene").boundingBox(), cx = box.x + box.width / 2, cy = box.y + box.height / 2;
  const next = () => page.evaluate(() => new Promise((d) => requestAnimationFrame(() => setTimeout(d, 30))));
  const take = async (name) => { const log = await page.evaluate(async () => { await new Promise((d) => setTimeout(d, 300)); return globalThis.log.splice(0); }); const g = ((got[name] ??= {})[tag] ??= { script: [], whole: [], draws: [] }); for (const x of log.slice(2)) { g.script.push(x.script); g.whole.push(x.whole); g.draws.push(x.draws); } };
  await page.waitForTimeout(1500); await page.evaluate(() => { globalThis.log.length = 0; });
  await page.mouse.move(cx, cy); await page.mouse.down({ button: "right" });
  for (let i = 0; i < 30; i++) { await page.mouse.move(cx + (i % 15) * 6, cy + (i % 5) * 4); await next(); }
  await page.mouse.up({ button: "right" }); await take("orbit"); await page.waitForTimeout(1500); await page.evaluate(() => { globalThis.log.length = 0; });
  for (let i = 0; i < 30; i++) { await page.mouse.move(cx - 150 + i * 10, cy + (i % 6) * 8); await next(); }
  await take("hover"); await page.keyboard.press("Shift+P"); await page.waitForTimeout(1200);
  await page.evaluate(() => { const set = b.setVehiclePose.bind(b); globalThis.poses = 0; b.setVehiclePose = (v, x, ...a) => { if (b.vehicles.get(v)?.x !== x) globalThis.poses++; set(v, x, ...a); }; });
  for (let i = 0; i < 4; i++) { await page.keyboard.press("Space"); await page.waitForTimeout(1500); await page.evaluate(() => { globalThis.poses = 0; }); await page.waitForTimeout(700); if (await page.evaluate(() => globalThis.poses > 9)) break; }
  await page.evaluate(() => { globalThis.log.length = 0; }); await page.waitForTimeout(3000); await take("trains running");
  await browser.close();
}
for (const [name, byTag] of Object.entries(got)) for (const [tag, g] of Object.entries(byTag)) console.log(`${api} ${size}@${scale} ${name.padEnd(15)} ${tag.padEnd(6)} draws ${q(g.draws, 0.5)} | script median ${q(g.script, 0.5)} p95 ${q(g.script, 0.95)} | until the graphics chip is done median ${q(g.whole, 0.5)} p95 ${q(g.whole, 0.95)} ms, n ${g.script.length}`);
