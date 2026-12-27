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
import type { IPaletteDrag } from "../catalog/palette-drag.ts";
import type { IInputController } from "../input/input-controller.ts";
import type { ILayerService } from "../layers/layer-service.ts";
import type { IPlanService } from "../plan/plan-service.ts";
import {
  INPUT_CONTROLLER,
  LAYER_SERVICE,
  LAYOUT_DRIVE,
  LAYOUT_WORKER,
  PALETTE_DRAG,
  PLAN_SERVICE,
  SIM_WORKER_FACTORY,
} from "../tokens.ts";
import { importUsersBricks, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";

const FRAMES: FrameRequestCallback[] = [];
const NDC_SPAN_LDU = 4000;
const RAY_HEIGHT_LDU = 10_000;
const SETTLE_LIMIT_MS = 30_000;
const QUIET_TURNS = 5;
const QUARTER_TURNS = 4;
const NUDGE_LDU = 20;

interface Drag {
  readonly kind: "drag";
  readonly x: number;
  readonly z: number;
  readonly toX: number;
  readonly toZ: number;
  readonly turned: boolean;
}

interface DragIn {
  readonly kind: "drag in";
  readonly part: number;
  readonly x: number;
  readonly z: number;
}

export type Step =
  | {
      readonly kind: "click" | "point" | "keyboard cursor";
      readonly x: number;
      readonly z: number;
    }
  | { readonly kind: "view"; readonly x: number; readonly z: number; readonly zoom: number }
  | { readonly kind: "turn"; readonly direction: 1 | -1 }
  | { readonly kind: "pick" | "keyboard pick"; readonly part: number }
  | DragIn
  | Drag
  | {
      readonly kind:
        | "mode"
        | "escape"
        | "undo"
        | "redo"
        | "show"
        | "plan view"
        | "ruler"
        | "ruler off"
        | "delete"
        | "nudge"
        | "select all"
        | "select next"
        | "copy"
        | "paste"
        | "place more"
        | "group"
        | "fill tables"
        | "grid"
        | "enter";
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
  private readonly notLoaded = new Set<string>();
  private readonly items: string[] = [];
  private placedItem: string | null = null;
  private kit: string | null = null;
  private holding = false;
  private started: Editor | null = null;
  private planService: IPlanService | null = null;
  private paletteDrag: IPaletteDrag | null = null;
  private inputController: IInputController | null = null;
  private layerService: ILayerService | null = null;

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

  private get input(): IInputController {
    if (this.inputController === null) throw new Error("the editor hasn't started");
    return this.inputController;
  }

  private get palette(): IPaletteDrag {
    if (this.paletteDrag === null) throw new Error("the editor hasn't started");
    return this.paletteDrag;
  }

  get plan(): IPlanService {
    if (this.planService === null) throw new Error("the editor hasn't started");
    return this.planService;
  }

  get layers(): ILayerService {
    if (this.layerService === null) throw new Error("the editor hasn't started");
    return this.layerService;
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
      vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) => FRAMES.push(frame));
      if (this.parts.stored) bound.rebind(INDEXED_DB).toConstantValue(new IDBFactory());
      bound.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
      bound.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
      bound.rebind(SIM_WORKER_FACTORY).toConstantValue(() => new MessageChannel().port1);
    });
    if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
    this.started = editor;
    this.planService = container.get(PLAN_SERVICE);
    this.paletteDrag = container.get(PALETTE_DRAG);
    this.inputController = container.get(INPUT_CONTROLLER);
    this.layerService = container.get(LAYER_SERVICE);
    if (this.parts.table) this.plan.drawTable(this.parts.table);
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

  private dragIn(part: number, x: number, z: number): void {
    const item = this.items[part];
    if (item === undefined) throw new Error(`the builder has no part ${part}`);
    this.palette.start(item);
    this.dropAt(x, z);
  }

  dragInWhileItLoads(x: number, z: number): { readonly arrives: () => Promise<void> } {
    return this.whileItLoads((pick) => {
      this.palette.startPick(async () => {
        const outcome = await pick();
        return outcome.kind === "added" ? outcome.item : null;
      });
      this.dropAt(x, z);
    });
  }

  private dropAt(x: number, z: number): void {
    this.palette.drop(...this.ndcOf(x, z), 0);
    this.palette.end();
  }

  pickWhileItLoads(): { readonly arrives: () => Promise<void> } {
    return this.whileItLoads((pick) => void pick());
  }

  private whileItLoads(start: (pick: () => ReturnType<Editor["pickSetPiece"]>) => void): {
    readonly arrives: () => Promise<void>;
  } {
    const { editor, kit } = this;
    if (kit === null) throw new Error("the builder has no kit");
    const loaded = Promise.withResolvers<void>();
    const load = editor["wholeFileOf"].bind(editor);
    editor["wholeFileOf"] = async (...asked) => {
      await loaded.promise;
      return load(...asked);
    };
    let picked: Promise<unknown> = Promise.resolve();
    start(() => {
      const pick = editor.pickSetPiece(kit, "piece.ldr");
      picked = pick;
      return pick;
    });
    return {
      arrives: async () => {
        loaded.resolve();
        await picked;
        editor["wholeFileOf"] = load;
        await (this.holding ? this.pump() : this.settled());
      },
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
    const failing = editor["queuedClick"];
    editor["replayClick"] = (queued) => {
      if (queued === failing) throw new Error("the waiting click failed");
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

  async nudgeBeforeShapesArrive(): Promise<() => void> {
    const { editor } = this;
    const place = editor["placeGroup"].bind(editor);
    editor["placeGroup"] = (...asked) => ({ ...place(...asked), waits: true });
    this.act({ kind: "nudge" });
    for (let turn = 0; turn < QUIET_TURNS; turn++) await this.pump();
    if (editor["queuedGroup"] === null) throw new Error("the move doesn't wait");
    return () => {
      Reflect.deleteProperty(editor, "placeGroup");
      editor["solidsAwaited"] = true;
      editor["solidsArrived"]();
    };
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

  async giveUntilRowWaits(): Promise<void> {
    const until = performance.now() + SETTLE_LIMIT_MS;
    while (this.editor["queuedFillEnd"] === null) {
      await this.giveOne();
      if (performance.now() > until) throw new Error("no row waited for its copy");
    }
  }

  private async pump(): Promise<void> {
    for (const frame of FRAMES.splice(0)) frame(performance.now());
    await new Promise((resolve) => {
      setTimeout(resolve, 0);
    });
  }

  private busy(): boolean {
    const { editor } = this;
    const { pendingItem, queuedPlacement } = editor.snapshot();
    return (
      editor.layoutWaiting() ||
      queuedPlacement !== null ||
      pendingItem !== null ||
      editor["frameVariants"]["building"].size > 0 ||
      editor["turnedFrames"]["building"].size > 0 ||
      [...editor["tipItems"].values()].includes(null) ||
      editor["pinDrop"] !== null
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
    this.input.hover(...from);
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

  async dragSlowly({ x, z, toX, toZ }: Drag): Promise<void> {
    const press = this.press(x, z);
    await this.settled();
    press.move(toX, toZ);
    await this.settled();
    press.release(toX, toZ);
    await this.settled();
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
        editor.rotate(0, step.direction);
        return;
      case "pick":
        editor.chooseItem(this.items[step.part] ?? null);
        return;
      case "keyboard pick":
        this.input.noteKeyboardActivation();
        editor.chooseItem(this.items[step.part] ?? null);
        return;
      case "keyboard cursor":
        editor.aimKeyboard({
          kind: "keyboard-step",
          cell: { x: step.x, z: step.z },
          dx: 0,
          dz: 0,
        });
        return;
      case "enter":
        this.input.run("cursor-commit", 0);
        return;
      case "drag in":
        this.dragIn(step.part, step.x, step.z);
        return;
      case "mode": {
        const assisted = editor.snapshot().placementMode === "assist";
        editor.setPlacementMode(assisted ? "precise" : "assist");
        return;
      }
      case "escape":
        editor.chooseItem(null);
        return;
      case "undo":
        editor.undo(0);
        return;
      case "redo":
        editor.redo(0);
        return;
      case "drag": {
        const press = this.press(step.x, step.z);
        press.move(step.toX, step.toZ);
        if (step.turned) editor.rotate(0, 1);
        press.release(step.toX, step.toZ);
        return;
      }
      case "show":
        editor.selectPlacements([]);
        return;
      case "plan view":
        editor.putDownTrack();
        return;
      case "ruler":
        editor.setMeasuring(true);
        return;
      case "ruler off":
        editor.setMeasuring(false);
        return;
      case "delete":
        editor.deleteSelection(0);
        return;
      case "nudge":
        editor.moveSelectionBy(NUDGE_LDU, 0, 0);
        return;
      case "select all":
        this.input.run("select-all", 0);
        return;
      case "select next":
        this.input.run("select-next", 0);
        return;
      case "copy":
        editor.copySelection();
        return;
      case "paste":
        editor.pasteClipboard();
        return;
      case "place more":
        editor.placeMoreLikeSelection(0);
        return;
      case "group":
        editor.groupSelection(0);
        return;
      case "fill tables":
        editor.fillTables(0);
        return;
      case "grid":
        editor.cycleFillGrid();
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
    if (turned) return `${this.nameOf(turned.source)} as ${item}`;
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

  layersInUse(): string[] {
    const { placements } = this.editor.dump();
    return placements.layer.map(
      (layer, k) => `${placements.x[k]} on ${this.layers.table().layer(layer)?.name}`,
    );
  }

  private held(): { readonly item: string; readonly turn: number } | null {
    const { editor } = this;
    const { activeItem, ghostRot } = editor.snapshot();
    if (activeItem === null) return null;
    const turn = editor["turnOnCopy"](ghostRot, activeItem, editor["tipOf"](activeItem));
    return { item: this.nameOf(activeItem), turn: turn % QUARTER_TURNS };
  }

  async outcome(stepsBefore: number) {
    const { editor } = this;
    const { mode, placementMode, keyboardCursor } = editor.snapshot();
    const now = { layout: this.layout(), held: this.held(), mode, placementMode, keyboardCursor };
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
