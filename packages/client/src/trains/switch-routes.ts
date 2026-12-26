import { PROJECTION_FLOATS, SCENE_BACKEND, type ISceneBackend } from "@brr/render";
import { inject, injectable } from "inversify";
import type { IEditor } from "../edit/editor.ts";
import type { ITrainPlay } from "../play/train-play.ts";
import { EDITOR, RAIL_YARD, TRAIN_PLAY } from "../tokens.ts";
import type { IRailYard } from "./rail-yard.ts";
import { SWITCH_LEG_POINT_FLOATS, type RailTrack, type SwitchLegs } from "./rail-track.ts";

interface SwitchRouteLegView {
  readonly switchIndex: number;
  readonly leg: number;
  readonly first: number;
  readonly count: number;
  readonly set: boolean;
}

export interface SwitchRoutesView {
  readonly legs: ReadonlyArray<SwitchRouteLegView>;
  readonly points: number;
}

export interface ISwitchRoutes {
  subscribe(listener: () => void): () => void;
  view(): SwitchRoutesView;
  project(out: Float64Array): void;
}

const NO_ROUTES: SwitchRoutesView = { legs: [], points: 0 };
const NO_LEGS: SwitchLegs = { points: new Float64Array(0), spans: [] };

function setLegOf(state: number, legs: number): number {
  return Math.min(state, legs - 1);
}

@injectable()
export class SwitchRoutes implements ISwitchRoutes {
  private readonly listeners = new Set<() => void>();
  private detach: (() => void) | null = null;
  private rails: RailTrack | null = null;
  private states = new Uint8Array(0);
  private layers = 0;
  private current: SwitchRoutesView = NO_ROUTES;

  constructor(
    @inject(SCENE_BACKEND) private readonly backend: ISceneBackend,
    @inject(RAIL_YARD) private readonly yard: IRailYard,
    @inject(EDITOR) private readonly editor: IEditor,
    @inject(TRAIN_PLAY) private readonly play: ITrainPlay,
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    if (!this.detach) {
      this.compute();
      const offEditor = this.editor.subscribe(() => this.refresh());
      const offPlay = this.play.subscribe(() => this.refresh());
      this.detach = () => {
        offEditor();
        offPlay();
      };
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size > 0) return;
      this.detach?.();
      this.detach = null;
    };
  }

  view(): SwitchRoutesView {
    if (this.listeners.size === 0) this.compute();
    return this.current;
  }

  project(out: Float64Array): void {
    const { points } = this.legs();
    const count = Math.min(
      points.length / SWITCH_LEG_POINT_FLOATS,
      Math.floor(out.length / PROJECTION_FLOATS),
    );
    for (let p = 0; p < count; p++) {
      const o = p * SWITCH_LEG_POINT_FLOATS;
      this.backend.projectToNdc(
        points[o] ?? 0,
        points[o + 1] ?? 0,
        points[o + 2] ?? 0,
        out,
        p * PROJECTION_FLOATS,
      );
    }
  }

  private legs(): SwitchLegs {
    return this.rails?.switchLegs() ?? NO_LEGS;
  }

  private refresh(): void {
    if (!this.compute()) return;
    for (const listener of this.listeners) listener();
  }

  private liveStates(rails: RailTrack): ArrayLike<number> {
    const play = this.play.snapshot();
    if (play.status !== "running" || play.switches.length !== rails.switchStates.length) {
      return rails.switchStates;
    }
    return play.switches.map((view) => (view.diverging ? 1 : 0));
  }

  private compute(): boolean {
    const rails = this.yard.rails();
    const states = rails ? this.liveStates(rails) : [];
    const layers = rails ? rails.layersRevision() : 0;
    if (rails === this.rails && sameStates(this.states, states) && layers === this.layers) {
      return false;
    }
    this.rails = rails;
    this.states = Uint8Array.from(states);
    this.layers = layers;
    if (!rails) {
      this.current = NO_ROUTES;
      return true;
    }
    const { spans, points } = rails.switchLegs();
    this.current = {
      points: points.length / SWITCH_LEG_POINT_FLOATS,
      legs: spans
        .filter((span) => !rails.switchHidden(span.switchIndex))
        .map((span) => ({
          ...span,
          set:
            span.leg ===
            setLegOf(this.states[span.switchIndex] ?? 0, rails.legCount(span.switchIndex)),
        })),
    };
    return true;
  }
}

function sameStates(known: Uint8Array, states: ArrayLike<number>): boolean {
  if (known.length !== states.length) return false;
  for (let s = 0; s < known.length; s++) if (known[s] !== states[s]) return false;
  return true;
}
