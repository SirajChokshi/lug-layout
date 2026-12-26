import { afterEach, expect, it, vi } from "vitest";
import { placeAt, startAimedEditor } from "../edit/aimed-editor.test-support.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { TRACK_PIECE_PREFIX, trackToolId } from "../edit/track-edit-session.ts";
import { InThreadSim } from "../sim/in-thread-sim.test-support.ts";
import { RAIL_YARD, SIM_CLIENT, TRAIN_PLAY } from "../tokens.ts";

const TRACK = trackToolId("ldraw:74746");
const SWITCH_SET_TO_ITS_BRANCH = `${TRACK_PIECE_PREFIX}ldraw:75541-f2`;
const LOCOMOTIVE = "omr:10133-1";
const HALF_LINE_LDU = 1280;
const OVER_THE_POINTS_LDU = -100;
const OFF_THE_LINE_LDU = 10;
const FLOATS_A_BOGIE = 3;
const TIMEOUT_MS = 120_000;

afterEach(() => {
  vi.unstubAllGlobals();
});

it(
  "starts Play with a train standing back over a switch onto its branch where it stands in Build",
  async () => {
    const sim = new InThreadSim();
    const { container, editor, backend } = await startAimedEditor((bound) => {
      bound.rebind(SIM_CLIENT).toConstantValue(sim);
    });
    await chosen(editor, TRACK);
    backend.aim(-HALF_LINE_LDU, 0);
    editor.pointerMove(0, 0);
    editor.dragStart(0, 0);
    backend.aim(HALF_LINE_LDU, 0);
    editor.dragMove(0, 0);
    editor.dragEnd(0, 0, 0);
    editor.dropTrackEnd();
    await placeAt(editor, backend, SWITCH_SET_TO_ITS_BRANCH, 0, 0);
    const branch = editor.dump().trackEnds.find(({ zLdu }) => Math.abs(zLdu) > OFF_THE_LINE_LDU);
    if (!branch) throw new Error("the switch has no branch");
    await chosen(editor, TRACK);
    backend.aim(branch.xLdu, branch.zLdu);
    editor.pointerMove(0, 0);
    for (let piece = 0; piece < 4; piece++) editor.extendTrack("straight", 0);
    editor.dropTrackEnd();
    await placeAt(editor, backend, LOCOMOTIVE, OVER_THE_POINTS_LDU, 0);
    await chosen(editor, null);
    editor.click(0, 0, 0);
    editor.rotate(0);

    const yard = container.get(RAIL_YARD);
    const [train] = yard.trains();
    const seat = train ? yard.seatOf(train.handle) : null;
    if (!seat) throw new Error("no train stands on the rails");
    const play = container.get(TRAIN_PLAY);
    await play.start();

    expect(play.snapshot()).toMatchObject({
      status: "running",
      switches: [
        {
          leg: 1,
          lock: {
            why: `Locked: 1 · ${play.snapshot().trains[0]?.label ?? ""} is on it`,
          },
        },
      ],
    });
    const { vehiclePoseStart, vehiclePoseFloats } = sim.frameLayout();
    const stands = sim.latestFrame()?.data.subarray(vehiclePoseStart) ?? new Float64Array();
    expect(Math.abs(seat.poses[FLOATS_A_BOGIE + 1] ?? 0)).toBeLessThan(OFF_THE_LINE_LDU);
    expect(Math.abs(seat.poses[2 * FLOATS_A_BOGIE + 1] ?? 0)).toBeGreaterThan(OFF_THE_LINE_LDU);
    for (let k = 0; k < vehiclePoseFloats; k++)
      expect(stands[k]).toBeCloseTo(seat.poses[k] ?? 0, 3);
  },
  TIMEOUT_MS,
);
