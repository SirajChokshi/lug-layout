import {
  HELD_MODELS,
  LAYOUT_EDIT,
  LayoutCursor,
  LayoutWords,
  TRACK_ENGINE,
  writeFloats,
} from "@brr/domain";
import type { LayoutLink, LayoutTrackEngine } from "./layout-link.ts";

export class KeptAnswer extends LayoutCursor {
  kept = new Float64Array(0);

  keep(answer: LayoutCursor, length: number): void {
    if (this.kept.length < length) this.kept = new Float64Array(length * 2);
    answer.copyInto(this.kept, length);
    this.over(this.kept);
  }
}

export class HeldModelsInput {
  readonly floats = new LayoutWords();
  private readonly handles: number[] = [];

  reset(): LayoutWords {
    this.handles.length = 0;
    return this.floats.reset();
  }

  clearance(handle: number): void {
    this.handles.push(this.floats.count);
    this.floats.push(handle);
  }

  writeTo(words: LayoutWords): void {
    writeFloats(words, this.floats.words, this.floats.count);
    words.list(this.handles);
  }

  writeCounts(words: LayoutWords, engine: LayoutTrackEngine): void {
    for (let k = 0; k < this.handles.length; k++) {
      words.push(engine.clearanceCount(this.floats.words[this.handles[k] ?? 0] ?? 0));
    }
  }

  copy(): HeldModelsInput {
    const kept = new HeldModelsInput();
    kept.floats.copy(this.floats.words, 0, this.floats.count);
    for (const at of this.handles) kept.handles.push(at);
    return kept;
  }
}

export class HeldModelsLink {
  private epoch = -1;
  sceneOf: object | null = null;
  private scene: HeldModelsInput | null = null;
  private sceneVersion = 0;
  private readonly models: HeldModelsInput[] = [];
  private readonly pieces: HeldModelsInput[] = [];
  private readonly pieceIds = new WeakMap<
    object,
    { readonly studs: object; readonly id: number }
  >();

  constructor(private readonly link: LayoutLink) {}

  private sync(): void {
    this.link.trackEngine().sync();
    if (this.epoch === this.link.restarts) return;
    const fresh = this.epoch === -1;
    this.epoch = this.link.restarts;
    if (fresh) return;
    for (const piece of this.pieces) this.send(HELD_MODELS.piece, piece);
    if (this.scene) this.send(HELD_MODELS.scene, this.scene);
    for (const model of this.models) this.send(HELD_MODELS.model, model);
  }

  private send(op: number, input: HeldModelsInput): void {
    const words = this.link.editWords();
    words.push(TRACK_ENGINE.heldModels);
    words.push(op);
    input.writeTo(words);
    this.link.edit(LAYOUT_EDIT.trackEngine);
    this.link.flush();
  }

  setScene(input: HeldModelsInput): void {
    this.sync();
    this.sceneVersion++;
    this.scene = input.copy();
    this.send(HELD_MODELS.scene, this.scene);
  }

  addModel(input: HeldModelsInput): number {
    this.sync();
    const id = this.models.length;
    input.floats.words[0] = id;
    const kept = input.copy();
    this.models.push(kept);
    this.send(HELD_MODELS.model, kept);
    return id;
  }

  pieceId(surface: object, studs: object): number | undefined {
    const known = this.pieceIds.get(surface);
    return known?.studs === studs ? known.id : undefined;
  }

  addPiece(surface: object, studs: object, input: HeldModelsInput): number {
    this.sync();
    const id = this.pieces.length;
    input.floats.words[0] = id;
    const kept = input.copy();
    this.pieces.push(kept);
    this.pieceIds.set(surface, { studs, id });
    this.send(HELD_MODELS.piece, kept);
    return id;
  }

  writeTo(words: LayoutWords, input: HeldModelsInput): void {
    this.sync();
    const engine = this.link.trackEngine();
    const from = words.count;
    words.push(0);
    words.push(this.sceneVersion);
    this.scene?.writeCounts(words, engine);
    input.writeCounts(words, engine);
    words.words[from] = words.count - from - 1;
    input.writeTo(words);
  }
}

const links = new WeakMap<LayoutLink, HeldModelsLink>();

export function heldModelsOf(link: LayoutLink): HeldModelsLink {
  let held = links.get(link);
  if (!held) {
    held = new HeldModelsLink(link);
    links.set(link, held);
  }
  return held;
}
