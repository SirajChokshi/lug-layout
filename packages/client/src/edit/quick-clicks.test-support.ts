import type { Container } from "inversify";
import { vi } from "vitest";
import {
  layoutKernelOf,
  loopbackLayout,
  messageChannelPorts,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_WORKER } from "../tokens.ts";
import { importUsersBricks, startAimedEditor } from "./aimed-editor.test-support.ts";
import { chosen } from "./editor-choice.test-support.ts";
import { Editor } from "./editor.ts";

const NDC_SPAN_LDU = 4000;
const RAY_HEIGHT_LDU = 10_000;
const SETTLE_LIMIT_MS = 30_000;
const QUIET_TURNS = 5;
const QUARTER_TURNS = 4;

export type Step =
  | { readonly kind: "click" | "point"; readonly x: number; readonly z: number }
  | { readonly kind: "view"; readonly x: number; readonly z: number; readonly zoom: number }
  | { readonly kind: "turn"; readonly direction: 1 | -1 }
  | { readonly kind: "pick"; readonly part: number }
  | { readonly kind: "mode" | "escape" | "undo" | "redo" };

export interface Parts {
  readonly bricks: ReadonlyArray<ReadonlyArray<string>>;
  readonly items?: ReadonlyArray<string>;
  readonly placed?: ReadonlyArray<string>;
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
  private holding = false;
  private started: Editor | null = null;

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
    const { editor, backend } = await startAimedEditor((container: Container) => {
      vi.stubGlobal("requestAnimationFrame", (frame: FrameRequestCallback) =>
        this.frames.push(frame),
      );
      container.rebind(LAYOUT_WORKER).toConstantValue(worker.start);
      container.rebind(LAYOUT_DRIVE).toConstantValue(worker.drive);
    });
    if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
    this.started = editor;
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
    if (this.parts.placed)
      this.placedItem = await importUsersBricks(editor, "placed.ldr", this.parts.placed);
    this.loadLate();
    await this.settled();
    await this.placeFirst();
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

  hold({ loading = false }: { readonly loading?: boolean } = {}): void {
    this.holding = true;
    if (!loading) return;
    const imported = this.items.slice(0, this.parts.bricks.length);
    for (const item of imported) this.notLoaded.add(item);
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

  private async pump(): Promise<void> {
    for (const frame of this.frames.splice(0)) frame(performance.now());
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

  act(step: Step): void {
    const { editor, view } = this;
    switch (step.kind) {
      case "point":
      case "click": {
        const ndcX = (step.x - view.x) / (NDC_SPAN_LDU * view.zoom);
        const ndcY = (view.z - step.z) / (NDC_SPAN_LDU * view.zoom);
        editor.pointerMove(ndcX, ndcY);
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

  private held(): { readonly item: string; readonly turn: number } | null {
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
