import { appendFileSync } from "node:fs";
import { ASSET_FETCHER, PART_BUNDLE_LOADER } from "@brr/catalog";
import { INSTANCE_MATRIX_FLOATS, SCENE_BACKEND } from "@brr/render";
import { INDEXED_DB, WORLD_LOCKS } from "@brr/storage";
import { readZip } from "@brr/storage/zip";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { vi } from "vitest";
import { mainThreadModules } from "../../client.module.ts";
import {
  InThreadModelImporter,
  servedConnectors,
} from "../../import/in-thread-importer.test-support.ts";
import { DRIVEN_ELSEWHERE } from "../../layout/layout-link.ts";
import {
  layoutConfig,
  layoutEngine,
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../../layout/layout-module.test-support.ts";
import { EDITOR, HOLE_PINS, MODEL_IMPORTER } from "../../tokens.ts";
import type { EditorDump, EditorSnapshot, IEditor } from "../editor.ts";
import { meshesSettled } from "../mesh-progress.ts";
import {
  BundleDirectoryFetcher,
  HeadlessBackend,
  NDC_SPAN_LDU,
  NO_LOOK,
} from "../headless-editor.test-support.ts";

export const STUD = 20;
export const LICENSE = "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt";
const SETTLE_TIMEOUT_MS = Number(process.env["WALK_SETTLE_MS"] ?? 300_000);
const MANIFEST_FILE = "manifest.json";
const IMPORTS_FOLDER = "imports/";
const CREDITS_FILE = "CREDITS.txt";
const FIELDS_UNDO_LEAVES_ALONE = ["view", "activePlan"];
const NAME_FIELD = "name";
const MODELS_FIELD = "models";
const MATRIX_DIGITS = 3;

export type Ground = readonly [number, number];

export interface WalkStep {
  readonly op: string;
}

type CoreStep = { readonly op: "undo" } | { readonly op: "redo" } | { readonly op: "reopen" };

export interface WalkSession {
  readonly editor: IEditor;
  readonly backend: HeadlessBackend;
  readonly container: Container;
  readonly items: Map<string, string>;
  frame(): Promise<void>;
}

export interface StepNature {
  readonly opensWorld: "same" | "changed" | null;
  readonly changesLibrary: boolean;
}

export interface WalkFamily {
  readonly name: string;
  readonly weight: number;
  readonly offTheRecord?: ReadonlySet<string>;
  prepare(session: WalkSession): Promise<void>;
  next(session: WalkSession, random: () => number): WalkStep | null;
  apply(session: WalkSession, step: WalkStep): Promise<boolean>;
  live(session: WalkSession): unknown;
  kept?(session: WalkSession): unknown;
  settle?(session: WalkSession): Promise<void>;
  outsideHistory?(session: WalkSession): unknown;
  nature?(step: WalkStep, session: WalkSession): StepNature | null;
  broken?(session: WalkSession, layout: string): string | null | Promise<string | null>;
}

interface WalkFailure {
  readonly step: number;
  readonly did: WalkStep;
  readonly rule: string;
  readonly expected: string;
  readonly actual: string;
}

interface WalkResult {
  readonly steps: ReadonlyArray<WalkStep>;
  readonly failure: WalkFailure | null;
  readonly edits: Readonly<Record<string, number>>;
  readonly recorded: number;
  readonly undone: number;
  readonly redone: number;
  readonly reopened: number;
}

export function modelFile(name: string, lines: ReadonlyArray<string>): Uint8Array {
  return new TextEncoder().encode(
    [
      `0 ${name}, a builder's own model`,
      `0 Name: ${name}`,
      "0 Author: a builder",
      LICENSE,
      ...lines,
      "",
    ].join("\n"),
  );
}

export function snapshotWhen(
  editor: IEditor,
  ready: (snapshot: EditorSnapshot) => boolean,
): Promise<EditorSnapshot> {
  return new Promise((resolve, reject) => {
    const late = setTimeout(
      () => reject(new Error("the editor didn't settle in time")),
      SETTLE_TIMEOUT_MS,
    );
    const check = (): void => {
      const snapshot = editor.snapshot();
      if (!ready(snapshot)) return;
      clearTimeout(late);
      unsubscribe();
      resolve(snapshot);
    };
    const unsubscribe = editor.subscribe(check);
    check();
  });
}

interface LayoutWork {
  readonly layoutLink: { readonly waiting: boolean };
  readonly queuedEdits: ReadonlyArray<unknown>;
  readonly deferredWork: ReadonlyMap<string, unknown>;
  readonly facts: { readonly owes: boolean };
  readonly connectionsOwed: boolean;
}

const framesOf = new WeakMap<IEditor, () => Promise<void>>();

export async function layoutIdle(editor: IEditor): Promise<void> {
  const work = editor as unknown as LayoutWork;
  const until = performance.now() + SETTLE_TIMEOUT_MS;
  while (
    work.layoutLink.waiting ||
    work.queuedEdits.length > 0 ||
    work.deferredWork.size > 0 ||
    work.facts.owes ||
    work.connectionsOwed
  ) {
    if (performance.now() > until) {
      throw new Error(
        `the layout engine still owes: waiting ${work.layoutLink.waiting}, ${work.queuedEdits.length} edits, ${[...work.deferredWork.keys()].join("+")}, facts ${work.facts.owes}, connections ${work.connectionsOwed}`,
      );
    }
    await framesOf.get(editor)?.();
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
}

export async function settled(editor: IEditor): Promise<void> {
  await layoutIdle(editor);
  await snapshotWhen(
    editor,
    (snapshot) =>
      snapshot.queuedPlacement === null &&
      snapshot.pendingItem === null &&
      snapshot.studChecks === 0 &&
      snapshot.takingOut === null &&
      snapshot.track?.placingPiers !== true &&
      snapshot.opening === null &&
      snapshot.loadingLibrary === null &&
      snapshot.engine.layout.state !== "loading" &&
      snapshot.track?.unsupported !== null &&
      meshesSettled(snapshot.meshes),
  );
  await layoutIdle(editor);
}

export async function importedItem(
  session: WalkSession,
  name: string,
  bytes: Uint8Array,
): Promise<string> {
  const { editor } = session;
  if (!(await editor.importModelFile({ name, bytes }))) {
    throw new Error(`${name} wasn't imported: ${editor.snapshot().fileError}`);
  }
  await snapshotWhen(editor, (snapshot) => snapshot.studChecks === 0);
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error(`${name} didn't import`);
  session.items.set(name, item);
  editor.chooseItem(null);
  return item;
}

export function itemOf(session: WalkSession, name: string): string {
  const item = session.items.get(name);
  if (item === undefined) throw new Error(`${name} isn't in this walk's library`);
  return item;
}

export function copies(session: WalkSession, items: Iterable<string> = session.items.values()) {
  return session.editor
    .placedCopies(new Set(items))
    .toSorted((a, b) => (a.item < b.item ? -1 : a.item > b.item ? 1 : a.x - b.x || a.z - b.z));
}

export function byPlace(a: Ground, b: Ground): number {
  return a[0] - b[0] || a[1] - b[1];
}

export function railSpots(session: WalkSession): ReadonlyArray<Ground> {
  return session.editor
    .trackRoutes()
    .map(({ from, to }): Ground => [
      Math.round((from.xLdu + to.xLdu) / 2),
      Math.round((from.zLdu + to.zLdu) / 2),
    ])
    .toSorted(byPlace);
}

export function onScreen([x, z]: Ground): readonly [number, number] {
  return [x / NDC_SPAN_LDU, -z / NDC_SPAN_LDU];
}

export function aimed({ editor }: WalkSession, at: Ground): void {
  editor.pointerMove(...onScreen(at));
}

export interface Press {
  to(at: Ground): void;
  escape(): void;
  release(at: Ground): void;
}

export function pressed(session: WalkSession, at: Ground): Press {
  const { editor } = session;
  aimed(session, at);
  const from = onScreen(at);
  const deferred = editor.deferPointerGesture(...from);
  let kind: "click" | "tool" | "box" | "move" =
    deferred === null && editor.dragStart(...from) ? "tool" : "click";
  let moved = false;
  editor.holdPointer(true);
  return {
    to(next) {
      const crossing = !moved;
      moved = true;
      if (deferred !== null) {
        aimed(session, next);
        deferred.move(...onScreen(next), crossing, false);
        return;
      }
      if (crossing && kind === "click") kind = editor.selectDragStart(...from, false) ?? "click";
      aimed(session, next);
      if (kind === "tool") editor.dragMove(...onScreen(next));
      if (kind === "box" || kind === "move") editor.selectDragMove(...onScreen(next));
    },
    escape() {
      if (deferred === null) editor.cancelGesture();
      else deferred.escape(() => editor.cancelGesture());
    },
    release(last) {
      const up = onScreen(last);
      editor.holdPointer(false);
      if (deferred !== null) deferred.end(...up, 0, moved, false);
      else if (kind === "tool") editor.dragEnd(...up, 0);
      else if (kind === "box" || kind === "move") editor.selectDragEnd(...up, 0);
      else if (!moved) editor.click(...up, 0);
    },
  };
}

export function pressedAt(session: WalkSession, at: Ground): void {
  pressed(session, at).release(at);
}

export function dragged(session: WalkSession, from: Ground, to: Ground): void {
  const press = pressed(session, from);
  press.to(to);
  press.release(to);
}

export function boxSelected(session: WalkSession, from: Ground, to: Ground): void {
  session.editor.chooseItem(null);
  dragged(session, from, to);
}

async function walkLayout() {
  if (process.env["WALK_LAYOUT"] !== "worker") return layoutConfig();
  const loopback = loopbackLayout(layoutKernelOf, () => messageChannelPorts({ count: 0 }));
  return {
    engine: await layoutEngine(),
    startLayoutWorker: loopback.start,
    layoutDrive: DRIVEN_ELSEWHERE,
  };
}

async function startSession(
  factory: IDBFactory,
  items: Map<string, string> = new Map(),
): Promise<WalkSession> {
  const backend = new HeadlessBackend();
  const scheduled: FrameRequestCallback[] = [];
  vi.stubGlobal("requestAnimationFrame", (callback: FrameRequestCallback) => {
    scheduled.push(callback);
    return scheduled.length;
  });
  const frame = async (): Promise<void> => {
    const now = performance.now();
    for (const callback of scheduled.splice(0)) callback(now);
    await new Promise((resolve) => setTimeout(resolve, 0));
  };
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
      ...(await walkLayout()),
    }),
  );
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  container.rebind(SCENE_BACKEND).toConstantValue(backend);
  const loader = container.get(PART_BUNDLE_LOADER);
  container
    .rebind(MODEL_IMPORTER)
    .toConstantValue(new InThreadModelImporter(loader, servedConnectors(loader)));
  container.rebind(INDEXED_DB).toConstantValue(factory);
  container.rebind(WORLD_LOCKS).toConstantValue({
    hold: async () => ({
      exclusive: true,
      canHandOver: true,
      whenExclusive: Promise.resolve(),
      whenLost: new Promise<void>(() => undefined),
      handBack: () => undefined,
      release: () => undefined,
    }),
  });
  const editor = container.get(EDITOR);
  framesOf.set(editor, frame);
  watchHistory(editor);
  const canvas = {
    clientWidth: 640,
    clientHeight: 480,
    dataset: {},
  } as unknown as HTMLCanvasElement;
  await editor.start(canvas, { api: "webgl2", pixelRatio: 1, look: NO_LOOK, tier: null });
  await snapshotWhen(
    editor,
    (snapshot) =>
      snapshot.opening === null &&
      snapshot.loadingLibrary === null &&
      snapshot.engine.layout.state !== "loading",
  );
  await container.get(HOLE_PINS).start();
  return { editor, backend, container, items, frame };
}

export function sortedJson(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    if (inner === null || typeof inner !== "object" || Array.isArray(inner)) return inner;
    return Object.fromEntries(
      Object.entries(inner as Record<string, unknown>).toSorted(([a], [b]) => (a < b ? -1 : 1)),
    );
  });
}

interface SavedWorld {
  readonly layout: Record<string, string>;
  readonly outsideHistory: Record<string, unknown>;
}

export function broughtIn(session: WalkSession): ReadonlySet<string> {
  return new Set(session.items.values());
}

async function savedWorld(session: WalkSession): Promise<SavedWorld> {
  const exported = await session.editor.exportWorld();
  const own = new Set(Array.from(broughtIn(session), (item) => item.slice(item.indexOf(":") + 1)));
  const files = await readZip(exported.bytes);
  if (!files.ok) throw new Error("the exported world isn't a readable archive");
  const texts: Record<string, string> = {};
  const imports: string[] = [];
  const outsideHistory: Record<string, unknown> = {};
  const decoder = new TextDecoder();
  for (const [path, bytes] of files.value) {
    if (path === CREDITS_FILE) continue;
    if (path.startsWith(IMPORTS_FOLDER)) {
      if (own.has(path.split("/")[1] ?? "")) imports.push(path);
      continue;
    }
    const text = decoder.decode(bytes);
    if (path !== MANIFEST_FILE) {
      texts[path] = text;
      continue;
    }
    const manifest = JSON.parse(text) as Record<string, unknown>;
    for (const field of FIELDS_UNDO_LEAVES_ALONE) delete manifest[field];
    outsideHistory[NAME_FIELD] = manifest[NAME_FIELD];
    const models = manifest[MODELS_FIELD];
    outsideHistory[MODELS_FIELD] = Array.isArray(models)
      ? models.filter((model) => own.has(String(model)))
      : models;
    delete manifest[NAME_FIELD];
    delete manifest[MODELS_FIELD];
    texts[path] = sortedJson(manifest);
  }
  outsideHistory["imports"] = imports.toSorted();
  return { layout: texts, outsideHistory };
}

function drawn(backend: HeadlessBackend): ReadonlyArray<string> {
  const rows: string[] = [];
  for (const [key, chunk] of backend.chunks) {
    for (let instance = 0; instance < chunk.count; instance++) {
      const part = backend.partIds[chunk.partIndex[instance] ?? -1] ?? "?";
      const from = instance * INSTANCE_MATRIX_FLOATS;
      const matrix = Array.from(chunk.matrices.subarray(from, from + INSTANCE_MATRIX_FLOATS), (m) =>
        m.toFixed(MATRIX_DIGITS),
      ).join(",");
      rows.push(`${key} ${part} ${chunk.colorIndex[instance]} ${matrix}`);
    }
  }
  return rows.toSorted();
}

const PLACEMENT_CELL_INTS = 2;
const MISMATCHED_CELLS_AT = 1;

function roadsOf(dump: EditorDump) {
  const { roads } = dump;
  const names = dump.roadPlacements.map(
    (road) => `${road.item} ${road.x} ${road.z} ${road.yPlates} ${road.rot}`,
  );
  const named = (rank: number): string => names[rank] ?? `no road ${rank}`;
  return {
    placements: names
      .map(
        (name, rank) =>
          `${name}: ${roads.placementCells[rank * PLACEMENT_CELL_INTS + MISMATCHED_CELLS_AT]} mismatched`,
      )
      .toSorted(),
    joinedCells: roads.joinedCells,
    openCells: roads.openCells,
    flushCells: roads.flushCells,
    mismatchedCells: roads.mismatchedCells,
    overlaps: roads.overlaps
      .map(([a, b]) => [named(a), named(b)].toSorted().join(" + "))
      .toSorted(),
    segments: roads.segments
      .map((segment, index) =>
        sortedJson({
          ...segment,
          placement: named(segment.placement),
          ended: roads.endedSegments[index],
        }),
      )
      .toSorted(),
    crossings: dump.crossings
      .map((crossing) => sortedJson({ ...crossing, roads: crossing.roads.map(named).toSorted() }))
      .toSorted(),
  };
}

function liveLayout(session: WalkSession, families: ReadonlyArray<WalkFamily>) {
  const { editor, backend } = session;
  const dump = editor.dump();
  const { refs, placements } = dump;
  const snapshot = editor.snapshot();
  const rows = Array.from(placements.refId, (ref, i) =>
    [
      refs[ref],
      placements.x[i],
      placements.z[i],
      placements.yPlates[i],
      placements.rot[i],
      placements.layer[i],
      placements.group[i] ?? "loose",
    ].join(" "),
  ).toSorted();
  return {
    rows,
    count: snapshot.placements,
    laidTrack: dump.laidTrack,
    groups: dump.groups,
    trackEnds: dump.trackEnds,
    roads: roadsOf(dump),
    studs: dump.studs,
    track: snapshot.track
      ? {
          openEnds: snapshot.track.openEnds,
          joins: snapshot.track.joins,
          coincidentEndIssues: snapshot.track.coincidentEndIssues,
        }
      : null,
    trains: snapshot.trains.map((train) => [train.item, train.onRails]),
    allowThirdParty: snapshot.allowThirdParty,
    drawn: drawn(backend),
    vehicles: [...backend.vehicles.values()]
      .map((pose) => pose.map(poseDigits).join(","))
      .toSorted(),
    families: Object.fromEntries(families.map((family) => [family.name, family.live(session)])),
  };
}

function poseDigits(value: number): string {
  const digits = value.toFixed(MATRIX_DIGITS);
  return digits === (-Math.PI).toFixed(MATRIX_DIGITS) ? Math.PI.toFixed(MATRIX_DIGITS) : digits;
}

interface Seen {
  readonly layout: string;
  readonly outsideHistory: string;
}

function keptOf(session: WalkSession, families: ReadonlyArray<WalkFamily>): string {
  return sortedJson(
    Object.fromEntries(families.map((family) => [family.name, family.kept?.(session) ?? null])),
  );
}

const FRAMES_AT_LEAST = 2;
const TRAIN_CHECK_TIMEOUT_MS = 600_000;

async function framesRun(session: WalkSession): Promise<void> {
  const until = performance.now() + TRAIN_CHECK_TIMEOUT_MS;
  for (let frame = 1; performance.now() < until; frame++) {
    await session.frame();
    const checking = session.editor.snapshot().trainClearance.checking;
    if (frame >= FRAMES_AT_LEAST && !checking) return;
  }
  throw new Error("the trains were still being checked against the models after ten minutes");
}

async function seenIn(session: WalkSession, families: ReadonlyArray<WalkFamily>): Promise<Seen> {
  await framesRun(session);
  for (const family of families) await family.settle?.(session);
  await layoutIdle(session.editor);
  const saved = await savedWorld(session);
  return {
    layout: sortedJson({ saved: saved.layout, live: liveLayout(session, families) }),
    outsideHistory: sortedJson({
      saved: saved.outsideHistory,
      families: Object.fromEntries(
        families.map((family) => [family.name, family.outsideHistory?.(session) ?? null]),
      ),
    }),
  };
}

function seededRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 2 ** 32;
  };
}

export function pick<T>(choices: ReadonlyArray<T>, random: () => number): T {
  const choice = choices[Math.floor(random() * choices.length)];
  if (choice === undefined) throw new Error("nothing to pick from");
  return choice;
}

export function below(random: () => number, limit: number): number {
  return Math.floor(random() * limit);
}

const FIELD_STUDS = 96;

export function spot(random: () => number, gridStuds = 8): Ground {
  const cells = FIELD_STUDS / gridStuds;
  const cell = (): number => (below(random, cells) - cells / 2) * gridStuds * STUD;
  return [cell(), cell()];
}

function depths(editor: IEditor): readonly [number, number] {
  const { undoDepth, redoDepth } = editor.snapshot().history;
  return [undoDepth, redoDepth];
}

const HISTORY_WAIT_MS = 5_000;

const restoring = new WeakMap<IEditor, Set<Promise<unknown>>>();

function watchHistory(editor: IEditor): void {
  const { session } = editor as any;
  const running = new Set<Promise<unknown>>();
  const restore = session.restoreUndoHistory.bind(session);
  session.restoreUndoHistory = (id: string) => {
    const done = restore(id).finally(() => running.delete(done));
    running.add(done);
    return done;
  };
  restoring.set(editor, running);
}

async function historySettled(editor: IEditor): Promise<void> {
  for (let quiet = 0; quiet < 3; quiet++) {
    const running = restoring.get(editor);
    if (running && running.size > 0) quiet = 0;
    await Promise.all(running ?? []);
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

async function historyRestored(
  editor: IEditor,
  expected: boolean,
): Promise<readonly [number, number]> {
  const until = performance.now() + (expected ? HISTORY_WAIT_MS : 0);
  while (performance.now() < until) {
    const [undo, redo] = depths(editor);
    if (undo + redo > 0) break;
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
  await historySettled(editor);
  await settled(editor);
  return depths(editor);
}

const HISTORY_RULE = "saving and reopening keeps undo and redo";
const THROWS_RULE = "an action never throws";
const REOPEN_RULE = "saving and reopening changes nothing";
const KEPT_RULE = "saving and reopening keeps what undo leaves alone";
const OUTSIDE_RULE = "only a library or file action changes what undo doesn't hold";
const EDIT_NATURE: StepNature = { opensWorld: null, changesLibrary: false };

function isCoreStep(step: WalkStep): step is CoreStep {
  return step.op === "undo" || step.op === "redo" || step.op === "reopen";
}

class Walk {
  private layouts: Array<string | null> = [];
  private outsideHistory = "";
  private undoDepth = 0;
  recorded = 0;
  readonly edits: Record<string, number> = {};
  undone = 0;
  redone = 0;
  reopened = 0;

  private constructor(
    private readonly factory: IDBFactory,
    private session: WalkSession,
    private readonly families: ReadonlyArray<WalkFamily>,
  ) {}

  static async start(families: ReadonlyArray<WalkFamily>): Promise<Walk> {
    const factory = new IDBFactory();
    const session = await startSession(factory);
    for (const family of families) await family.prepare(session);
    session.editor.chooseItem(null);
    await settled(session.editor);
    const walk = new Walk(factory, session, families);
    const seen = await seenIn(session, families);
    walk.layouts = [seen.layout];
    walk.outsideHistory = seen.outsideHistory;
    return walk;
  }

  get current(): WalkSession {
    return this.session;
  }

  get undoable(): number {
    return this.undoDepth;
  }

  get redoable(): number {
    return this.layouts.length - 1 - this.undoDepth;
  }

  private async applied(step: WalkStep): Promise<void> {
    const stepLog = process.env["WALK_STEPLOG"];
    if (stepLog) appendFileSync(stepLog, `${JSON.stringify(step)}\n`);
    if (isCoreStep(step)) {
      if (step.op === "undo") this.session.editor.undo(0);
      if (step.op === "redo") this.session.editor.redo(0);
      return;
    }
    for (const family of this.families) {
      if (await family.apply(this.session, step)) return;
    }
    throw new Error(`no family takes the step ${JSON.stringify(step)}`);
  }

  private remembered(after: string): string {
    const known = this.layouts[this.undoDepth];
    if (known !== null) return known ?? "";
    this.layouts[this.undoDepth] = after;
    return after;
  }

  private async reopen(): Promise<Seen> {
    const reopened = await startSession(this.factory, this.session.items);
    await settled(reopened.editor);
    this.session = reopened;
    this.reopened += 1;
    return seenIn(reopened, this.families);
  }

  private natureOf(step: WalkStep): StepNature {
    for (const family of this.families) {
      const nature = family.nature?.(step, this.session) ?? null;
      if (nature !== null) return nature;
    }
    return EDIT_NATURE;
  }

  async take(step: WalkStep, index: number): Promise<WalkFailure | null> {
    let failure: WalkFailure | null;
    try {
      failure = await this.taken(step, index);
    } catch (error) {
      const actual =
        error instanceof Error
          ? process.env["WALK_STACK"]
            ? String(error.stack)
            : error.message
          : String(error);
      failure = { step: index, did: step, rule: THROWS_RULE, expected: "no error", actual };
    }
    if (failure) return failure;
    const layout = this.layouts[this.undoDepth] ?? "";
    for (const family of this.families) {
      const actual = (await family.broken?.(this.session, layout)) ?? null;
      if (actual !== null) {
        return { step: index, did: step, rule: `${family.name} agree`, expected: "", actual };
      }
    }
    return null;
  }

  private async taken(step: WalkStep, index: number): Promise<WalkFailure | null> {
    const fail = (rule: string, expected: string, actual: string): WalkFailure => ({
      step: index,
      did: step,
      rule,
      expected,
      actual,
    });
    const before = this.layouts[this.undoDepth] ?? null;
    if (before === null) throw new Error("the walk lost its place in the history");
    const outsideBefore = this.outsideHistory;
    if (step.op === "reopen") {
      const kept = keptOf(this.session, this.families);
      const [undo, redo] = depths(this.session.editor);
      const reopened = await this.reopen();
      const keptAfter = keptOf(this.session, this.families);
      const [undoKept, redoKept] = await historyRestored(this.session.editor, undo + redo > 0);
      this.outsideHistory = reopened.outsideHistory;
      if (undoKept !== undo || redoKept !== redo) {
        return fail(
          HISTORY_RULE,
          `${undo} undo, ${redo} redo`,
          `${undoKept} undo, ${redoKept} redo`,
        );
      }
      if (undo + redo === 0) {
        this.layouts = [reopened.layout];
        this.undoDepth = 0;
      }
      if (reopened.layout !== before) return fail(REOPEN_RULE, before, reopened.layout);
      if (keptAfter !== kept) return fail(KEPT_RULE, kept, keptAfter);
      return reopened.outsideHistory === outsideBefore
        ? null
        : fail(REOPEN_RULE, outsideBefore, reopened.outsideHistory);
    }
    const [undoBefore, redoBefore] = depths(this.session.editor);
    await this.applied(step);
    if (process.env["WALK_SHIFT"]) this.session.backend.aim(400, 240);
    await settled(this.session.editor);
    await historySettled(this.session.editor);
    if (process.env["WALK_SHIFT"]) this.session.backend.aim(0, 0);
    const [undoAfter, redoAfter] = depths(this.session.editor);
    const seen = await seenIn(this.session, this.families);
    const after = seen.layout;
    traced(this.session, step, JSON.parse(after));
    const nature = isCoreStep(step) ? EDIT_NATURE : this.natureOf(step);
    this.outsideHistory = seen.outsideHistory;
    if (!nature.changesLibrary && seen.outsideHistory !== outsideBefore) {
      return fail(OUTSIDE_RULE, outsideBefore, seen.outsideHistory);
    }
    if (nature.opensWorld !== null) {
      const [undo, redo] = depths(this.session.editor);
      this.layouts = Array.from({ length: undo + redo + 1 }, () => null);
      this.layouts[undo] = after;
      this.undoDepth = undo;
      return nature.opensWorld === "changed" || after === before
        ? null
        : fail("opening a world loses nothing", before, after);
    }
    if (step.op === "undo" && undoAfter === undoBefore - 1 && redoAfter === redoBefore + 1) {
      this.undoDepth -= 1;
      this.undone += 1;
      const earlier = this.remembered(after);
      return after === earlier ? null : fail("undo gives back the earlier layout", earlier, after);
    }
    if (step.op === "redo" && redoAfter === redoBefore - 1 && undoAfter === undoBefore + 1) {
      this.undoDepth += 1;
      this.redone += 1;
      const later = this.remembered(after);
      return after === later ? null : fail("redo gives back the later layout", later, after);
    }
    if (
      (step.op === "undo" && undoBefore + undoAfter > 0) ||
      (step.op === "redo" && redoBefore + redoAfter > 0)
    ) {
      return fail(
        "undo and redo move one step",
        `one step from ${undoBefore} undo, ${redoBefore} redo`,
        `${undoAfter} undo, ${redoAfter} redo`,
      );
    }
    const offTheRecord = this.families.some((family) => family.offTheRecord?.has(step.op));
    if (offTheRecord) this.layouts.fill(null);
    if (undoAfter === undoBefore && redoAfter === redoBefore) {
      if (offTheRecord) this.layouts[this.undoDepth] = after;
      return after === before || offTheRecord
        ? null
        : fail("an action that records no undo step changes nothing", before, after);
    }
    if (undoAfter !== undoBefore + 1 || redoAfter !== 0) {
      return fail(
        "an edit records one undo step and clears redo",
        `${undoBefore + 1} undo, 0 redo`,
        `${undoAfter} undo, ${redoAfter} redo`,
      );
    }
    this.layouts.length = this.undoDepth + 1;
    this.layouts.push(after);
    this.undoDepth += 1;
    this.recorded += 1;
    const label = `${step.op}: ${this.session.editor.snapshot().history.undo ?? "?"}`;
    this.edits[label] = (this.edits[label] ?? 0) + 1;
    return null;
  }

  private async walked(
    step: CoreStep,
    index: number,
    left: () => number,
  ): Promise<WalkFailure | null> {
    while (left() > 0) {
      const failure = await this.take(step, index);
      if (failure) return failure;
    }
    return null;
  }

  async finish(index: number): Promise<WalkFailure | null> {
    return (
      (await this.walked({ op: "undo" }, index, () => this.undoable)) ??
      (await this.walked({ op: "redo" }, index, () => this.redoable)) ??
      (await this.take({ op: "reopen" }, index))
    );
  }

  result(steps: ReadonlyArray<WalkStep>, failure: WalkFailure | null): WalkResult {
    return {
      steps,
      failure,
      edits: this.edits,
      recorded: this.recorded,
      undone: this.undone,
      redone: this.redone,
      reopened: this.reopened,
    };
  }
}

const UNDO_SHARE = 0.14;
const REDO_SHARE = 0.1;
const REOPEN_SHARE = 0.008;
const BURST_SHARE = 0.03;
const LONGEST_BURST = 12;

function familyStep(
  families: ReadonlyArray<WalkFamily>,
  session: WalkSession,
  random: () => number,
): WalkStep {
  const total = families.reduce((sum, family) => sum + family.weight, 0);
  for (let attempt = 0; attempt < 4 * families.length; attempt++) {
    let roll = random() * total;
    const family = families.find((candidate) => {
      roll -= candidate.weight;
      return roll < 0;
    });
    const step = family?.next(session, random) ?? null;
    if (step !== null) return step;
  }
  return { op: "undo" };
}

export async function randomWalk(
  families: ReadonlyArray<WalkFamily>,
  seed: number,
  length: number,
): Promise<WalkResult> {
  const walk = await Walk.start(families);
  const random = seededRandom(seed);
  const steps: WalkStep[] = [];
  const queued: WalkStep[] = [];
  for (let index = 0; index < length; index++) {
    const roll = random();
    let step = queued.shift();
    if (step === undefined) {
      if (roll < BURST_SHARE) {
        const back = 1 + below(random, Math.min(LONGEST_BURST, Math.max(1, walk.undoable)));
        const forth = below(random, back + 1);
        for (let i = 1; i < back; i++) queued.push({ op: "undo" });
        for (let i = 0; i < forth; i++) queued.push({ op: "redo" });
        step = { op: "undo" };
      } else if (roll < BURST_SHARE + UNDO_SHARE) step = { op: "undo" };
      else if (roll < BURST_SHARE + UNDO_SHARE + REDO_SHARE) step = { op: "redo" };
      else if (roll < BURST_SHARE + UNDO_SHARE + REDO_SHARE + REOPEN_SHARE) step = { op: "reopen" };
      else step = familyStep(families, walk.current, random);
    }
    steps.push(step);
    const failure = await walk.take(step, index);
    if (failure) return walk.result(steps, failure);
  }
  return walk.result(steps, await walk.finish(length));
}

export async function replayWalk(
  families: ReadonlyArray<WalkFamily>,
  steps: ReadonlyArray<WalkStep>,
): Promise<WalkResult> {
  const walk = await Walk.start(families);
  for (const [index, step] of steps.entries()) {
    const failure = await walk.take(step, index);
    if (failure) return walk.result(steps, failure);
  }
  return walk.result(steps, await walk.finish(steps.length));
}

export async function shrunkWalk(
  families: ReadonlyArray<WalkFamily>,
  steps: ReadonlyArray<WalkStep>,
  rule: string,
): Promise<ReadonlyArray<WalkStep>> {
  let kept = [...steps];
  const fails = async (candidate: ReadonlyArray<WalkStep>): Promise<boolean> =>
    (await replayWalk(families, candidate)).failure?.rule === rule;
  for (let size = Math.ceil(kept.length / 2); size >= 1; size = Math.floor(size / 2)) {
    for (let from = 0; from < kept.length;) {
      const candidate = [...kept.slice(0, from), ...kept.slice(from + size)];
      if (await fails(candidate)) kept = candidate;
      else from += size;
    }
  }
  return kept;
}

function flattened(text: string): Map<string, string> {
  const rows = new Map<string, string>();
  const visit = (value: unknown, path: string): void => {
    if (typeof value === "string" && (value.startsWith("{") || value.startsWith("["))) {
      try {
        visit(JSON.parse(value), path);
        return;
      } catch {
        rows.set(path, value);
        return;
      }
    }
    if (value === null || typeof value !== "object") {
      rows.set(path, JSON.stringify(value));
      return;
    }
    for (const [key, inner] of Object.entries(value)) visit(inner, `${path}/${key}`);
  };
  visit(JSON.parse(text), "");
  return rows;
}

const DIFFERENCES_SHOWN = 40;

export function differences(expected: string, actual: string): string {
  let before: Map<string, string>;
  let after: Map<string, string>;
  try {
    before = flattened(expected);
    after = flattened(actual);
  } catch {
    return `expected ${expected}, got ${actual}`;
  }
  const lines: string[] = [];
  for (const [path, value] of before) {
    const now = after.get(path);
    if (now !== value) lines.push(`${path}: expected ${value}, got ${now ?? "nothing"}`);
  }
  for (const [path, value] of after) {
    if (!before.has(path)) lines.push(`${path}: expected nothing, got ${value}`);
  }
  const shown = lines.slice(0, DIFFERENCES_SHOWN);
  if (lines.length > shown.length) shown.push(`… and ${lines.length - shown.length} more`);
  return shown.join("\n");
}

const OFF_SCREEN = new Set([
  "engine", "loadMs", "startNotice", "backend", "catalog", "catalogSkipped", "lastLatency", "latencies",
  "joinSerial", "holdSerial", "studs", "farTier", "farTierError", "meshes", "credits", "thirdPartyVendors",
  "thirdPartyCatalog", "bundleVersion", "importReports", "trackTools", "trackBrushes", "trackNotDrawable",
  "history", "studChecks", "unloaded", "trainClearance",
]);

function plain(value: unknown, depth: number): unknown {
  if (typeof value === "bigint") return String(value);
  if (typeof value === "number") return Math.round(value * 100) / 100;
  if (Array.isArray(value)) return depth > 6 ? value.length : value.slice(0, 40).map((v) => plain(v, depth + 1));
  if (value === null || typeof value !== "object") return typeof value === "function" ? "fn" : value;
  if (value instanceof Map) return plain([...value], depth);
  if (Object.getPrototypeOf(value) !== Object.prototype || depth > 6) return "obj";
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !/version|revision|solveMs|serial|timeMs|updatedAt|savedAt/i.test(key))
      .map(([key, v]) => [key, plain(v, depth + 1)]),
  );
}

export function traced({ editor }: WalkSession, step: WalkStep, after: unknown = null): void {
  const file = process.env["WALK_TRACE"];
  if (file) {
    const { undo, redo, undoDepth, redoDepth } = editor.snapshot().history as any;
    appendFileSync(file, `${JSON.stringify({ step, after: after ?? { undo, redo, undoDepth, redoDepth }, screen: onScreenNow(editor) })}\n`);
  }
}

function onScreenNow(editor: { snapshot(): object }): unknown {
  return plain(
    Object.fromEntries(Object.entries(editor.snapshot()).filter(([key]) => !OFF_SCREEN.has(key))),
    0,
  );
}
