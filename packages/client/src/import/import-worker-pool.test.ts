import type {
  ImportResult,
  ImportWorkerPlaced,
  ImportWorkerProgress,
  ImportWorkerRequest,
  ImportWorkerResponse,
  PlacedImport,
  ThumbnailRequest,
  UseCompilerRequest,
} from "@brr/import";
import { PartLibraryUnanswered, PartLibraryUnserved } from "@brr/catalog/part-library-failures";
import { IMPORT_PROTOCOL, type BakeHelperHandoff, type RpcEnvelope } from "@brr/rpc";
import { Container } from "inversify";
import { afterEach, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { ENGINE_MODULES, IMPORT_WORKER_POOL } from "../tokens.ts";
import type { ImportRun } from "./import-worker-pool.ts";

const HELPERS = 2;

type Sent = RpcEnvelope<
  ImportWorkerRequest | ThumbnailRequest | UseCompilerRequest | BakeHelperHandoff
>;

const EMPTY_MODULE = Uint8Array.of(0x00, 0x61, 0x73, 0x6d, 0x01, 0x00, 0x00, 0x00);

class FakeWorker extends EventTarget {
  readonly received: Sent[] = [];
  terminated = false;

  postMessage(message: Sent): void {
    this.received.push(message);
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

  answer(request: Sent, body: ImportWorkerResponse | ImportWorkerProgress): void {
    const reply: RpcEnvelope<ImportWorkerResponse | ImportWorkerProgress> = {
      protocol: IMPORT_PROTOCOL.name,
      version: IMPORT_PROTOCOL.version,
      id: request.id + 1_000,
      replyTo: request.id,
      body,
    };
    this.dispatchEvent(new MessageEvent("message", { data: reply }));
  }

  notify(body: ImportWorkerPlaced | ImportWorkerProgress): void {
    const notice: RpcEnvelope<ImportWorkerPlaced | ImportWorkerProgress> = {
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
}

function poolOfFakes(withCompiler = true) {
  const started: FakeWorker[] = [];
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      importBakeHelpers: HELPERS,
      ...(withCompiler ? { engine: { layout: null, compiler: { bytes: EMPTY_MODULE } } } : {}),
      createImportWorker: () => {
        const worker = new FakeWorker();
        started.push(worker);
        return worker as unknown as Worker;
      },
    }),
  );
  const live = () => started.filter((worker) => !worker.terminated);
  const primary = () => {
    const [found] = live().filter((worker) => !worker.serves());
    if (!found) throw new Error("the pool has no primary");
    return found;
  };
  const serving = () => live().filter((worker) => worker.serves());
  return {
    pool: container.get(IMPORT_WORKER_POOL),
    started,
    primary,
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

function described(error: unknown): string {
  if (error instanceof PartLibraryUnanswered) return `unanswered ${error.part}`;
  if (error instanceof PartLibraryUnserved) return `unserved ${error.part}`;
  return error instanceof Error ? `other ${error.message}` : String(error);
}

it("rejects an import the worker failed because the part library didn't answer or didn't serve a part as that, naming the part, and any other failure with its message", async () => {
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
    await failed({ kind: "failed", message: "compile failed" }),
  ];

  expect(failures.map(described)).toEqual([
    "unanswered 3001.dat",
    "unserved 3001.dat",
    "other compile failed",
  ]);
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

const thumbnailScene = { scene: {}, colors: [] } as unknown as Omit<ThumbnailRequest, "kind">;

it("keeps a thumbnail waiting through an import's progress notices, and refuses progress sent as a thumbnail's reply", async () => {
  const { pool, primary } = poolOfFakes();
  const answered = pool.thumbnail(thumbnailScene, []);
  const misanswered = pool.thumbnail(thumbnailScene, []).catch(described);
  await vi.waitFor(() => expect(primary().thumbnails()).toHaveLength(2));
  const [first, second] = primary().thumbnails();
  if (!first || !second) throw new Error("no thumbnail requests");
  primary().notify({ kind: "progress", ticket: 1, resolved: 3, total: 40 });
  primary().answer(first, { kind: "thumbnail", url: "data:image/png;base64,AA==" });
  primary().answer(second, { kind: "progress", ticket: 1, resolved: 4, total: 40 });

  expect({ answered: await answered, misanswered: await misanswered }).toEqual({
    answered: "data:image/png;base64,AA==",
    misanswered: "other the import worker answered a thumbnail request with progress",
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

it("refuses an import, with a message a builder can read, when the app was composed without a compiler, and starts no worker", async () => {
  const { pool, started } = poolOfFakes(false);

  await expect(pool.run(run, [])).rejects.toThrow(
    "Can't import models: this build of the app has no model compiler.",
  );
  expect(started).toEqual([]);
});
