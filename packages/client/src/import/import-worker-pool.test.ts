import type {
  FlushBakesRequest,
  ImportResult,
  ImportWorkerBundleParts,
  ImportWorkerFlushed,
  ImportWorkerPlaced,
  ImportWorkerProgress,
  ImportWorkerRequest,
  ImportWorkerResponse,
  ImportWorkerStarted,
  ModelTableRequest,
  ModelTableResponse,
  OpenRecordsRequest,
  PlacedImport,
  PrefetchRecordsRequest,
  ThumbnailRequest,
  UseCompilerRequest,
  UseLayoutModuleRequest,
} from "@brr/import";
import type { StagedModelTable } from "@brr/domain";
import { ImporterUnloaded } from "./importer-unloaded.ts";
import { LINK_SILENCE_LIMIT_MS } from "@brr/catalog/link-silence-limit";
import { PartLibraryUnanswered, PartLibraryUnserved } from "@brr/catalog/part-library-failures";
import { IMPORT_PROTOCOL, type BakeHelperHandoff, type RpcEnvelope } from "@brr/rpc";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import type { EngineModuleSource } from "../engine/engine-modules.ts";
import { ENGINE_MODULES, IMPORT_WORKER_POOL } from "../tokens.ts";
import type { ImportRun } from "./import-worker-pool.ts";

const HELPERS = 2;
const TOO_MANY_REQUESTS = 429;

type Sent = RpcEnvelope<
  | ImportWorkerRequest
  | ThumbnailRequest
  | UseCompilerRequest
  | FlushBakesRequest
  | OpenRecordsRequest
  | PrefetchRecordsRequest
  | BakeHelperHandoff
  | UseLayoutModuleRequest
  | ModelTableRequest
>;

const EMPTY_MODULE = Uint8Array.of(0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00);
const REBUILT_MODULE = Uint8Array.of(...EMPTY_MODULE, 0x00, 0x03, 0x02, 0x62, 0x32);
const COMPILER_URL = "https://app.test/assets/brick-compile.wasm";

type Notice =
  | ImportWorkerPlaced
  | ImportWorkerProgress
  | ImportWorkerBundleParts
  | ImportWorkerStarted
  | ImportWorkerFlushed;

class FakeWorker extends EventTarget {
  readonly received: Sent[] = [];
  terminated = false;

  postMessage(message: Sent): void {
    this.received.push({ ...message });
  }

  terminate(): void {
    this.terminated = true;
  }

  serves(): boolean {
    return this.received.some((message) => message.body.kind === "serveBakes");
  }

  imports(): Sent[] {
    return this.received.filter((message) => message.body.kind === "import");
  }

  thumbnails(): Sent[] {
    return this.received.filter((message) => message.body.kind === "thumbnail");
  }

  answer(
    request: Sent,
    body: ImportWorkerResponse | ImportWorkerProgress | ModelTableResponse,
  ): void {
    const reply: RpcEnvelope<ImportWorkerResponse | ImportWorkerProgress | ModelTableResponse> = {
      protocol: IMPORT_PROTOCOL.name,
      version: IMPORT_PROTOCOL.version,
      id: request.id + 1_000,
      replyTo: request.id,
      body,
    };
    this.dispatchEvent(new MessageEvent("message", { data: reply }));
  }

  notify(body: Notice): void {
    const notice: RpcEnvelope<Notice> = {
      protocol: IMPORT_PROTOCOL.name,
      version: IMPORT_PROTOCOL.version,
      id: 2_000,
      replyTo: 0,
      body,
    };
    this.dispatchEvent(new MessageEvent("message", { data: notice }));
  }

  crash(message: string): void {
    this.dispatchEvent(Object.assign(new Event("error"), { message }));
  }

  failToLoad(): void {
    this.dispatchEvent(new Event("error"));
  }
}

function poolOfFakes(
  compiler: EngineModuleSource = { bytes: EMPTY_MODULE },
  layout: EngineModuleSource = null,
) {
  const started: FakeWorker[] = [];
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      importBakeHelpers: HELPERS,
      ...(compiler === null ? {} : { engine: { layout, compiler, sim: null } }),
      createImportWorker: () => {
        const worker = new FakeWorker();
        started.push(worker);
        return worker as unknown as Worker;
      },
    }),
  );
  const live = () => started.filter((worker) => !worker.terminated);
  const primary = () => {
    const [found] = live().filter((worker) => !worker.serves() && worker.thumbnails().length === 0);
    if (!found) throw new Error("the pool has no primary");
    return found;
  };
  const artist = () => {
    const found = live().find((worker) => worker.thumbnails().length > 0);
    if (!found) throw new Error("no worker was asked for a thumbnail");
    return found;
  };
  const serving = () => live().filter((worker) => worker.serves());
  return {
    pool: container.get(IMPORT_WORKER_POOL),
    started,
    primary,
    artist,
    serving,
    compiledCompiler: () => container.get(ENGINE_MODULES).module("compiler"),
  };
}

const run = { input: { kind: "ldraw" } } as unknown as ImportRun;

function imported(bakeHelpersFailed: number): ImportWorkerResponse {
  return { kind: "imported", model: { report: { bakeHelpersFailed } } as unknown as ImportResult };
}

function freshHelperPortsBeforeEachImport(primary: FakeWorker): boolean {
  let fresh = false;
  for (const { body } of primary.received) {
    if (body.kind === "useBakeHelpers") fresh = body.ports.length === HELPERS;
    if (body.kind === "import") {
      if (!fresh) return false;
      fresh = false;
    }
  }
  return true;
}

async function settled(): Promise<void> {
  await new Promise((resolve) => setImmediate(resolve));
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("runs one import at a time and replaces bake helpers only between imports, after a failed helper and after idling", async () => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const { pool, primary, serving } = poolOfFakes();

  const first = pool.run(run, []);
  const second = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  const firstHelpers = serving();
  expect(firstHelpers).toHaveLength(HELPERS);
  expect(primary().imports()).toHaveLength(1);

  primary().answer(primary().imports()[0] as Sent, imported(1));
  await first;
  await settled();
  expect(firstHelpers.every((helper) => helper.terminated)).toBe(true);
  const secondHelpers = serving();
  expect(secondHelpers).toHaveLength(HELPERS);
  expect(primary().imports()).toHaveLength(2);

  primary().answer(primary().imports()[1] as Sent, imported(0));
  await second;
  expect(secondHelpers.some((helper) => helper.terminated)).toBe(false);
  vi.runOnlyPendingTimers();
  expect(secondHelpers.every((helper) => helper.terminated)).toBe(true);

  const third = pool.run(run, []);
  await settled();
  expect(serving()).toHaveLength(HELPERS);
  primary().answer(primary().imports()[2] as Sent, imported(0));
  await third;
  expect(freshHelperPortsBeforeEachImport(primary())).toBe(true);
});

it("rejects the import in flight when the primary crashes, and runs the next one on a fresh pool", async () => {
  const { pool, started, primary } = poolOfFakes();

  const crashedImport = pool.run(run, []);
  const nextImport = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  const crashedPool = started.slice();
  crashedPool[0]?.crash("the import worker ran out of memory");

  await expect(crashedImport).rejects.toThrow("the import worker ran out of memory");
  await settled();
  expect(crashedPool.every((worker) => worker.terminated)).toBe(true);
  expect(crashedPool).not.toContain(primary());
  primary().answer(primary().imports()[0] as Sent, imported(0));
  await expect(nextImport).resolves.toMatchObject({ report: { bakeHelpersFailed: 0 } });
});

function staged(): StagedModelTable {
  return {
    words: new Uint32Array(1),
    floats: new Float64Array(1),
  } as unknown as StagedModelTable;
}

function tableRequest(worker: FakeWorker | undefined): Sent | undefined {
  return worker?.received.find((message) => message.body.kind === "modelTable");
}

it("rejects the model table in flight when the table worker crashes, terminates that worker, and builds the next table on a fresh one", async () => {
  const { pool, started } = poolOfFakes({ bytes: EMPTY_MODULE }, { bytes: EMPTY_MODULE });

  const crashed = pool.modelTable(staged());
  await vi.waitFor(() => expect(tableRequest(started[0])).toBeDefined());
  started[0]?.crash("the table worker ran out of memory");

  await expect(crashed).rejects.toThrow("the table worker ran out of memory");
  expect(started[0]?.terminated).toBe(true);
  const next = pool.modelTable(staged());
  await vi.waitFor(() => expect(tableRequest(started[1])).toBeDefined());
  expect(started[1]?.received.map(({ body }) => body.kind)).toEqual([
    "useLayoutModule",
    "modelTable",
  ]);
  const out = Uint32Array.of(0, 0, 0, 0, 0);
  started[1]?.answer(tableRequest(started[1]) as Sent, { kind: "modelTable", out });
  await expect(next).resolves.toBe(out);
  expect(started.map((worker) => worker.terminated)).toEqual([true, false]);
});

function described(error: unknown): string {
  if (error instanceof PartLibraryUnanswered) return `unanswered ${error.part}`;
  if (error instanceof PartLibraryUnserved) {
    return `unserved ${error.part}${error.busy ? ", busy" : ""}`;
  }
  return error instanceof Error ? `other ${error.message}` : String(error);
}

it("rejects an import the worker failed because the part library didn't answer or didn't serve a part as that, naming the part and whether the library was busy, and any other failure with its message", async () => {
  const { pool, primary } = poolOfFakes();
  let sent = 0;
  const failed = async (reply: ImportWorkerResponse): Promise<unknown> => {
    const running = pool.run(run, []);
    sent++;
    await vi.waitFor(() => expect(primary().imports()).toHaveLength(sent));
    primary().answer(primary().imports()[sent - 1] as Sent, reply);
    return running.catch((error: unknown) => error);
  };

  const failures = [
    await failed({
      kind: "failed",
      message: "the part library didn't answer for 3001.dat",
      libraryFailure: { kind: "unanswered", part: "3001.dat" },
    }),
    await failed({
      kind: "failed",
      message: "the part library didn't serve 3001.dat",
      libraryFailure: { kind: "unserved", part: "3001.dat" },
    }),
    await failed({
      kind: "failed",
      message: "the part library is busy and didn't send 3001.dat",
      libraryFailure: { kind: "unserved", part: "3001.dat", status: TOO_MANY_REQUESTS },
    }),
    await failed({ kind: "failed", message: "compile failed" }),
  ];

  expect(failures.map(described)).toEqual([
    "unanswered 3001.dat",
    "unserved 3001.dat",
    "unserved 3001.dat, busy",
    "other compile failed",
  ]);
});

it("cancelling stops a hung import and the one queued behind it, terminates the pool that ran it, and runs the next import on a fresh pool", async () => {
  const { pool, started, primary } = poolOfFakes();
  const hung = pool.run(run, []);
  const queued = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  const cancelledPool = started.slice();

  pool.cancelImports();
  const next = pool.run(run, []);

  await expect(hung).rejects.toThrow("the import was cancelled");
  await expect(queued).rejects.toThrow("the import was cancelled");
  expect(cancelledPool.every((worker) => worker.terminated)).toBe(true);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  expect(cancelledPool).not.toContain(primary());
  primary().answer(primary().imports()[0] as Sent, imported(0));
  await expect(next).resolves.toMatchObject({ report: { bakeHelpersFailed: 0 } });
});

function heldDownload() {
  const download = Promise.withResolvers<Response>();
  const asked: string[] = [];
  vi.stubGlobal("fetch", (url: string) => {
    asked.push(url);
    return download.promise;
  });
  return { download, asked };
}

function settledText(request: Promise<unknown>): Promise<string> {
  return request.then(
    () => "answered",
    (error: unknown) => String(error),
  );
}

it("settles the pool's other requests in flight when an import is cancelled, as a crash does, instead of leaving them waiting on the worker it stopped", async () => {
  const { pool, primary } = poolOfFakes();
  const hung = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  const unanswered = [
    pool.rollingDiagnostics({ baseUrl: "unused", index: "unused" } as never, ["3001"]),
    pool.layoutParts({ fileName: "my-yard.ldr", text: "" } as never),
    pool.studioSource({ fileName: "my-yard.io", bytes: new Uint8Array() } as never),
  ].map(settledText);

  pool.cancelImports();

  await expect(hung).rejects.toThrow("the import was cancelled");
  expect(await Promise.all(unanswered)).toEqual([
    expect.stringContaining("the import was cancelled"),
    expect.stringContaining("the import was cancelled"),
    expect.stringContaining("the import was cancelled"),
  ]);
});

it("refuses an import whose worker script didn't load as the importer not loading, and starts a new worker for the next one", async () => {
  const { pool, primary } = poolOfFakes();
  const unloaded = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  primary().failToLoad();
  await expect(unloaded).rejects.toBeInstanceOf(ImporterUnloaded);

  const next = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  primary().answer(primary().imports()[0] as Sent, imported(0));
  await expect(next).resolves.toMatchObject({ report: {} });
});

it("gives up on a worker that never says it started, refuses the import behind it at once, and starts a new worker for one asked for later", async () => {
  const { pool, started, primary } = poolOfFakes();
  await pool.compilerIdentity();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const refusals: string[] = [];
  const refused = (name: string, error: unknown) =>
    refusals.push(`${name} ${error instanceof ImporterUnloaded}`);
  const first = pool.run(run, []).catch((error: unknown) => refused("first", error));
  const behind = pool.run(run, []).catch((error: unknown) => refused("behind", error));
  while (started.length === 0) await settled();
  const silent = primary();
  await vi.advanceTimersByTimeAsync(LINK_SILENCE_LIMIT_MS - 1);
  const whileWaiting = [...refusals];
  await vi.advanceTimersByTimeAsync(1);
  await Promise.all([first, behind]);
  const workersAfter = started.filter((worker) => !worker.serves()).length;
  await vi.advanceTimersByTimeAsync(5_000);
  const later = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  primary().answer(primary().imports()[0] as Sent, imported(0));

  expect({ whileWaiting, refusals, stopped: silent.terminated, workersAfter }).toEqual({
    whileWaiting: [],
    refusals: ["first true", "behind true"],
    stopped: true,
    workersAfter: 1,
  });
  await expect(later).resolves.toMatchObject({ report: {} });
});

it("leaves a worker that said it started alone, however long its import takes", async () => {
  const { pool, started, primary } = poolOfFakes();
  await pool.compilerIdentity();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
  const long = pool.run(run, []);
  while (started.length === 0) await settled();
  const worker = primary();
  worker.notify({ kind: "started" });
  while (worker.imports().length === 0) await settled();
  await vi.advanceTimersByTimeAsync(10 * LINK_SILENCE_LIMIT_MS);
  worker.answer(worker.imports()[0] as Sent, imported(0));

  await expect(long).resolves.toMatchObject({ report: {} });
  expect(worker.terminated).toBe(false);
});

it("cancelling stops a layout, loose part, Studio or BlueBrick file the worker never finishes reading, though no model import is running, terminates the worker that held it, and runs the next import on a fresh one", async () => {
  const { pool, primary } = poolOfFakes();
  const reads = {
    layoutParts: () => pool.layoutParts({ fileName: "my-yard.ldr", text: "" }),
    assemblePartFiles: () =>
      pool.assemblePartFiles({
        files: [
          {
            name: "my-printed-brick.dat",
            text: "0 My printed brick\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat\n",
            part: true,
          },
        ],
      }),
    studioSource: () => pool.studioSource({ input: { kind: "studio" } } as never),
    blueBrickLayout: () => pool.blueBrickLayout({ bytes: new Uint8Array() } as never),
    blueBrickParts: () => pool.blueBrickParts({ bytes: new Uint8Array(), targets: [] }),
  };
  const stopped: Array<readonly [string, string]> = [];
  const held: FakeWorker[] = [];

  for (const [kind, read] of Object.entries(reads)) {
    const reading = read().then(
      () => "answered",
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    await vi.waitFor(() => expect(primary().received.map(({ body }) => body.kind)).toContain(kind));
    held.push(primary());
    pool.cancelImports();
    stopped.push([kind, await Promise.race([reading, settled().then(() => "still waiting")])]);
  }
  const next = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  primary().answer(primary().imports()[0] as Sent, imported(0));

  expect(stopped).toEqual([
    ["layoutParts", "the import was cancelled"],
    ["assemblePartFiles", "the import was cancelled"],
    ["studioSource", "the import was cancelled"],
    ["blueBrickLayout", "the import was cancelled"],
    ["blueBrickParts", "the import was cancelled"],
  ]);
  expect(held.map((worker) => worker.terminated)).toEqual([true, true, true, true, true]);
  expect(held).not.toContain(primary());
  await expect(next).resolves.toMatchObject({ report: { bakeHelpersFailed: 0 } });
});

it("never starts an import cancelled while the app's compiler is still downloading", async () => {
  const { download, asked } = heldDownload();
  const { pool, started } = poolOfFakes({ url: COMPILER_URL });
  const cancelled = pool.run(run, []);
  await vi.waitFor(() => expect(asked).toEqual([COMPILER_URL]));

  pool.cancelImports();
  download.resolve(new Response(EMPTY_MODULE));

  await expect(cancelled).rejects.toThrow("the import was cancelled");
  expect(started.flatMap((worker) => worker.imports())).toEqual([]);
});

it("opens the library's records while the app's compiler is still downloading, and reads the models once the same worker has it", async () => {
  const { download, asked } = heldDownload();
  const { pool, started, primary } = poolOfFakes({ url: COMPILER_URL });
  const kinds = () => primary().received.map(({ body }) => body.kind);

  pool.openRecords({} as Omit<OpenRecordsRequest, "kind">);
  const prefetching = pool.prefetchRecords({} as Omit<PrefetchRecordsRequest, "kind">);
  await vi.waitFor(() => expect(asked).toEqual([COMPILER_URL]));
  const beforeCompiler = kinds();
  download.resolve(new Response(EMPTY_MODULE));
  await prefetching;

  expect({ beforeCompiler, after: kinds(), workers: started.length }).toEqual({
    beforeCompiler: ["openRecords"],
    after: ["openRecords", "useCompiler", "prefetchRecords"],
    workers: 1,
  });
});

it("never sends a layout or Studio request cancelled while the app's compiler is still downloading", async () => {
  const { download, asked } = heldDownload();
  const { pool, started } = poolOfFakes({ url: COMPILER_URL });
  const cancelled = [
    pool.layoutParts({ fileName: "my-yard.ldr", text: "" } as never),
    pool.studioSource({ fileName: "my-yard.io", bytes: new Uint8Array() } as never),
  ].map(settledText);
  await vi.waitFor(() => expect(asked).toEqual([COMPILER_URL]));

  pool.cancelImports();
  download.resolve(new Response(EMPTY_MODULE));

  expect(await Promise.all(cancelled)).toEqual([
    expect.stringContaining("the import was cancelled"),
    expect.stringContaining("the import was cancelled"),
  ]);
  expect(started.flatMap((worker) => worker.received)).toEqual([]);
});

function placement(name: string): PlacedImport {
  return { partIds: [name] } as unknown as PlacedImport;
}

it("hands each import only the progress its own worker request posted, and none after its result", async () => {
  const { pool, primary } = poolOfFakes();
  const heard: string[] = [];
  const running = pool.run(run, [], undefined, (resolved, total) =>
    heard.push(`${resolved} of ${total}`),
  );
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  const [request] = primary().imports();
  if (request?.body.kind !== "import") throw new Error("no import request");
  const { ticket } = request.body;
  primary().notify({ kind: "progress", ticket: ticket + 1, resolved: 9, total: 9 });
  primary().notify({ kind: "progress", ticket, resolved: 3, total: 40 });
  primary().notify({ kind: "progress", ticket, resolved: 12, total: 57 });
  primary().answer(request, imported(0));
  await running;
  primary().notify({ kind: "progress", ticket, resolved: 57, total: 57 });

  expect(heard).toEqual(["3 of 40", "12 of 57"]);
});

it("hands each import only the bundle parts its own worker request named, and none after its result", async () => {
  const { pool, primary } = poolOfFakes();
  const heard: Array<ReadonlyArray<string>> = [];
  const running = pool.run(run, [], undefined, undefined, (partIds) => heard.push(partIds));
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  const [request] = primary().imports();
  if (request?.body.kind !== "import") throw new Error("no import request");
  const { ticket } = request.body;
  primary().notify({ kind: "bundleParts", ticket: ticket + 1, partIds: ["stale"] });
  primary().notify({ kind: "bundleParts", ticket, partIds: ["a", "b"] });
  primary().answer(request, imported(0));
  await running;
  primary().notify({ kind: "bundleParts", ticket, partIds: ["late"] });

  expect(heard).toEqual([["a", "b"]]);
});

const thumbnailScene = { scene: {}, colors: [] } as unknown as Omit<ThumbnailRequest, "kind">;

it("keeps a thumbnail waiting through an import's progress notices, and refuses progress sent as a thumbnail's reply", async () => {
  const { pool, artist } = poolOfFakes();
  const answered = pool.thumbnail(thumbnailScene, []);
  const misanswered = pool.thumbnail(thumbnailScene, []).catch(described);
  await vi.waitFor(() => expect(artist().thumbnails()).toHaveLength(2));
  const [first, second] = artist().thumbnails();
  if (!first || !second) throw new Error("no thumbnail requests");
  artist().notify({ kind: "progress", ticket: 1, resolved: 3, total: 40 });
  artist().answer(first, { kind: "thumbnail", url: "data:image/png;base64,AA==" });
  artist().answer(second, { kind: "progress", ticket: 1, resolved: 4, total: 40 });

  expect({ answered: await answered, misanswered: await misanswered }).toEqual({
    answered: "data:image/png;base64,AA==",
    misanswered: "other the import worker answered a thumbnail request with progress",
  });
});

it("draws thumbnails on a worker of their own, so an import never waits behind one, cancelling an import leaves them drawing, and a thumbnail that crashes its worker leaves the import running", async () => {
  const { pool, primary, artist } = poolOfFakes();
  const drawn = pool.thumbnail(thumbnailScene, []);
  const cancelled = pool.run(run, []).catch(described);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  pool.cancelImports();
  artist().answer(artist().thumbnails()[0] as Sent, { kind: "thumbnail", url: "a picture" });
  const crashing = pool.thumbnail(thumbnailScene, []).catch(described);
  const running = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  artist().crash("out of memory");
  primary().answer(primary().imports()[0] as Sent, imported(0));

  expect({
    drawn: await drawn,
    cancelled: await cancelled,
    crashed: await crashing,
    imported: (await running).report.bakeHelpersFailed,
  }).toEqual({
    drawn: "a picture",
    cancelled: expect.stringContaining("the import was cancelled"),
    crashed: expect.stringContaining("out of memory"),
    imported: 0,
  });
});

it("hands each import only the placement its own worker request announced, before its result, and none after it", async () => {
  const { pool, primary } = poolOfFakes();
  const heard: Array<readonly [string, PlacedImport]> = [];
  const first = pool.run(run, [], (placed) => heard.push(["first", placed]));
  const second = pool.run(run, [], (placed) => heard.push(["second", placed]));
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  const [firstRequest] = primary().imports();
  if (firstRequest?.body.kind !== "import") throw new Error("no first import request");
  const firstTicket = firstRequest.body.ticket;
  primary().notify({ kind: "placed", ticket: firstTicket + 1, placed: placement("stale") });
  primary().notify({ kind: "placed", ticket: firstTicket, placed: placement("a") });
  primary().answer(firstRequest, imported(0));
  await first;
  primary().notify({ kind: "placed", ticket: firstTicket, placed: placement("late") });
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(2));
  const secondRequest = primary().imports()[1];
  if (secondRequest?.body.kind !== "import") throw new Error("no second import request");
  primary().notify({ kind: "placed", ticket: secondRequest.body.ticket, placed: placement("b") });
  primary().answer(secondRequest, imported(0));
  await second;

  expect(heard.map(([name, placed]) => [name, placed.partIds[0]])).toEqual([
    ["first", "a"],
    ["second", "b"],
  ]);
});

it("cancelling leaves an import that has handed over its placement to finish on its worker, stops the import queued behind it at once, and runs the next import after it on that worker", async () => {
  const { pool, started, primary } = poolOfFakes();
  const sent = (): number => started.flatMap((each) => each.imports()).length;
  const placed = pool.run(run, [], () => undefined).then(() => "finished", described);
  const queued = pool.run(run, []).then(() => "finished", described);
  await vi.waitFor(() => expect(sent()).toBe(1));
  const worker = primary();
  const [request] = worker.imports();
  if (request?.body.kind !== "import") throw new Error("no import request");
  worker.notify({ kind: "placed", ticket: request.body.ticket, placed: placement("a") });

  pool.cancelImports();
  const next = pool.run(run, []).then(() => "finished", described);
  const meanwhile = {
    queued: await Promise.race([queued, settled().then(() => "still queued")]),
    sent: sent(),
  };
  worker.answer(request, imported(0));
  await vi.waitFor(() => expect(sent()).toBe(2));
  const nextWorker = primary();
  nextWorker.answer(nextWorker.imports().at(-1) as Sent, imported(0));

  expect({
    placed: await placed,
    meanwhile,
    next: await next,
    onSameWorker: nextWorker === worker,
  }).toEqual({
    placed: "finished",
    meanwhile: { queued: "other the import was cancelled", sent: 1 },
    next: "finished",
    onSameWorker: true,
  });
});

it("tells the primary to write the bakes it holds once no import is waiting, and not between imports queued behind each other", async () => {
  const { pool, started, primary } = poolOfFakes();
  const flushes = (): ReadonlyArray<number> =>
    started.map(
      (worker) => worker.received.filter(({ body }) => body.kind === "flushBakes").length,
    );

  const first = pool.run(run, []);
  const second = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  primary().answer(primary().imports()[0] as Sent, imported(0));
  await first;
  const betweenImports = flushes();
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(2));
  primary().answer(primary().imports()[1] as Sent, imported(0));
  await second;

  expect(started).toHaveLength(1 + HELPERS);
  expect(betweenImports).toEqual(started.map(() => 0));
  await vi.waitFor(() =>
    expect(flushes()).toEqual(started.map((worker) => (worker === primary() ? 1 : 0))),
  );
});

function compilerBeforeWork(worker: FakeWorker, compiler: WebAssembly.Module): boolean {
  const kinds = worker.received.map(({ body }) => body.kind);
  const first = kinds.findIndex((kind) => kind === "import" || kind === "serveBakes");
  const posted = worker.received.findIndex(
    ({ body }) => body.kind === "useCompiler" && body.module === compiler,
  );
  return posted !== -1 && posted < first;
}

it("hands the primary and every bake helper the same compiled compiler before their first import or bake, and the primary only once across imports and replaced helpers", async () => {
  const { pool, started, primary, compiledCompiler } = poolOfFakes();

  const first = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  primary().answer(primary().imports()[0] as Sent, imported(1));
  await first;
  const second = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(2));
  primary().answer(primary().imports()[1] as Sent, imported(0));
  await second;

  const compiler = await compiledCompiler();
  if (compiler === null) throw new Error("the app was composed with a compiler");
  expect(started).toHaveLength(1 + 2 * HELPERS);
  expect(started.every((worker) => compilerBeforeWork(worker, compiler))).toBe(true);
  expect(primary().received.filter(({ body }) => body.kind === "useCompiler")).toHaveLength(1);
});

async function keyServing(bytes: Uint8Array<ArrayBuffer>): Promise<ReadonlyArray<unknown>> {
  vi.stubGlobal("fetch", async () => new Response(bytes));
  const { pool, primary } = poolOfFakes({ url: COMPILER_URL });
  const running = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  primary().answer(primary().imports()[0] as Sent, imported(0));
  await running;
  vi.unstubAllGlobals();
  return primary().received.flatMap(({ body }) => (body.kind === "useCompiler" ? [body.key] : []));
}

it("hands the primary a compiler key from the bytes it compiled, so two builds served at one url get different keys and one build the same", async () => {
  const built = await keyServing(EMPTY_MODULE);
  const rebuilt = await keyServing(REBUILT_MODULE);
  const builtAgain = await keyServing(EMPTY_MODULE);

  expect(built).toHaveLength(1);
  expect(rebuilt).toHaveLength(1);
  expect(rebuilt).not.toEqual(built);
  expect(builtAgain).toEqual(built);
});

it("refuses an import, with a message a builder can read, when the app was composed without a compiler, and starts no worker", async () => {
  const { pool, started } = poolOfFakes(null);

  await expect(pool.run(run, [])).rejects.toThrow(
    "Can't import models: this build of the app has no model compiler.",
  );
  expect(started).toEqual([]);
});

function baked(fromCache: number): ImportWorkerResponse {
  return {
    kind: "imported",
    model: {
      report: { bakeHelpersFailed: 0, bakeShards: 2, bakeShardsFromCache: fromCache },
    } as unknown as ImportResult,
  };
}

async function openedBatch() {
  const fakes = poolOfFakes();
  const { pool, primary, started } = fakes;
  const end = pool.batchImports?.(10) ?? (() => undefined);
  const first = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  const main = primary();
  main.answer(main.imports()[0] as Sent, baked(0));
  await first;
  await settled();
  const beside = started.filter((worker) => !worker.terminated && worker !== main);
  return { ...fakes, end, main, beside };
}

function acknowledgedFlushes(worker: FakeWorker): number {
  return worker.received.filter(
    ({ body }) => body.kind === "flushBakes" && body.acknowledge === true,
  ).length;
}

it("imports a batch's uncached models on extra workers and keeps each one until its bakes are written", async () => {
  const { pool, end, main, beside } = await openedBatch();
  expect(beside).toHaveLength(HELPERS);
  expect(pool.importLanes?.()).toBe(1 + HELPERS);

  const heard: string[] = [];
  const runs = [0, 1, 2].map((index) =>
    pool.run(run, [], (placed) => heard.push(`${index}:${placed.partIds[0]}`)),
  );
  await vi.waitFor(() => expect(main.imports()).toHaveLength(2));
  const workers = [main, ...beside];
  for (const [index, worker] of workers.entries()) {
    const request = worker.imports().at(-1) as Sent;
    if (request.body.kind !== "import") throw new Error("no import request");
    expect(request.body.localBakeHelpers).toBe(HELPERS);
    worker.notify({ kind: "placed", ticket: request.body.ticket, placed: placement(`${index}`) });
  }
  expect(heard).toEqual(["0:0", "1:1", "2:2"]);

  end();
  expect(pool.importLanes?.()).toBe(1);
  await settled();
  expect(beside.map(acknowledgedFlushes)).toEqual([0, 0]);
  for (const worker of workers) worker.answer(worker.imports().at(-1) as Sent, baked(0));
  await Promise.all(runs);
  await vi.waitFor(() => expect(beside.map(acknowledgedFlushes)).toEqual([1, 1]));
  expect(beside.map((worker) => worker.terminated)).toEqual([false, false]);
  for (const worker of beside) worker.notify({ kind: "flushed" });
  await vi.waitFor(() => expect(beside.every((worker) => worker.terminated)).toBe(true));
  expect(main.terminated).toBe(false);
});

it("cancels a batch's extra workers at once and stops them only after their bakes are written", async () => {
  const { pool, main, beside } = await openedBatch();
  const runs = [0, 1, 2].map(() => pool.run(run, []).then(() => "finished", described));
  await vi.waitFor(() => expect(main.imports()).toHaveLength(2));

  pool.cancelImports();
  expect(await Promise.all(runs)).toEqual(runs.map(() => "other the import was cancelled"));
  const stopped = [main, ...beside];
  expect(stopped.some((worker) => worker.terminated)).toBe(false);
  for (const worker of stopped) worker.answer(worker.imports().at(-1) as Sent, baked(0));
  await vi.waitFor(() => expect(stopped.map(acknowledgedFlushes)).toEqual([1, 1, 1]));
  expect(stopped.some((worker) => worker.terminated)).toBe(false);
  for (const worker of stopped) worker.notify({ kind: "flushed" });
  await vi.waitFor(() => expect(stopped.every((worker) => worker.terminated)).toBe(true));
  expect(pool.importLanes?.()).toBe(1);
});

it("keeps a batch whose bakes are all saved on the primary and its helpers", async () => {
  const { pool, primary, serving, started } = poolOfFakes();
  const end = pool.batchImports?.(10) ?? (() => undefined);
  const first = pool.run(run, []);
  await vi.waitFor(() => expect(primary().imports()).toHaveLength(1));
  primary().answer(primary().imports()[0] as Sent, baked(2));
  await first;
  expect(pool.importLanes?.()).toBe(1);
  expect(serving()).toHaveLength(HELPERS);
  expect(started).toHaveLength(1 + HELPERS);
  end();
});

it("lets an extra worker finish a long import after its batch ends", async () => {
  const { pool, end, main, beside, serving } = await openedBatch();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const runs = [0, 1].map(() => pool.run(run, []));
  await vi.waitFor(() => expect(main.imports()).toHaveLength(2));
  const [slow] = beside as [FakeWorker];

  end();
  vi.advanceTimersByTime(120_000);
  expect(slow.terminated).toBe(false);
  main.answer(main.imports()[1] as Sent, baked(0));
  await runs[0];
  await settled();
  const next = pool.run(run, []);
  await vi.waitFor(() => expect(main.imports()).toHaveLength(3));
  expect(serving()).toHaveLength(0);
  main.answer(main.imports()[2] as Sent, baked(2));
  await next;

  slow.answer(slow.imports()[0] as Sent, baked(0));
  await runs[1];
  await vi.waitFor(() => expect(acknowledgedFlushes(slow)).toBe(1));
  vi.advanceTimersByTime(60_000);
  expect(slow.terminated).toBe(true);
});

it("cancels an import still running on an extra worker whose batch has ended", async () => {
  const { pool, end, main, beside, primary, serving } = await openedBatch();
  const first = pool.run(run, []).then(() => "finished", described);
  const second = pool.run(run, []).then(() => "finished", described);
  await vi.waitFor(() => expect(main.imports()).toHaveLength(2));
  end();

  pool.cancelImports();
  expect(await Promise.all([first, second])).toEqual([
    "other the import was cancelled",
    "other the import was cancelled",
  ]);
  for (const worker of [main, ...beside]) worker.crash("gone");
  expect([main, ...beside].every((worker) => worker.terminated)).toBe(true);
  const next = pool.run(run, []);
  await vi.waitFor(() => expect(serving()).toHaveLength(HELPERS));
  primary().answer(primary().imports()[0] as Sent, baked(0));
  await next;
});
