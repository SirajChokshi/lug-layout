import { chosen } from "../editor-choice.test-support.ts";
import { trackToolId } from "../track-edit-session.ts";
import {
  STUD,
  pick,
  spot,
  type Ground,
  type WalkFamily,
  type WalkSession,
  type WalkStep,
} from "./core.test-support.ts";

type TrackStep =
  | { readonly op: "lay"; readonly from: Ground; readonly to: Ground; readonly raise: number }
  | { readonly op: "throw" };

const TRACK_OPS: ReadonlySet<string> = new Set(["lay", "throw"]);
const TRACK_TOOL = trackToolId("ldraw:74746");
const RUNS = [16, 32, 48, 64];

function isTrackStep(step: WalkStep): step is TrackStep {
  return TRACK_OPS.has(step.op);
}

async function apply(session: WalkSession, step: TrackStep): Promise<void> {
  const { editor, backend } = session;
  switch (step.op) {
    case "lay":
      await chosen(editor, TRACK_TOOL);
      if (step.raise !== 0) editor.raiseTrack(step.raise);
      backend.aim(...step.from);
      editor.pointerMove(0, 0);
      if (editor.dragStart(0, 0)) {
        backend.aim(...step.to);
        editor.dragMove(0, 0);
        editor.dragEnd(0, 0, 0);
      }
      if (step.raise !== 0) editor.raiseTrack(-step.raise);
      editor.chooseItem(null);
      return;
    case "throw":
      editor.throwSelectedSwitches(0);
      return;
    default: {
      const unhandled: never = step;
      throw new Error(`unhandled step ${JSON.stringify(unhandled)}`);
    }
  }
}

function next(_session: WalkSession, random: () => number): TrackStep {
  if (random() < 0.05) return { op: "throw" };
  const from = spot(random, 16);
  const length = pick(RUNS, random) * STUD * (random() < 0.5 ? 1 : -1);
  const turn = random() < 0.3 ? pick([-16, 16], random) * STUD : 0;
  const along = random() < 0.5;
  return {
    op: "lay",
    from,
    to: along ? [from[0] + length, from[1] + turn] : [from[0] + turn, from[1] + length],
    raise: 0,
  };
}

export const TRACK_WALK: WalkFamily = {
  name: "track",
  weight: 2,
  async prepare() {},
  next,
  async apply(session, step) {
    if (!isTrackStep(step)) return false;
    await apply(session, step);
    return true;
  },
  live() {
    return null;
  },
};
