import { createServer } from "node:http";
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { basename, extname, join, normalize } from "node:path";
import { parseArgs } from "node:util";
import { chromium, type CDPSession } from "playwright-core";

const { values } = parseArgs({
  options: {
    app: { type: "string" },
    world: { type: "string" },
    out: { type: "string" },
    port: { type: "string", default: "4460" },
    "library-bake": { type: "string", default: ".cache/library-bake" },
    chrome: { type: "string", default: "/usr/local/bin/google-chrome" },
    "hover-ms": { type: "string", default: "8000" },
    edits: { type: "string", default: "4" },
    hold: { type: "string" },
    site: { type: "string" },
    zoom: { type: "string", default: "8" },
    video: { type: "string" },
  },
});
const app = values.app;
const worldFile = values.world;
const out = values.out;
if (!app || !worldFile || !out) throw new Error("--app, --world and --out are required");
const port = Number(values.port);
const hoverMs = Number(values["hover-ms"]);
const edits = Number(values.edits);
const libraryBake = values["library-bake"];
const heldFile = values.hold;
const videoDir = values.video;
const LIBRARY_BAKE_ROUTE = "/library-bake/";
const POINTER_INTERVAL_MS = 33;
const EDIT_TIMEOUT_MS = 30_000;
const SAMPLING_US = 250;
const TYPES: Readonly<Record<string, string>> = {
  ".glb": "model/gltf-binary",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".webp": "image/webp",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
};

interface EditScript {
  readonly module: {
    readonly item: string;
    readonly at: { readonly x: number; readonly z: number };
  };
}

interface ProfileNode {
  readonly id: number;
  readonly callFrame: { readonly functionName: string };
  readonly children?: ReadonlyArray<number>;
}

interface CpuProfile {
  readonly nodes: ReadonlyArray<ProfileNode>;
  readonly samples?: ReadonlyArray<number>;
  readonly startTime: number;
  readonly endTime: number;
}

interface PageProbe {
  frames: number;
  longTasks: number;
  longTaskMs: number;
  posted: number;
  received: number;
}

const editScript: EditScript = JSON.parse(
  await readFile(worldFile.replace(/\.brr\.zip$/u, ".edits.json"), "utf8"),
);
const server = createServer((request, response) => {
  const urlPath = decodeURIComponent((request.url ?? "/").split("?")[0] ?? "/");
  const [base, relative] = urlPath.startsWith(LIBRARY_BAKE_ROUTE)
    ? [libraryBake, urlPath.slice(LIBRARY_BAKE_ROUTE.length)]
    : [app, urlPath];
  void (async () => {
    let path = normalize(join(base, relative));
    try {
      if ((await stat(path)).isDirectory()) path = join(path, "index.html");
      response.writeHead(200, {
        "content-type": TYPES[extname(path)] ?? "application/octet-stream",
      });
      response.end(await readFile(path));
    } catch {
      response.writeHead(404).end();
    }
  })();
});
await new Promise<void>((done) => server.listen(port, "127.0.0.1", () => done()));
const browser = await chromium.launch({
  executablePath: values.chrome,
  args: ["--ignore-gpu-blocklist", "--use-angle=swiftshader", "--enable-unsafe-swiftshader"],
});
const VIEWPORT = { width: 1280, height: 720 };
const context = await browser.newContext({
  viewport: VIEWPORT,
  deviceScaleFactor: 0.5,
  ...(videoDir ? { recordVideo: { dir: videoDir, size: VIEWPORT } } : {}),
});
const page = await context.newPage();
if (videoDir) {
  await page.addInitScript(() => {
    window.addEventListener("DOMContentLoaded", () => {
      const dot = document.createElement("div");
      dot.style.cssText =
        "position:fixed;left:0;top:0;width:14px;height:14px;margin:-7px 0 0 -7px;border-radius:50%;background:rgba(255,64,64,.85);border:2px solid #fff;pointer-events:none;z-index:2147483647";
      document.body.append(dot);
      window.addEventListener(
        "pointermove",
        (event) => {
          dot.style.transform = `translate(${event.clientX}px, ${event.clientY}px)`;
        },
        { capture: true, passive: true },
      );
    });
  });
}
page.setDefaultTimeout(1_800_000);
await page.addInitScript(() => {
  const probe = { frames: 0, longTasks: 0, longTaskMs: 0, posted: 0, received: 0 };
  (window as unknown as { probe: typeof probe }).probe = probe;
  const tick = (): void => {
    probe.frames++;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries()) {
      probe.longTasks++;
      probe.longTaskMs += entry.duration;
    }
  }).observe({ type: "longtask", buffered: false });
  const post = Worker.prototype.postMessage;
  Worker.prototype.postMessage = function (
    this: Worker,
    ...args: Parameters<Worker["postMessage"]>
  ) {
    probe.posted++;
    post.apply(this, args);
  } as Worker["postMessage"];
  const listen = Worker.prototype.addEventListener;
  Worker.prototype.addEventListener = function (
    this: Worker,
    type: string,
    listener: EventListenerOrEventListenerObject,
    options?: boolean | AddEventListenerOptions,
  ) {
    if (type !== "message" || typeof listener !== "function") {
      listen.call(this, type, listener, options);
      return;
    }
    listen.call(
      this,
      type,
      (event: Event) => {
        probe.received++;
        listener.call(this, event);
      },
      options,
    );
  } as Worker["addEventListener"];
});

async function attribute(name: string): Promise<string> {
  return (await page.locator(".editor").getAttribute(name)) ?? "";
}

async function hud(): Promise<Record<string, string>> {
  return page.evaluate(() => {
    const rows: Record<string, string> = {};
    for (const row of document.querySelectorAll(".editor-hud dl > div")) {
      const label = row.querySelector("dt")?.textContent;
      if (label) rows[label] = row.querySelector("dd")?.textContent ?? "";
    }
    return rows;
  });
}

async function until(
  check: () => Promise<boolean>,
  timeoutMs = Number.POSITIVE_INFINITY,
): Promise<boolean> {
  const started = Date.now();
  while (!(await check())) {
    if (Date.now() - started > timeoutMs) return false;
    await page.waitForTimeout(100);
  }
  return true;
}

async function readProbe(): Promise<PageProbe> {
  return page.evaluate(() => ({ ...(window as unknown as { probe: PageProbe }).probe }));
}

function busyMs(profile: CpuProfile): number {
  const idle = new Set(
    profile.nodes.filter((node) => node.callFrame.functionName === "(idle)").map((node) => node.id),
  );
  const samples = profile.samples ?? [];
  const sampleMs = (profile.endTime - profile.startTime) / 1000 / Math.max(1, samples.length);
  return samples.filter((sample) => !idle.has(sample)).length * sampleMs;
}

async function profiled(session: CDPSession, run: () => Promise<void>): Promise<number> {
  await session.send("Profiler.start");
  await run();
  const { profile } = await session.send("Profiler.stop");
  return busyMs(profile as CpuProfile);
}

function median(list: ReadonlyArray<number>): number {
  const sorted = list.toSorted((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1
    ? (sorted[mid] ?? 0)
    : ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2;
}

async function setMode(mode: "precise" | "assist"): Promise<void> {
  const control = page.locator('[data-action="placement-mode"]');
  if ((await control.getAttribute("data-placement-mode")) !== mode) await control.click();
}

async function layoutIdle(): Promise<boolean> {
  return (await attribute("data-layout-worker")) !== "waiting";
}

async function settled(): Promise<boolean> {
  return (await attribute("data-meshes")) === "settled" && (await layoutIdle());
}

await page.goto(`http://127.0.0.1:${port}/?api=webgl2&tier=far&dev=1`);
await page.waitForSelector('.editor[data-status="ready"]', { state: "attached" });
const welcome = page.locator(".welcome");
if ((await welcome.count()) > 0) {
  await welcome.locator('[data-action="start-empty"]').click();
  await welcome.waitFor({ state: "detached" });
}
await page.setInputFiles('input[aria-label="Import a .brr.zip world"]', worldFile);
await until(async () => Number(((await hud())["Placements"] ?? "0").replaceAll(",", "")) > 0);
await until(async () => (await attribute("data-far-tier")) === "ready" && (await settled()));
const summary = page.locator(".editor-hud > summary");
if ((await page.locator(".editor-hud").getAttribute("open")) === null) await summary.click();
const [siteX, siteZ] = values.site?.split(",").map(Number) ?? [];
const site =
  siteX === undefined || siteZ === undefined ? editScript.module.at : { x: siteX, z: siteZ };
await page.getByLabel("Go to x (LDU)").fill(String(site.x));
await page.getByLabel("Go to z (LDU)").fill(String(site.z));
await page.getByRole("button", { name: "Go to x, z" }).click();
const box = await page.locator("canvas.scene").boundingBox();
if (!box) throw new Error("the scene canvas isn't laid out");
const cx = box.x + box.width / 2;
const cy = box.y + box.height / 2;
await page.mouse.move(cx, cy);
for (let step = 0; step < Number(values.zoom); step++) {
  await page.mouse.wheel(0, -100);
  await page.waitForTimeout(300);
}
await page
  .locator(`.palette [data-item="${await heldItem()}"]`)
  .first()
  .click();
await page.mouse.move(cx + 3, cy + 3);
await page.mouse.move(cx, cy);
await until(settled);
await page.waitForTimeout(2000);
const session = await page.context().newCDPSession(page);
await session.send("Profiler.enable");
await session.send("Profiler.setSamplingInterval", { interval: SAMPLING_US });

async function heldItem(): Promise<string> {
  if (!heldFile) return editScript.module.item;
  await page.locator("input.model-file-import").setInputFiles(heldFile);
  const status = page.locator(
    `.model-import[data-file="${basename(heldFile)}"]:not([data-status="importing"]):not([data-status="checking"])`,
  );
  await status.waitFor({ state: "attached" });
  const item = await status.getAttribute("data-item");
  if (!item)
    throw new Error(
      `${basename(heldFile)} imported as ${await status.getAttribute("data-status")}`,
    );
  return item;
}

async function hover(mode: "precise" | "assist") {
  await setMode(mode);
  await page.mouse.move(cx, cy);
  await until(settled);
  await page.waitForTimeout(1000);
  const before = await readProbe();
  const startedAt = Date.now();
  let moves = 0;
  const busy = await profiled(session, async () => {
    while (Date.now() - startedAt < hoverMs) {
      const t = (Date.now() - startedAt) / hoverMs;
      await page.mouse.move(cx + Math.sin(t * 12) * 60, cy + Math.cos(t * 9) * 40);
      moves++;
      await page.waitForTimeout(POINTER_INTERVAL_MS);
    }
  });
  const seconds = (Date.now() - startedAt) / 1000;
  const after = await readProbe();
  return {
    moves,
    busyMsPerMove: busy / moves,
    fps: (after.frames - before.frames) / seconds,
    longTasks: after.longTasks - before.longTasks,
    longTaskMs: after.longTaskMs - before.longTaskMs,
    postedPerMove: (after.posted - before.posted) / moves,
    receivedPerMove: (after.received - before.received) / moves,
  };
}

function editSettled(samples: number, refused: number): Promise<boolean> {
  return page.evaluate(
    ({ sampled, refusedBefore, timeoutMs }) =>
      new Promise<boolean>((done) => {
        const editor = document.querySelector(".editor");
        if (!editor) {
          done(false);
          return;
        }
        const read = (name: string): number => Number(editor.getAttribute(name));
        const landed = (): boolean =>
          (read("data-latency-samples") > sampled || read("data-refused") > refusedBefore) &&
          editor.getAttribute("data-layout-worker") !== "waiting";
        if (landed()) {
          done(true);
          return;
        }
        const observer = new MutationObserver(() => {
          if (!landed()) return;
          observer.disconnect();
          window.clearTimeout(timer);
          done(true);
        });
        const timer = window.setTimeout(() => {
          observer.disconnect();
          done(false);
        }, timeoutMs);
        observer.observe(editor, { attributes: true });
      }),
    { sampled: samples, refusedBefore: refused, timeoutMs: EDIT_TIMEOUT_MS },
  );
}

async function edit(act: () => Promise<void>) {
  const samples = Number(await attribute("data-latency-samples"));
  const refused = Number(await attribute("data-refused"));
  const before = await readProbe();
  let done = false;
  const busy = await profiled(session, async () => {
    await act();
    done = await editSettled(samples, refused);
    await page.waitForTimeout(300);
  });
  const after = await readProbe();
  return {
    busyMs: busy,
    refused: Number(await attribute("data-refused")) > refused,
    timedOut: !done,
    longTasks: after.longTasks - before.longTasks,
    posted: after.posted - before.posted,
    received: after.received - before.received,
  };
}

const held = await hover("precise");
const assist = await hover("assist");
await setMode("assist");
const places = [];
const undos = [];
for (let k = 0; k < edits; k++) {
  await page.mouse.move(cx + 2, cy + 2);
  await page.mouse.move(cx, cy);
  await until(settled);
  await page.waitForTimeout(500);
  places.push(await edit(() => page.mouse.click(cx, cy)));
  undos.push(await edit(() => page.keyboard.press("Control+z")));
}
const result = {
  held,
  assist,
  place: {
    busyMs: median(places.map((entry) => entry.busyMs)),
    longTasks: places.reduce((total, entry) => total + entry.longTasks, 0),
    refused: places.filter((entry) => entry.refused).length,
    timedOut: places.filter((entry) => entry.timedOut).length,
    posted: median(places.map((entry) => entry.posted)),
    received: median(places.map((entry) => entry.received)),
    each: places,
  },
  undo: {
    busyMs: median(undos.map((entry) => entry.busyMs)),
    longTasks: undos.reduce((total, entry) => total + entry.longTasks, 0),
    refused: undos.filter((entry) => entry.refused).length,
    timedOut: undos.filter((entry) => entry.timedOut).length,
    posted: median(undos.map((entry) => entry.posted)),
    received: median(undos.map((entry) => entry.received)),
    each: undos,
  },
};
await mkdir(out, { recursive: true });
await writeFile(join(out, "untraced.json"), `${JSON.stringify(result, null, 2)}\n`);
process.stdout.write(
  `held ${held.busyMsPerMove.toFixed(1)} ms/move, assist ${assist.busyMsPerMove.toFixed(1)} ms/move ${assist.fps.toFixed(1)} fps, place ${result.place.busyMs.toFixed(0)} ms (${result.place.refused} refused), undo ${result.undo.busyMs.toFixed(0)} ms, long tasks ${held.longTasks + assist.longTasks}/${result.place.longTasks}/${result.undo.longTasks}\n`,
);
await context.close();
await browser.close();
server.close();
