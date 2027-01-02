import type { LduRect } from "@brr/domain";
import { INDEXED_DB } from "@brr/storage";
import { IDBFactory } from "fake-indexeddb";
import type { Container } from "inversify";
import { vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_PENDING } from "../layout/layout-link.ts";
import type { IEditorCamera } from "../camera/editor-camera.ts";
import type { IInputController, KeyRoute } from "../input/input-controller.ts";
import type { ILayerService } from "../layers/layer-service.ts";
import type { IPlanService } from "../plan/plan-service.ts";
import type { ITrainPlay } from "../play/train-play.ts";
import {
  EDITOR_CAMERA,
  HOTBAR,
  INPUT_CONTROLLER,
  LAYER_SERVICE,
  LAYOUT_DRIVE,
  LAYOUT_WORKER,
  PALETTE_DRAG,
  PLAN_SERVICE,
  SIM_WORKER_FACTORY,
  TRAIN_PLAY,
  WORLD_SESSION,
} from "../tokens.ts";
import { importUsersBricks, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor, type PlacementCommand } from "./editor.ts";

const NDC_SPAN_LDU = 4000;
const RAY_HEIGHT_LDU = 10_000;
const SETTLE_LIMIT_MS = 30_000;
const QUIET_TURNS = 5;
const QUARTER_TURNS = 4;
const NUDGE_LDU = 20;

function waitForLayout(): never {
  throw LAYOUT_PENDING;
}

export type Step =
  | { readonly kind: "click" | "point"; readonly x: number; readonly z: number }
  | { readonly kind: "view"; readonly x: number; readonly z: number; readonly zoom: number }
  | { readonly kind: "turn"; readonly direction: 1 | -1 }
  | { readonly kind: "pick"; readonly part: number }
  | {
      readonly kind: "drag";
      readonly x: number;
      readonly z: number;
      readonly toX: number;
      readonly toZ: number;
      readonly turned: boolean;
    }
  | {
      readonly kind:
        | "mode"
        | "escape"
        | "undo"
        | "redo"
        | "show"
        | "delete"
        | "select all"
        | "select next"
        | "nudge"
        | "copy"
        | "paste"
        | "group"
        | "fill tables"
        | "grid"
        | "place more";
    };

export interface Parts {
  readonly bricks: ReadonlyArray<ReadonlyArray<string>>;
  readonly items?: ReadonlyArray<string>;
  readonly placed?: ReadonlyArray<string>;
  readonly table?: LduRect;
  readonly kit?: ReadonlyArray<string>;
  readonly stored?: boolean;
}

interface LoadedTables {
  loaded(part: { readonly id: string }): unknown;
  load(part: { readonly id: string }): Promise<unknown>;
}

export class Builder {
  private readonly view = { x: 0, z: 0, zoom: 1 };
  private readonly answers: Array<() => void> = [];
  private readonly loads: Array<() => void> = [];
  private readonly frames: FrameRequestCallback[] = [];
  private readonly notLoaded = new Set<string>();
  private readonly items: string[] = [];
  private placedItem: string | null = null;
  private kit: string | null = null;
  private holding = false;
  private started: Editor | null = null;
  private bound: Container | null = null;
  private focusOwed: (() => void) | null = null;

  static async start(parts: Parts): Promise<Builder> {
    const builder = new Builder(parts);
    await builder.open();
    return builder;
  }

  private constructor(private readonly parts: Parts) {}

  get editor(): Editor {
    if (this.started === null) throw new Error("the editor hasn't started");
    return this.started;
  }

  private get container(): Container {
    if (this.bound === null) throw new Error("the editor hasn't started");
    return this.bound;
  }

  private get input(): IInputController {
    return this.container.get(INPUT_CONTROLLER);
  }

  get camera(): IEditorCamera {
    return this.container.get(EDITOR_CAMERA);
  }

  get play(): ITrainPlay {
    return this.container.get(TRAIN_PLAY);
  }

  get layers(): ILayerService {
    return this.container.get(LAYER_SERVICE);
  }

  get plan(): IPlanService {
    return this.container.get(PLAN_SERVICE);
  }

  holdTurnedCopies(): () => void {
    const session = this.container.get(WORLD_SESSION);
    const add = session.addTurnedFrameVariant.bind(session);
    const ready = Promise.withResolvers<void>();
    vi.spyOn(session, "addTurnedFrameVariant").mockImplementation(async (...asked) => {
      await ready.promise;
      return add(...asked);
    });
    return () => ready.resolve();
  }

  lateReplay(): () => void {
    const { editor } = this;
    const waiting = editor["queuedClick"];
    if (waiting === null) throw new Error("no click waits");
    return () => editor["replayQueued"](waiting);
  }

  item(part: number): string {
    const item = this.items[part];
    if (item === undefined) throw new Error(`the builder has no part ${part}`);
    return item;
  }

  dragIn(part: number, x: number, z: number): void {
    this.dragOut(part)([x, z]);
  }

  dragOut(part: number): (to?: readonly [number, number]) => void {
    const drag = this.container.get(PALETTE_DRAG);
    drag.start(this.item(part));
    return (to) => {
      if (to !== undefined) drag.drop(...this.ndcOf(...to), 0);
      drag.end();
    };
  }

  dragInLoading(bricks: ReadonlyArray<string>, x: number, z: number): () => Promise<void> {
    const session = this.container.get(WORLD_SESSION);
    const add = session.addModelFile.bind(session);
    const loaded = Promise.withResolvers<void>();
    const spy = vi.spyOn(session, "addModelFile").mockImplementationOnce(async (...asked) => {
      await loaded.promise;
      return add(...asked);
    });
    const drag = this.container.get(PALETTE_DRAG);
    let picked: Promise<string | null> = Promise.resolve(null);
    drag.startPick(() => {
      picked = this.editor
        .pickLibraryModel({
          name: "loaded.ldr",
          bytes: new TextEncoder().encode(`${bricks.join("\n")}\n`),
        })
        .then((outcome) => {
          if (outcome.kind !== "added") return null;
          this.items.push(outcome.item);
          return outcome.item;
        });
      return picked;
    });
    drag.drop(...this.ndcOf(x, z), 0);
    drag.end();
    return async () => {
      loaded.resolve();
      await picked;
      spy.mockRestore();
      await this.settled();
    };
  }

  useKeyboard(): void {
    this.input.setShell({
      runShellCommand: () => undefined,
      savePicture: () => undefined,
      overlayOpen: () => false,
      devCommands: () => false,
      closeOverlay: () => undefined,
      focusLayout: (focused) => {
        this.focusOwed = focused ?? null;
      },
    });
  }

  async fillHotbar(): Promise<void> {
    for (const part of this.items.keys()) {
      this.act({ kind: "pick", part });
      await this.settled();
      this.act({ kind: "click", x: 800 * part, z: 1200 });
      await this.settled();
    }
    await this.clear();
  }

  keyboardPick(part: number): void {
    this.input.noteKeyboardActivation();
    this.editor.chooseItem(this.item(part));
    this.input.forgetKeyboardActivation();
  }

  hotbar(part: number): void {
    const item = this.item(part);
    const slot = this.container
      .get(HOTBAR)
      .snapshot()
      .slots.findIndex((each) => each.item === item);
    if (slot < 0) throw new Error(`part ${part} isn't on the hotbar`);
    this.key(String(slot + 1));
  }

  key(key: string, ctrlKey = false, shiftKey = false): KeyRoute {
    return this.input.keyDown({
      key,
      ctrlKey,
      metaKey: false,
      shiftKey,
      altKey: false,
      repeat: false,
      composing: false,
      timeStampMs: 0,
      focus: { kind: "layout" },
    });
  }

  private async open(): Promise<void> {
    const worker = loopbackLayout(layoutKernelOf, () => {
      const [main, far] = messageChannelPorts({ count: 0 });
      return [
        {
          postMessage: (message, transfer) => main.postMessage(message, transfer),
          addEventListener: (type, listener) =>
            main.addEventListener(type, (event) => {
              if (this.holding) this.answers.push(() => listener(event));
              else listener(event);
            }),
        },
        far,
      ];
    });
    const { container, editor, backend } = await startAimedEditor((bound: Container) => {
      vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
        this.frames.push(frame),
      );
      if (this.parts.stored) bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
      bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
      bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
      bound.rebind(SIM_WORKER_FACTORY).toConstantValue(() => new MessageChannel().port1);
    });
    if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
    this.started = editor;
    this.bound = container;
    if (this.parts.table) container.get(PLAN_SERVICE).drawTable(this.parts.table);
    const { view } = this;
    Object.assign(backend, {
      projectToNdc(x: number, _y: number, z: number, out: Float64Array, at: number): void {
        out[at] = (x - view.x) / (NDC_SPAN_LDU * view.zoom);
        out[at + 1] = (view.z - z) / (NDC_SPAN_LDU * view.zoom);
        out[at + 2] = 1;
      },
      rayThroughNdc(ndc: Float64Array, out: Float64Array): void {
        out[0] = view.x + (ndc[0] ?? 0) * NDC_SPAN_LDU * view.zoom;
        out[1] = RAY_HEIGHT_LDU;
        out[2] = view.z - (ndc[1] ?? 0) * NDC_SPAN_LDU * view.zoom;
        out[3] = 0;
        out[4] = -1;
        out[5] = 0;
      },
    });
    for (const [k, bricks] of this.parts.bricks.entries())
      this.items.push(await importUsersBricks(editor, `mine-${k}.ldr`, bricks));
    this.items.push(...(this.parts.items ?? []));
    if (this.parts.kit) this.items.push(await this.pieceOfKit(this.parts.kit));
    if (this.parts.placed)
      this.placedItem = await importUsersBricks(editor, "placed.ldr", this.parts.placed);
    this.loadLate();
    await this.settled();
    await this.placeFirst();
  }

  private async pieceOfKit(piece: ReadonlyArray<string>): Promise<string> {
    const kit = await importUsersBricks(this.editor, "kit.ldr", [
      "1 16 0 0 0 1 0 0 0 1 0 0 0 1 piece.ldr",
      "1 4 0 0 200 1 0 0 0 1 0 0 0 1 3001.dat",
      "0 FILE piece.ldr",
      ...piece,
    ]);
    this.kit = kit;
    const picked = await this.editor.pickSetPiece(kit, "piece.ldr");
    if (picked.kind !== "added") throw new Error("the kit has no such piece");
    return picked.item;
  }

  pickWhileItLoads(): () => Promise<void> {
    return this.whileKitLoads((pick) => {
      void pick();
    });
  }

  dragInWhileItLoads(x: number, z: number): () => Promise<void> {
    const drag = this.container.get(PALETTE_DRAG);
    return this.whileKitLoads((pick) => {
      drag.startPick(pick);
      drag.drop(...this.ndcOf(x, z), 0);
      drag.end();
    });
  }

  private whileKitLoads(start: (pick: () => Promise<string | null>) => void): () => Promise<void> {
    const { editor, kit } = this;
    if (kit === null) throw new Error("the builder has no kit");
    const loaded = Promise.withResolvers<void>();
    const load = editor["wholeFileOf"].bind(editor);
    editor["wholeFileOf"] = async (...asked) => {
      await loaded.promise;
      return load(...asked);
    };
    let picked: Promise<unknown> = Promise.resolve();
    start(async () => {
      const pick = editor.pickSetPiece(kit, "piece.ldr");
      picked = pick;
      const outcome = await pick;
      return outcome.kind === "added" ? outcome.item : null;
    });
    return async () => {
      loaded.resolve();
      await picked;
      editor["wholeFileOf"] = load;
      await (this.holding ? this.pump() : this.settled());
    };
  }

  private loadLate(): void {
    const tables: LoadedTables = this.editor["connectorTables"];
    const loaded = tables.loaded.bind(tables);
    const load = tables.load.bind(tables);
    tables.loaded = (part) => (this.notLoaded.has(part.id) ? null : loaded(part));
    tables.load = async (part) => {
      if (this.notLoaded.has(part.id) && this.holding)
        await new Promise<void>((resolve) => {
          this.loads.push(resolve);
        });
      this.notLoaded.delete(part.id);
      return load(part);
    };
  }

  private async placeFirst(): Promise<void> {
    if (this.placedItem === null) return;
    await chosen(this.editor, this.placedItem);
    this.act({ kind: "point", x: 0, z: 0 });
    await this.settled();
    this.act({ kind: "click", x: 0, z: 0 });
    await this.settled();
    this.editor.chooseItem(null);
    await this.settled();
  }

  private errorsRaised(): ReadonlyArray<unknown> {
    const raised: unknown[] = [];
    const later = globalThis.queueMicrotask;
    vi.stubGlobal("queueMicrotask", (run: () => void) =>
      later(() => {
        try {
          run();
        } catch (error) {
          raised.push(error);
        }
      }),
    );
    return raised;
  }

  failNext(
    broken: "clickHeld" | "groupRefusal" | "commitGroup" | "commitFill",
  ): ReadonlyArray<unknown> {
    const { editor } = this;
    Object.defineProperty(editor, broken, {
      configurable: true,
      value: () => {
        Reflect.deleteProperty(editor, broken);
        throw new Error(`${broken} failed`);
      },
    });
    return this.errorsRaised();
  }

  failWaitingClick(): ReadonlyArray<unknown> {
    const { editor } = this;
    const replay = editor["replayClick"].bind(editor);
    const first = editor["queuedEdits"][0];
    const failing =
      editor["queuedClick"]?.intent ??
      (first === undefined ? null : editor["actionInputs"].get(first)?.clickIntent);
    if (!failing) throw new Error("no click waits");
    editor["replayClick"] = (queued) => {
      if (queued.intent === failing) throw new Error("the waiting click failed");
      replay(queued);
    };
    return this.errorsRaised();
  }

  hold({ loading = false }: { readonly loading?: boolean } = {}): void {
    this.holding = true;
    if (!loading) return;
    const imported = this.items.slice(0, this.parts.bricks.length);
    for (const item of imported) this.notLoaded.add(item);
  }

  async nudgeBeforeShapesArrive(meanwhile: ReadonlyArray<Step> = []): Promise<() => void> {
    const { editor } = this;
    const place = editor["placeGroup"].bind(editor);
    const waitForShapes = (): void => {
      editor["placeGroup"] = (...asked) => ({ ...place(...asked), waits: true });
    };
    if (meanwhile.length === 0) {
      waitForShapes();
      this.act({ kind: "nudge" });
      for (let turn = 0; turn < QUIET_TURNS; turn++) await this.pump();
    } else {
      this.hold();
      this.act({ kind: "nudge" });
      for (const step of meanwhile) this.act(step);
      waitForShapes();
      const until = performance.now() + SETTLE_LIMIT_MS;
      while (editor["queuedGroup"] === null && performance.now() < until) await this.giveOne();
      await this.give();
    }
    if (editor["queuedGroup"] === null) throw new Error("the move doesn't wait");
    return () => {
      Reflect.deleteProperty(editor, "placeGroup");
      editor["solidsAwaited"] = true;
      editor["solidsArrived"]();
    };
  }

  release(): void {
    this.holding = false;
    for (const answer of this.answers.splice(0)) answer();
    for (const load of this.loads.splice(0)) load();
  }

  async dropWaitingFor(waitsFor: "pins" | "the engine", step: Step): Promise<() => void> {
    const { editor } = this;
    if (waitsFor === "the engine") {
      this.hold();
      this.act(step);
      return () => this.release();
    }
    const dropPins = editor["dropPins"].bind(editor);
    editor["dropPins"] = (...asked) => ({ ...dropPins(...asked), waiting: true });
    this.act(step);
    await this.passFrames(QUIET_TURNS);
    if (editor["pinDrop"] === null) throw new Error("the drop doesn't wait");
    return () => {
      Reflect.deleteProperty(editor, "dropPins");
      editor["replayOrRehover"]();
    };
  }

  delayShowingNextEdit(shown: "showSelection" | "searchable"): () => void {
    const { editor } = this;
    const show = editor["show"].bind(editor);
    editor["show"] = (...asked) => {
      Reflect.deleteProperty(editor, "show");
      if (shown === "searchable") editor["searchable"] = waitForLayout;
      const view = show(...asked);
      if (shown === "showSelection") editor["showSelection"] = waitForLayout;
      return view;
    };
    return () => {
      Reflect.deleteProperty(editor, shown);
    };
  }

  turnTable(): void {
    const plans = this.container.get(PLAN_SERVICE);
    const id = plans.activePlanId() ?? "";
    const table = plans.regionView(id).tables[0]?.id ?? "";
    this.editor.editTables(id, (held) => plans.turnTable(held.id, table));
  }

  async give(): Promise<void> {
    this.holding = false;
    for (const answer of this.answers.splice(0)) answer();
    for (const load of this.loads.splice(0)) load();
    await this.settled();
    this.notLoaded.clear();
  }

  async giveOne(): Promise<void> {
    this.answers.shift()?.();
    await this.pump();
  }

  async giveUntilBothWait(): Promise<void> {
    const { editor } = this;
    for (let turn = 0; turn < 100; turn++) {
      await this.giveOne();
      if (editor.queuedEditsWaiting() && editor["afterQueuedClick"].length > 0) return;
    }
    throw new Error("no click waits behind another");
  }

  dropAt(x: number, z: number): void {
    const [ndcX, ndcY] = this.ndcOf(x, z);
    this.editor.pointerMove(ndcX, ndcY);
    this.editor.click(ndcX, ndcY, 0);
  }

  giveUntilRowWaits(): Promise<void> {
    return this.giveUntil(
      () => this.editor["queuedFillEnd"] !== null,
      "no row waited for its copy",
    );
  }

  giveUntilCopyBuilds(): Promise<void> {
    return this.giveUntil(() => this.copyBuilds(), "no copy was asked for");
  }

  private async giveUntil(done: () => boolean, missing: string): Promise<void> {
    const until = performance.now() + SETTLE_LIMIT_MS;
    while (!done()) {
      await this.giveOne();
      if (performance.now() > until) throw new Error(missing);
    }
  }

  private copyBuilds(): boolean {
    const { editor } = this;
    return (
      editor["frameVariants"]["building"].size > 0 || editor["turnedFrames"]["building"].size > 0
    );
  }

  async patiently(steps: ReadonlyArray<Step>): Promise<void> {
    for (const step of steps) {
      this.act(step);
      await this.settled();
    }
  }

  async quickly(steps: ReadonlyArray<Step>): Promise<void> {
    this.hold();
    for (const step of steps) this.act(step);
    await this.give();
  }

  async passFrames(count: number): Promise<void> {
    for (let k = 0; k < count; k++) await this.pump();
  }

  private async pump(): Promise<void> {
    for (const frame of this.frames.splice(0)) frame(performance.now());
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
    const owed = this.focusOwed;
    this.focusOwed = null;
    owed?.();
  }

  private busy(): boolean {
    const { editor } = this;
    const { pendingItem, queuedPlacement } = editor.snapshot();
    return (
      editor.layoutWaiting() ||
      queuedPlacement !== null ||
      pendingItem !== null ||
      this.copyBuilds() ||
      [...editor["tipItems"].values()].includes(null)
    );
  }

  async settled(): Promise<void> {
    const until = performance.now() + SETTLE_LIMIT_MS;
    for (let quiet = 0; quiet < QUIET_TURNS; quiet++) {
      await this.pump();
      if (this.busy()) quiet = -1;
      if (performance.now() > until) throw new Error("the editor never settled");
    }
  }

  private ndcOf(x: number, z: number): readonly [number, number] {
    const { view } = this;
    return [(x - view.x) / (NDC_SPAN_LDU * view.zoom), (view.z - z) / (NDC_SPAN_LDU * view.zoom)];
  }

  press(x: number, z: number) {
    const { editor } = this;
    const from = this.ndcOf(x, z);
    editor.pointerMove(...from);
    const press = editor.deferPointerGesture(...from);
    const tool = press === null && editor.dragStart(...from);
    const select = press === null && !tool ? editor.selectDragStart(...from, false) : null;
    return {
      move: (toX: number, toZ: number): void => {
        const to = this.ndcOf(toX, toZ);
        editor.pointerMove(...to);
        press?.move(...to, true, false);
        if (tool) editor.dragMove(...to);
        if (select !== null) editor.selectDragMove(...to);
      },
      release: (toX: number, toZ: number): void => {
        const to = this.ndcOf(toX, toZ);
        press?.end(...to, 0, true, false);
        if (tool) editor.dragEnd(...to, 0);
        if (select !== null) editor.selectDragEnd(...to, 0);
      },
    };
  }

  private command(run: () => void, kind?: PlacementCommand): void {
    this.editor.inOrder(run, false, kind);
  }

  act(step: Step): void {
    const { editor, view } = this;
    switch (step.kind) {
      case "point":
      case "click": {
        const [ndcX, ndcY] = this.ndcOf(step.x, step.z);
        this.input.hover(ndcX, ndcY);
        if (step.kind === "point") return;
        const press = editor.deferPointerGesture(ndcX, ndcY);
        if (press !== null) press.end(ndcX, ndcY, 0, false, false);
        else if (editor.dragStart(ndcX, ndcY)) editor.dragEnd(ndcX, ndcY, 0);
        else editor.click(ndcX, ndcY, 0);
        return;
      }
      case "view":
        Object.assign(view, { x: step.x, z: step.z, zoom: step.zoom });
        return;
      case "turn":
        this.command(() => editor.rotate(0, step.direction));
        return;
      case "pick":
        editor.chooseItem(this.items[step.part] ?? null);
        return;
      case "mode":
        this.command(() => {
          const assisted = editor.snapshot().placementMode === "assist";
          editor.setPlacementMode(assisted ? "precise" : "assist");
        });
        return;
      case "escape":
        this.command(() => editor.chooseItem(null), "cancel");
        return;
      case "undo":
        this.command(() => editor.undo(0), "history");
        return;
      case "redo":
        this.command(() => editor.redo(0), "history");
        return;
      case "drag": {
        const press = this.press(step.x, step.z);
        press.move(step.toX, step.toZ);
        if (step.turned) this.command(() => editor.rotate(0, 1));
        press.release(step.toX, step.toZ);
        return;
      }
      case "show":
        editor.selectPlacements([]);
        return;
      case "delete":
        this.command(() => editor.deleteSelection(0));
        return;
      case "select all":
        this.input.run("select-all", 0);
        return;
      case "select next":
        this.input.run("select-next", 0);
        return;
      case "nudge":
        this.command(() => editor.moveSelectionBy(NUDGE_LDU, 0, 0));
        return;
      case "copy":
        this.command(() => editor.copySelection());
        return;
      case "paste":
        this.command(() => editor.pasteClipboard());
        return;
      case "group":
        this.command(() => editor.groupSelection(0));
        return;
      case "fill tables":
        editor.fillTables(0);
        return;
      case "grid":
        this.input.run("cycle-fill-grid", 0);
        return;
      case "place more":
        this.command(() => editor.placeMoreLikeSelection(0));
        return;
      default: {
        const unhandled: never = step;
        throw new Error(`unhandled step ${String(unhandled)}`);
      }
    }
  }

  private nameOf(item: string): string {
    if (item === this.placedItem) return "placed";
    const at = this.items.indexOf(item);
    if (at >= 0) return `part ${at}`;
    const { editor } = this;
    const framed = editor["frameVariants"].sourceOf(item);
    if (framed !== item) return this.nameOf(framed);
    const turned = editor["turnedFrames"].familyOf(item);
    if (turned) return `${this.nameOf(turned.source)} turned ${turned.sourceRot}`;
    const tipped = editor["tippedFrom"].get(item);
    if (tipped) return `${this.nameOf(tipped.source)} tipped ${tipped.orientation}`;
    return item;
  }

  layout(): string[] {
    const { refs, placements, laidTrack } = this.editor.dump();
    return [
      ...placements.refId.map(
        (ref, k) =>
          `${this.nameOf(refs[ref] ?? "")} at ${placements.x[k]},${placements.z[k]} up ${placements.yPlates[k]} turned ${placements.rot[k]}`,
      ),
      ...laidTrack.map(
        ({ ref, heading, position, yPlates }) =>
          `${ref} at ${position.join(",")} up ${yPlates} heading ${heading}`,
      ),
    ].toSorted();
  }

  copies(): string[] {
    const { refs, placements } = this.editor.dump();
    return placements.refId
      .map((ref, k) => `${refs[ref]} at ${placements.x[k]},${placements.z[k]}`)
      .toSorted();
  }

  held(): { readonly item: string; readonly turn: number } | null {
    const { editor } = this;
    const { activeItem, ghostRot } = editor.snapshot();
    if (activeItem === null) return null;
    const turn = editor["turnOnCopy"](ghostRot, activeItem, editor["tipOf"](activeItem));
    return { item: this.nameOf(activeItem), turn: turn % QUARTER_TURNS };
  }

  async outcome(stepsBefore: number) {
    const { editor } = this;
    const { mode, placementMode } = editor.snapshot();
    const now = { layout: this.layout(), held: this.held(), mode, placementMode };
    editor.chooseItem(null);
    await this.settled();
    const undone: string[] = [];
    while (editor.snapshot().history.undoDepth > stepsBefore) {
      const { undoTitle } = editor.snapshot().history;
      editor.undo(0);
      await this.settled();
      undone.push(`${undoTitle} leaves ${this.layout().join("; ")}`);
    }
    return { ...now, undone };
  }

  get undoDepth(): number {
    return this.editor.snapshot().history.undoDepth;
  }

  async clear(): Promise<void> {
    const { editor } = this;
    editor.chooseItem(null);
    await this.settled();
    Object.assign(this.view, { x: 0, z: 0, zoom: 1 });
    editor.setPlacementMode("assist");
    editor["heldTurns"].clear();
    editor.selectAll();
    editor.deleteSelection(0);
    await this.settled();
    await this.placeFirst();
  }
}
