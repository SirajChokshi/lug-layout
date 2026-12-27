import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import {
  LAYOUT_ASK,
  LAYOUT_BATCH,
  LayoutSession,
  type LayoutReply,
  type LayoutRequest,
} from "@brr/domain";
import { LAYOUT_RPC_PROTOCOL, RpcEndpoint, type LayoutWorkerStart, type RpcPort } from "@brr/rpc";
import { SCENE_BACKEND } from "@brr/render";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { expect, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { AimedBackend, NO_LOOK } from "../edit/aimed-backend.test-support.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { Editor } from "../edit/editor.ts";
import { builtBundleFetcher } from "../edit/fixture-model.test-support.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../import/in-thread-importer.test-support.ts";
import { EDITOR, MODEL_IMPORTER } from "../tokens.ts";
import { layoutEngine, layoutKernelOf } from "./layout-module.test-support.ts";

export const YARD = new URL(
  "../../../import/test-data/my-wagon-in-a-crane-yard.ldr",
  import.meta.url,
);
export interface Wire {
  readonly port: RpcPort;
  readonly sent: LayoutRequest[];
  readonly received: LayoutReply[];
  readonly transferred: number[];
  session: LayoutSession | null;
  terminated: number;
  fail(reason: string): void;
  deliverToWorker(): void;
  deliverToMain(): void;
  pump(): void;
  holdWorker: boolean;
  holdMain: boolean;
  holdHovers: boolean;
  quiet: boolean;
  readonly hoverReplies: { sent: number; detached: number; copiedBytes: number };
  pauseBackground: boolean;
  dropWorker: boolean;
  traffic: number;
}

const SETTLE_ROUNDS = 200;

function cloned(message: unknown, transfer: Transferable[]): unknown {
  return structuredClone(message, { transfer: transfer as Transferable[] });
}

function wire(): Wire {
  let mainListener: ((event: { data: unknown }) => void) | null = null;
  let workerListener: ((event: { data: unknown }) => void) | null = null;
  let failure: ((reason: string) => void) | null = null;
  const toWorker: unknown[] = [];
  const toMain: unknown[] = [];
  const sent: LayoutRequest[] = [];
  const received: LayoutReply[] = [];
  const transferred: number[] = [];
  const state: Wire = {
    port: {
      postMessage: (message, transfer) => {
        const body = (message as { readonly body?: LayoutRequest }).body;
        if (body && !state.quiet) sent.push(structuredClone(body));
        state.traffic++;
        transferred.push(transfer.length);
        toWorker.push(cloned(message, transfer));
      },
      addEventListener: (_type, listener) => {
        mainListener = listener;
      },
      onFailure: (listener) => {
        failure = listener;
      },
      terminate: () => {
        state.terminated++;
      },
    },
    sent,
    received,
    transferred,
    session: null,
    terminated: 0,
    holdWorker: false,
    holdMain: false,
    holdHovers: false,
    quiet: false,
    hoverReplies: { sent: 0, detached: 0, copiedBytes: 0 },
    pauseBackground: false,
    dropWorker: false,
    traffic: 0,
    fail: (reason) => failure?.(reason),
    deliverToWorker: () => {
      while (toWorker.length > 0) {
        const data = toWorker.shift();
        if (!state.dropWorker) workerListener?.({ data });
      }
    },
    deliverToMain: () => {
      const kept: unknown[] = [];
      while (toMain.length > 0) {
        const data = toMain.shift();
        const body = (data as { readonly body?: LayoutReply }).body;
        if (state.holdHovers && body?.kind === "hovered") kept.push(data);
        else mainListener?.({ data });
      }
      toMain.push(...kept);
    },
    pump: () => {
      for (let round = 0; round < 50; round++) {
        const before = toWorker.length + toMain.length;
        if (!state.holdWorker) state.deliverToWorker();
        if (!state.holdMain) state.deliverToMain();
        if (before === 0 && toWorker.length + toMain.length === 0) return;
      }
    },
  };
  const far: RpcPort = {
    postMessage: (message, transfer) => {
      const body = (message as { readonly body?: LayoutReply }).body;
      if (body && !state.quiet) received.push(structuredClone(body));
      state.traffic++;
      const hovered = body?.kind === "hovered" ? body.words : null;
      const bytes = hovered ? hovered.byteLength : 0;
      toMain.push(cloned(message, transfer));
      if (hovered) {
        state.hoverReplies.sent++;
        if (hovered.byteLength === 0) state.hoverReplies.detached++;
        else state.hoverReplies.copiedBytes += bytes;
      }
    },
    addEventListener: (_type, listener) => {
      workerListener = listener;
    },
  };
  const host = new RpcEndpoint<LayoutReply, LayoutRequest | LayoutWorkerStart>(
    far,
    LAYOUT_RPC_PROTOCOL,
  );
  const reply = (answer: LayoutReply, transfer?: ArrayBuffer[]): void => {
    host.post(answer, transfer);
  };
  host.listen((request) => {
    if (request.kind === "start") {
      const session = new LayoutSession(layoutKernelOf(request.module), reply, () =>
        performance.now(),
      );
      session.deferBackground();
      session.transferBuffers();
      state.session = session;
      reply(session.ready);
      return;
    }
    try {
      state.session?.handle(request);
      const session = state.session;
      if (!state.pauseBackground) {
        for (let k = 0; k < 1000; k++) {
          if (!session?.busy) break;
          session.drive(performance.now() + 4);
        }
      }
    } catch (error) {
      reply({ kind: "failed", reason: error instanceof Error ? error.message : String(error) });
    }
  });
  return state;
}

function revived(_key: string, value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  const tagged = value as Readonly<Record<string, number[] | undefined>>;
  const f64 = tagged["__f64"];
  const u32 = tagged["__u32"];
  const i32 = tagged["__i32"];
  const f32 = tagged["__f32"];
  if (f64) return Float64Array.from(f64);
  if (u32) return Uint32Array.from(u32);
  if (i32) return Int32Array.from(i32);
  if (f32) return Float32Array.from(f32);
  return value;
}

export type EnvelopeRequest = Extract<LayoutRequest, { kind: "envelopes" }>;

export async function envelopeRequests(): Promise<EnvelopeRequest[]> {
  const text = await readFile(
    new URL("./envelope-requests.test-support.json", import.meta.url),
    "utf8",
  );
  return JSON.parse(text, revived) as EnvelopeRequest[];
}

export async function settle(wires: Wire[]): Promise<void> {
  for (let k = 0; k < 4; k++) {
    for (const one of wires) one.pump();
    await new Promise((resolve) => setImmediate(resolve));
  }
  for (let k = 0; k < SETTLE_ROUNDS; k++) {
    const before = wires.reduce((sum, one) => sum + one.traffic, 0);
    for (const one of wires) one.pump();
    await new Promise((resolve) => setImmediate(resolve));
    const after = wires.reduce((sum, one) => sum + one.traffic, 0);
    if (after === before) return;
  }
}

export async function editorOn(wires: Wire[], libraryRecords = false) {
  vi.stubGlobal("requestAnimationFrame", () => 1);
  const backend = new AimedBackend();
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      engine: await layoutEngine(),
      startLayoutWorker: () => {
        const next = wire();
        wires.push(next);
        return next.port;
      },
      layoutDrive: { until: () => undefined },
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  container.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const loader = container.get(PART_BUNDLE_LOADER);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(
      libraryRecords
        ? new InThreadModelImporter(loader, servedConnectors(loader))
        : new InThreadModelImporter(loader),
    );
  const editor = container.get(EDITOR);
  if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  const starting = editor.start(canvas, {
    api: "webgl2",
    pixelRatio: 1,
    look: NO_LOOK,
    tier: null,
  });
  const started = { done: false };
  void starting.then(() => {
    started.done = true;
  });
  while (!started.done) await settle(wires);
  await starting;
  return { editor, backend, container };
}

export async function holdingYard(wires: Wire[]) {
  const opened = await editorOn(wires);
  const importing = opened.editor.importModelFile({
    name: "my-wagon-in-a-crane-yard.ldr",
    bytes: new Uint8Array(await readFile(YARD)),
  });
  const imported = { done: false };
  void importing.then(() => {
    imported.done = true;
  });
  while (!imported.done) await settle(wires);
  expect(await importing).toBe(true);
  const item = opened.editor.snapshot().modelImport?.item;
  if (!item) throw new Error("the yard didn't import");
  const choosing = chosen(opened.editor, item);
  const picked = { done: false };
  void choosing.then(() => {
    picked.done = true;
  });
  while (!picked.done) await settle(wires);
  return { ...opened, item };
}

export function hoversIn(requests: ReadonlyArray<LayoutRequest>): number {
  let hovers = 0;
  for (const request of requests) {
    if (request.kind !== "batch") continue;
    const words = request.words;
    for (let at = 0; at < request.count;) {
      const asking = words[at] === LAYOUT_BATCH.ask;
      const head = asking ? 4 : 3;
      if (asking && words[at + 1] === LAYOUT_ASK.hover) hovers++;
      at += head + (words[at + head - 1] ?? 0);
    }
  }
  return hovers;
}
