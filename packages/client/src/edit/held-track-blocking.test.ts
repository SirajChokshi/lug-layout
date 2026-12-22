import { trackKernelFor } from "../layout/layout-module.test-support.ts";
import { ASSET_FETCHER, PART_BUNDLE_LOADER, type PartBundle } from "@brr/catalog";
import { ZETA16_EXACT_NUMBER_BOUND, ZETA16_ZERO, pose16, zeta16 } from "@brr/math";
import { Container } from "inversify";
import { beforeAll, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { HeldTrackTurn, type HeldTrackPose } from "../connect/held-track-turn.ts";
import { modelTrackEnds } from "../connect/model-track-ends.ts";
import { catalogPieceOf, instancesAt } from "../connect/track-instances.test-support.ts";
import { trackPieceSubject } from "../outcomes/reason-subjects.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { builtBundleFetcher } from "./fixture-model.test-support.ts";
import { TrackDrawing } from "./track-drawing.ts";
import { TRACK_REASON } from "./track-reasons.ts";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";

const kernel = await layoutKernelForTests();
const onKernel = trackKernelFor(kernel);

const STRAIGHT = "ldraw:74746";
const PELL_NUMERATOR = 14_398_739_476_117_879n;
const PELL_DENOMINATOR = 10_181_446_324_101_389n;
const PELL_ORIGIN = zeta16([
  PELL_NUMERATOR,
  0n,
  -PELL_DENOMINATOR,
  0n,
  0n,
  0n,
  PELL_DENOMINATOR,
  0n,
]);
const FAR_STUDS = 100;
const NO_PLACEMENTS: ReadonlySet<number> = new Set();

let bundle: PartBundle;

beforeAll(async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(builtBundleFetcher());
  bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
});

function noSolids() {
  return { rects: new Float64Array(0), floats: 0 };
}

it("checks a held straight against a laid straight whose ends sit on a Pell convergent of √2, with coefficients past exact doubles, exactly", () => {
  const drawing = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  const catalogIndex = bundle.trackCatalog.pieces.indexOf(catalogPieceOf(bundle, STRAIGHT));
  drawing.applyTrack(
    drawing.arrangementChange(drawing.arrangementOfPiece(catalogIndex), pose16(PELL_ORIGIN, 0), 0),
  );
  const track = modelTrackEnds(
    kernel,
    instancesAt(bundle, [[STRAIGHT, pose16(ZETA16_ZERO, 0)]]),
    bundle.parts,
    bundle.trackCatalog,
  );
  const turn = new HeldTrackTurn(track, 0, 1);
  const heldAt = (xStuds: number): HeldTrackPose => ({ turn, xStuds, zStuds: 0, yPlates: 0 });

  expect({
    pellPastExactNumbers: PELL_DENOMINATOR > BigInt(ZETA16_EXACT_NUMBER_BOUND),
    heldOnIt: drawing.modelBlocker(noSolids, heldAt(0), NO_PLACEMENTS, NO_PLACEMENTS),
    heldAway: drawing.modelBlocker(noSolids, heldAt(FAR_STUDS), NO_PLACEMENTS, NO_PLACEMENTS),
  }).toEqual({
    pellPastExactNumbers: true,
    heldOnIt: {
      code: TRACK_REASON.crossesPiece,
      subjects: [trackPieceSubject(0, "Train Track 9V Straight")],
    },
    heldAway: null,
  });
});
