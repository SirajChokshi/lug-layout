import type { ReasonBlocker } from "@brr/domain";
import type { WorldBox } from "@brr/render";
import { HELD_MODEL_ID } from "../edit/track-obstacles.ts";
import { builderName } from "./builder-name.ts";
import type { AnyReason, BlockerName, ReasonWords } from "./phrasebook.ts";

export interface NamedModel {
  readonly item: string;
  readonly label: string;
  readonly box: WorldBox;
}

export interface NamedPiece {
  readonly label: string;
  readonly box: WorldBox | null;
}

export interface SceneWordSources {
  model(id: number): NamedModel | null;
  piece(index: number): NamedPiece | null;
  layer(id: number): string | null;
  heldItem(): string | null;
  heldLabel(): string | null;
}

export class SceneWords implements ReasonWords {
  constructor(private readonly sources: SceneWordSources) {}

  nameOf(blocker: ReasonBlocker): BlockerName | null {
    switch (blocker.kind) {
      case "model":
        return this.modelName(blocker.id);
      case "piece": {
        const piece = this.sources.piece(blocker.index);
        return piece ? { name: builderName(piece.label), sameAsHeld: false } : null;
      }
      case "train":
        return { name: builderName(blocker.label), sameAsHeld: false };
      case "layer": {
        const name = this.sources.layer(blocker.id);
        return name === null ? null : { name, sameAsHeld: false };
      }
      default: {
        const unhandled: never = blocker;
        throw new Error(`unhandled blocker ${String(unhandled)}`);
      }
    }
  }

  boxOf(blocker: ReasonBlocker): WorldBox | null {
    switch (blocker.kind) {
      case "model":
        return blocker.id === HELD_MODEL_ID ? null : (this.sources.model(blocker.id)?.box ?? null);
      case "piece":
        return this.sources.piece(blocker.index)?.box ?? null;
      case "train":
      case "layer":
        return null;
      default: {
        const unhandled: never = blocker;
        throw new Error(`unhandled blocker ${String(unhandled)}`);
      }
    }
  }

  boxesOf(reason: AnyReason | null): ReadonlyArray<WorldBox> {
    if (reason === null) return [];
    return reason.blockers.flatMap((blocker) => this.boxOf(blocker) ?? []);
  }

  private modelName(id: number): BlockerName | null {
    if (id === HELD_MODEL_ID) {
      const label = this.sources.heldLabel();
      return label === null ? null : { name: builderName(label), sameAsHeld: true };
    }
    const model = this.sources.model(id);
    if (!model) return null;
    return { name: builderName(model.label), sameAsHeld: model.item === this.sources.heldItem() };
  }
}
