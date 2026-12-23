import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { extname, join, normalize, resolve } from "node:path";
import { parseArgs } from "node:util";
import { gzipSync } from "node:zlib";
import { chromium, type CDPSession, type Page, type Request } from "playwright-core";

const DEFAULT_CHROME = "/usr/local/bin/google-chrome";
const VIEWPORT = { width: 1600, height: 900 } as const;
const READY_TIMEOUT_MS = 300_000;
const PICK_TIMEOUT_MS = 60_000;
const POLL_MS = 5;
const POINTER_STEP_MS = 16;
const SETTLE_AFTER_PICK_MS = 250;
const PROFILE_SAMPLING_US = 200;
const IMMUTABLE = "public, max-age=31536000, immutable";
const CONTENT_ADDRESSED = /\.[0-9a-f]{16}\.(?:glb|json|wasm|png|glyph|bin)$/u;
const KEYED_MANIFEST = /manifest\.[0-9a-f]{16}\.json$/u;
const IDENTITY_AT_ORIGIN = "0 0 0 1 0 0 0 1 0 0 0 1";
const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".glb": "model/gltf-binary",
  ".json": "application/json",
  ".wasm": "application/wasm",
  ".png": "image/png",
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript",
  ".css": "text/css",
  ".svg": "image/svg+xml",
};

const { values } = parseArgs({
  options: {
    app: { type: "string", default: "apps/web/dist" },
    bundle: { type: "string", default: "tools/asset-pipeline/dist" },
    "library-bake": { type: "string", default: ".cache/library-bake" },
    "app-port": { type: "string", default: "4180" },
    "bundle-port": { type: "string", default: "4443" },
    latency: { type: "string", default: "0" },
    parts: { type: "string", default: "3001@4,3069b@15,3700@0,32524@0,3001@1" },
    rounds: { type: "string", default: "3" },
    "hover-ms": { type: "string", default: "0" },
    out: { type: "string", default: ".cache/measure-library-pick" },
    chrome: { type: "string" },
    profile: { type: "boolean", default: false },
    serve: { type: "boolean", default: false },
  },
});

interface Marks {
  start: number;
  importing: number | null;
  settled: number | null;
  status: string | null;
  held: number | null;
  ghost: number | null;
  meshes: number | null;
}

interface RequestRow {
  readonly url: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly bytes: number;
  readonly status: number;
}

interface PickResult {
  readonly part: string;
  readonly color: number;
  readonly round: number;
  readonly first: boolean;
  readonly status: string | null;
  readonly importDoneMs: number | null;
  readonly heldMs: number | null;
  readonly ghostMs: number | null;
  readonly meshesSettledMs: number | null;
  readonly worker: ReadonlyArray<unknown>;
  readonly requests: ReadonlyArray<RequestRow>;
}

function contentType(path: string): string {
  return CONTENT_TYPES[extname(path)] ?? "application/octet-stream";
}

function isFile(path: string): boolean {
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
}

function inside(root: string, urlPath: string): string | null {
  const path = normalize(join(root, decodeURIComponent(urlPath.split("?")[0] ?? "/")));
  return path.startsWith(root) ? path : null;
}

function delay(ms: number): Promise<void> {
  return new Promise((done) => setTimeout(done, ms));
}

function serveBundle(
  bundleRoot: string,
  bakeRoot: string,
  port: number,
  latencyMs: number,
): Promise<() => void> {
  const routes: ReadonlyArray<readonly [string, string]> = [
    ["/library-connectors/", join(bundleRoot, "library-connectors")],
    ["/shadow-library/", join(bundleRoot, "shadow-library")],
    ["/library-bake/", bakeRoot],
    ["/", join(bundleRoot, "bundle")],
  ];
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    void (async () => {
      response.setHeader("Access-Control-Allow-Origin", "*");
      if (latencyMs > 0) await delay(latencyMs);
      const url = (request.url ?? "/").replace(KEYED_MANIFEST, "manifest.json");
      const route = routes.find(([prefix]) => url.startsWith(prefix));
      const path = route ? inside(route[1], url.slice(route[0].length - 1)) : null;
      if (path === null || !isFile(path)) {
        response.writeHead(404).end();
        return;
      }
      const type = contentType(path);
      const body = readFileSync(path);
      const gzip =
        type === "application/json" && String(request.headers["accept-encoding"]).includes("gzip");
      response.setHeader("Content-Type", type);
      response.setHeader("Cache-Control", CONTENT_ADDRESSED.test(path) ? IMMUTABLE : "no-cache");
      if (gzip) response.setHeader("Content-Encoding", "gzip");
      response.writeHead(200).end(gzip ? gzipSync(body) : body);
    })();
  });
  return new Promise((done) => server.listen(port, "127.0.0.1", () => done(() => server.close())));
}

function serveApp(root: string, port: number): Promise<() => void> {
  const server = createServer((request: IncomingMessage, response: ServerResponse) => {
    const path = inside(root, request.url ?? "/");
    const file = path !== null && isFile(path) ? path : join(root, "index.html");
    response.setHeader("Content-Type", contentType(file));
    response.writeHead(200).end(readFileSync(file));
  });
  return new Promise((done) => server.listen(port, "127.0.0.1", () => done(() => server.close())));
}

const WORKER_TIMINGS = `
(() => {
  const found = [];
  window.brrImportTimings = found;
  const Native = window.Worker;
  function scan(value, depth) {
    if (value === null || typeof value !== "object" || depth > 6) return;
    if (value.timings && typeof value.timings === "object" && "totalMs" in value.timings) {
      found.push({ fileName: value.fileName, timings: value.timings, fetched: value.fetched });
      return;
    }
    for (const key of Object.keys(value)) {
      const child = value[key];
      if (child && typeof child === "object" && !ArrayBuffer.isView(child)) scan(child, depth + 1);
    }
  }
  window.Worker = class extends Native {
    constructor(...args) {
      super(...args);
      this.addEventListener("message", (event) => scan(event.data, 0));
    }
  };
})();
`;

const OBSERVE = `
(({ part, item }) => {
  const marks = { start: performance.now(), importing: null, settled: null, status: null, held: null, ghost: null, meshes: null };
  window.brrPickMarks = marks;
  document.addEventListener("pointerdown", (event) => { marks.start = event.timeStamp; }, { capture: true, once: true });
  const editor = document.querySelector(".editor");
  const tick = () => {
    const now = performance.now();
    const row = [...document.querySelectorAll(".model-import")].find((el) =>
      (el.getAttribute("data-file") || "").startsWith(part + " "));
    const status = row ? row.getAttribute("data-status") : null;
    if (status === "importing" && marks.importing === null) marks.importing = now;
    if (status && status !== "importing" && marks.settled === null) {
      marks.settled = now;
      marks.status = status;
    }
    if (document.querySelector("[data-library-refused]") && marks.settled === null) {
      marks.settled = now;
      marks.status = "refused";
    }
    const dump = document.querySelector("#edit-state");
    if (dump && dump.getAttribute("data-held-item") === item && marks.held === null) marks.held = now;
    if (marks.held !== null && marks.ghost === null && dump && typeof dump.json === "function") {
      try {
        const state = JSON.parse(dump.json());
        if (state.hover && state.hover.placement) marks.ghost = now;
      } catch {}
    }
    if (marks.ghost !== null && marks.meshes === null && editor.getAttribute("data-meshes") === "settled") marks.meshes = now;
    if (marks.meshes === null && marks.status !== "refused") setTimeout(tick, ${POLL_MS});
  };
  tick();
})
`;

const PICK_SETTLED = `(() => {
  const marks = window.brrPickMarks;
  return marks.meshes !== null || marks.status === "refused";
})()`;

function libraryPickRef(part: string, color: number): string {
  const line = `1 ${color} ${IDENTITY_AT_ORIGIN} ${part}.dat\n`;
  return `import:${createHash("sha256").update(line).digest("hex")}`;
}

async function waitReady(page: Page): Promise<void> {
  await page.waitForSelector('.editor[data-status="ready"]', { timeout: READY_TIMEOUT_MS });
  const welcome = page.locator(".welcome");
  if ((await welcome.count()) > 0) {
    await welcome.locator('[data-action="start-empty"]').click();
    await page.waitForSelector(".welcome", { state: "detached" });
  }
}

async function search(page: Page, query: string): Promise<void> {
  await page.locator(".palette-search").fill(query);
  await page.waitForSelector(`.palette-ranked[data-library-status="ready"]`, {
    timeout: READY_TIMEOUT_MS,
  });
}

class RequestLog {
  readonly rows: RequestRow[] = [];
  private readonly begun = new Map<Request, number>();
  private readonly zero = Date.now();

  readonly started = (request: Request): void => {
    this.begun.set(request, Date.now() - this.zero);
  };

  readonly finished = (request: Request): void => {
    const startMs = this.begun.get(request);
    if (startMs === undefined) return;
    const endMs = Date.now() - this.zero;
    void Promise.all([request.sizes(), request.response()]).then(
      ([sizes, response]) =>
        this.rows.push({
          url: request.url(),
          startMs,
          endMs,
          bytes: sizes.responseBodySize,
          status: response?.status() ?? 0,
        }),
      () => undefined,
    );
  };
}

async function startProfile(page: Page): Promise<CDPSession | null> {
  if (!values.profile) return null;
  const session = await page.context().newCDPSession(page);
  await session.send("Profiler.enable");
  await session.send("Profiler.setSamplingInterval", { interval: PROFILE_SAMPLING_US });
  await session.send("Profiler.start");
  return session;
}

async function pick(
  page: Page,
  part: string,
  requestedColor: number,
  round: number,
  first: boolean,
): Promise<PickResult> {
  const row = page.locator(`.palette-ranked [data-library-part="${part}"]`);
  const well = row.locator(".part-color .color-choice-button");
  let swatch = row.locator(".palette-result-main");
  let color = requestedColor;
  if ((await well.count()) > 0) {
    await well.click();
    await row.locator("[data-library-item]").first().waitFor();
    const requested = row.locator(`[data-library-item="${part}@${requestedColor}"]`);
    swatch = (await requested.count()) > 0 ? requested : row.locator("[data-library-item]").first();
    color = Number(((await swatch.getAttribute("data-library-item")) ?? "").split("@")[1]);
  }
  await swatch.scrollIntoViewIfNeeded();
  const canvas = await page.locator(".editor canvas").first().boundingBox();
  if (!canvas) throw new Error("the editor has no canvas");
  const log = new RequestLog();
  page.context().on("request", log.started);
  page.context().on("requestfinished", log.finished);
  const timingsBefore = (await page.evaluate("window.brrImportTimings.length")) as number;
  const hoverMs = Number(values["hover-ms"]);
  if (hoverMs > 0) {
    await swatch.hover();
    await page.waitForTimeout(hoverMs);
  }
  const profiler = await startProfile(page);
  await page.evaluate(`${OBSERVE}(${JSON.stringify({ part, item: libraryPickRef(part, color) })})`);
  await swatch.click();
  const target = { x: canvas.x + canvas.width * 0.6, y: canvas.y + canvas.height * 0.5 };
  await page.mouse.move(target.x, target.y, { steps: 4 });
  const pointer = { moving: true };
  const moving = (async () => {
    for (let step = 0; pointer.moving; step++) {
      await page.mouse.move(target.x + (step % 2), target.y);
      await delay(POINTER_STEP_MS);
    }
  })();
  const settled = await page
    .waitForFunction(PICK_SETTLED, undefined, { timeout: PICK_TIMEOUT_MS, polling: 20 })
    .then(
      () => true,
      () => false,
    );
  pointer.moving = false;
  await moving;
  await page.waitForTimeout(SETTLE_AFTER_PICK_MS);
  if (profiler) {
    const { profile } = await profiler.send("Profiler.stop");
    writeFileSync(join(values.out, `${part}-${round}.cpuprofile`), JSON.stringify(profile));
  }
  const marks = (await page.evaluate("window.brrPickMarks")) as Marks;
  if (!settled) await page.screenshot({ path: join(values.out, `${part}-${round}-timeout.png`) });
  const worker = ((await page.evaluate("window.brrImportTimings")) as unknown[]).slice(
    timingsBefore,
  );
  page.context().off("request", log.started);
  page.context().off("requestfinished", log.finished);
  await page.keyboard.press("Escape");
  const since = (at: number | null): number | null =>
    at === null ? null : Math.round(at - marks.start);
  return {
    part,
    color,
    round,
    first,
    status: marks.status,
    importDoneMs: since(marks.settled),
    heldMs: since(marks.held),
    ghostMs: since(marks.ghost),
    meshesSettledMs: since(marks.meshes),
    worker,
    requests: log.rows.toSorted((a, b) => a.startMs - b.startMs),
  };
}

function hostKind(url: string): string {
  const parsed = new URL(url);
  if (parsed.hostname === "raw.githubusercontent.com") return "github-raw";
  const first = parsed.pathname.split("/")[1] ?? "";
  if (first === "library-bake" || first === "library-connectors" || first === "shadow-library") {
    return first;
  }
  return parsed.port === values["bundle-port"] ? "bundle" : "app";
}

function median(numbers: ReadonlyArray<number | null>): string {
  const known = numbers.filter((n) => n !== null).toSorted((a, b) => a - b);
  const middle = known[Math.floor(known.length / 2)];
  return middle === undefined ? "—" : String(middle);
}

function table(results: ReadonlyArray<PickResult>): string {
  const groups = new Map<string, PickResult[]>();
  for (const result of results) {
    const key = `${result.part}@${result.color}${result.first ? ", first pick" : ""}`;
    groups.set(key, [...(groups.get(key) ?? []), result]);
  }
  const lines = [
    "| part | status | import settled | held | ghost | meshes settled | GitHub raw requests |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const [key, group] of groups) {
    const github = group.map(
      (result) => result.requests.filter((row) => hostKind(row.url) === "github-raw").length,
    );
    lines.push(
      `| ${key} | ${group[0]?.status ?? "—"} | ${median(group.map((r) => r.importDoneMs))} | ${median(group.map((r) => r.heldMs))} | ${median(group.map((r) => r.ghostMs))} | ${median(group.map((r) => r.meshesSettledMs))} | ${median(github)} |`,
    );
  }
  return `${lines.join("\n")}\n`;
}

async function main(): Promise<void> {
  mkdirSync(values.out, { recursive: true });
  const stopApp = await serveApp(resolve(values.app), Number(values["app-port"]));
  const stopBundle = await serveBundle(
    resolve(values.bundle),
    resolve(values["library-bake"]),
    Number(values["bundle-port"]),
    Number(values.latency),
  );
  if (values.serve) {
    process.stdout.write(`serving on ${values["app-port"]} and ${values["bundle-port"]}\n`);
    await new Promise(() => undefined);
  }
  const browser = await chromium.launch({
    executablePath: values.chrome ?? DEFAULT_CHROME,
    args: ["--use-angle=swiftshader", "--enable-unsafe-swiftshader", "--ignore-gpu-blocklist"],
  });
  const results: PickResult[] = [];
  try {
    for (let round = 0; round < Number(values.rounds); round++) {
      const context = await browser.newContext({ viewport: VIEWPORT, deviceScaleFactor: 0.5 });
      await context.addInitScript(WORKER_TIMINGS);
      const page = await context.newPage();
      page.on("pageerror", (error) => process.stderr.write(`[page] ${error.message}\n`));
      await page.goto(`http://127.0.0.1:${values["app-port"]}/?api=webgl2&state=1`);
      await waitReady(page);
      const entries = values.parts.split(",");
      for (const [index, entry] of entries.entries()) {
        const [part = "", color = "0"] = entry.split("@");
        await search(page, part);
        const result = await pick(page, part, Number(color), round, index === 0);
        results.push(result);
        process.stdout.write(
          `${JSON.stringify({ ...result, worker: result.worker.length, requests: result.requests.length })}\n`,
        );
      }
      await context.close();
    }
  } finally {
    await browser.close();
    stopApp();
    stopBundle();
  }
  writeFileSync(join(values.out, "picks.json"), JSON.stringify(results, null, 2));
  const summary = table(results);
  writeFileSync(join(values.out, "picks.md"), summary);
  process.stdout.write(summary);
}

await main();
