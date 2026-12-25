import { createRequire } from "node:module";
const [repo, url, api = "webgl2", size = "1366x768", rounds = "8"] = process.argv.slice(2);
const { chromium } = createRequire(`${repo}/tools/e2e/package.json`)("playwright-core");
const [width, height] = size.split("x").map(Number);
const mac = process.platform === "darwin";
const args = mac ? ["--use-angle=metal", "--ignore-gpu-blocklist"] : ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"];
const browser = await chromium.launch(mac ? { channel: "chrome", headless: true, args } : { executablePath: "/opt/pw-browsers/chromium", args });
const page = await (await browser.newContext({ viewport: { width, height } })).newPage();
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
console.log("adapter", await page.evaluate(() => [...document.querySelectorAll(".editor-hud dl > div")].find((r) => r.querySelector("dt")?.textContent === "Adapter")?.querySelector("dd")?.textContent));
await page.evaluate(() => {
  const el = document.querySelector(".editor");
  let f = el[Object.keys(el).find((k) => k.startsWith("__reactFiber"))], e = null;
  while (f && !e) { if (f.memoizedProps?.editor?.backend) e = f.memoizedProps.editor; f = f.return; }
  const b = (globalThis.b = e.backend);
  const collect = Object.getPrototypeOf(b).mergeableRows;
  globalThis.arm = async (name) => {
    const nearChunks = name !== "before", byDistance = name === "cars too";
    b.mergeableRows = function (record) { return record.storage && record.tier === 0 && !nearChunks ? { far: [], nearer: [] } : collect.call(this, record); };
    if (byDistance) delete b.applyVehicleTier;
    else b.applyVehicleTier = function (record) {
      const { body } = record;
      if (body.tier === 0) return;
      if (body.needsRebuild) return this.rebuildVehicle(record.vehicle, body.page);
      body.applyTier(0, true); this.staleShadows(); this.orderVehicle(record); this.mergeOnceRested(body);
    };
    for (const v of [...b.vehicles.values()]) b.applyVehicleTier(v);
    for (const c of b.chunkList) if (c.tier === 0) { b.splitRows(c); b.mergeOnceRested(c); }
    const end = performance.now() + 20000;
    while ((b.vehicleMerging.nextAt < 1 / 0 || (b.camera !== b.orthographic && b.chunkMerging.nextAt < 1 / 0)) && performance.now() < end) { b.renderFrame(stats()); await new Promise((r) => setTimeout(r)); }
    b.changed = true;
  };
  globalThis.stats = () => ({ drawCalls: 0, triangles: 0, nearChunks: 0, midChunks: 0, farChunks: 0, nearestStudPitchPx: 0, renderOriginChunkX: 0, renderOriginChunkZ: 0, rebaseCount: 0 });
  const gl = b.renderer.backend.gl, px = new Uint8Array(4), device = b.renderer.backend.device;
  globalThis.run = async (n, sunEachFrame) => {
    const v0 = Float64Array.from(b.view), out = stats(), script = [], whole = [];
    const flat = b.camera === b.orthographic;
    for (let i = 0; i < n + 3; i++) {
      const v = Float64Array.from(v0), dx = (i % 7) * 6, dz = (i % 5) * 6;
      v[0] += dx; v[2] += dz; v[3] += dx; v[5] += dz;
      b.setView(v);
      if (sunEachFrame) b.shadowStale = true;
      const t = performance.now(); b.renderFrame(out); const s = performance.now();
      if (gl) gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px); else await device.queue.onSubmittedWorkDone();
      const w = performance.now();
      if (i > 2) { script.push(s - t); whole.push(w - t); }
      await new Promise((r) => setTimeout(r));
    }
    b.setView(v0);
    return { script, whole, draws: out.drawCalls, tris: out.triangles, bytes: Math.round((b.chunkMerging.bytes + b.vehicleMerging.bytes) / 1e5) / 10 };
  };
});
const zoom = async (steps) => { await page.mouse.move(width / 2, height / 2); for (let i = 0; i < Math.abs(steps); i++) { await page.mouse.wheel(0, steps > 0 ? -120 : 120); await page.waitForTimeout(60); } await page.waitForTimeout(1200); };
const q = (a, p) => [...a].sort((x, y) => x - y)[Math.min(a.length - 1, Math.floor(a.length * p))].toFixed(1);
const views = [["opening", async () => {}], ["opening, sun shadows redrawn", async () => {}], ["close up", () => zoom(14)], ["zoomed out", async () => { await zoom(-22); }], ["2D plan", async () => { await page.locator('[data-action="view-plan"]').first().click(); await page.waitForTimeout(1500); }]];
const arms = ["before", "near chunks", "cars too"];
for (const [view, go] of views) {
  await go();
  const got = Object.fromEntries(arms.map((a) => [a, { script: [], whole: [] }]));
  for (let r = 0; r < +rounds; r++) for (let k = 0; k < arms.length; k++) {
    const a = arms[(k + r) % arms.length];
    await page.evaluate((a) => arm(a), a);
    const m = await page.evaluate(([n, sun]) => run(n, sun), [12, view.includes("sun")]);
    got[a].script.push(...m.script); got[a].whole.push(...m.whole); Object.assign(got[a], { draws: m.draws, tris: m.tris, bytes: m.bytes });
  }
  for (const a of arms) console.log(api, size, view.padEnd(28), a.padEnd(11), `draws ${got[a].draws} tris ${got[a].tris} merged ${got[a].bytes} MB | script median ${q(got[a].script, 0.5)} p95 ${q(got[a].script, 0.95)} | whole frame median ${q(got[a].whole, 0.5)} p95 ${q(got[a].whole, 0.95)} ms, n ${got[a].whole.length}`);
}
await browser.close();
