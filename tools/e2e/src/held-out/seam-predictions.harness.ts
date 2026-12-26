import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";
import { openBundle } from "./bundle.ts";
import {
  cursorAt,
  EditorPath,
  nearestPredicted,
  pairPoses,
  predictedMates,
  snapsToPredicted,
} from "./editor-pairs.ts";
import { blockPools, modulePair } from "./generator.ts";
import { startHeadlessEditor } from "./headless-editor.ts";
import { cachingFetch } from "./import-path.ts";
import { seamPredictions } from "./pair-scenario.ts";
import { poolCandidates } from "./pool-candidates.ts";

const REPO_ROOT = fileURLToPath(new URL("../../../../", import.meta.url));
const BUNDLE_ROOT =
  process.env["HELD_OUT_BUNDLE"] ?? join(REPO_ROOT, "tools/asset-pipeline/dist/bundle");
const RECORDS_ROOT = join(REPO_ROOT, ".cache/library-bake");
const LIBRARY_CONNECTORS_ROOT = join(REPO_ROOT, "tools/asset-pipeline/dist/library-connectors");
const LDRAW_CACHE = join(REPO_ROOT, ".cache/held-out/ldraw");
const PAIR_WITH_A_ROW_OF_EMPTY_HOLES = 1856337818;
const FOUR_STUDS_BACK = { along: -4, across: 0 };
const ORIGIN = 0;
const TIMEOUT_MS = 180_000;

it(
  "predicts the mate a pinned pair's lined-up empty holes make two studs past the cursor four studs back along the seam, with no pin/hole joint, and assist snaps exactly onto it",
  async () => {
    const bundle = await openBundle(BUNDLE_ROOT, RECORDS_ROOT, LIBRARY_CONNECTORS_ROOT);
    const fetchUrl = cachingFetch(LDRAW_CACHE);
    const pools = blockPools(
      await poolCandidates(bundle, fetchUrl),
      bundle.colors,
      bundle.producedColors,
    );
    const pair = modulePair(pools, PAIR_WITH_A_ROW_OF_EMPTY_HOLES);
    const { editor, backend, frame, clock, answered } = await startHeadlessEditor(
      BUNDLE_ROOT,
      bundle,
      fetchUrl,
    );
    const path = new EditorPath(editor, backend, frame, clock, answered);
    path.snapRoads(false);
    const subject = await path.importModel({
      name: pair.subject.names.file,
      text: pair.subject.text,
    });
    const partner = await path.importModel({
      name: pair.partner.names.file,
      text: pair.partner.text,
    });
    await path.hold(subject);
    const subjectPose = (await path.step(ORIGIN, ORIGIN, true)).committed;
    if (!subjectPose) throw new Error("the pinned module was refused on the empty table");
    const seam = pairPoses(path, pair.partnerOffset, pair.alongEdge, subject, subjectPose, partner);
    await path.hold(partner);
    path.setMode("assist");
    const cursor = cursorAt(seam, FOUR_STUDS_BACK);
    const step = await path.step(cursor.x, cursor.z, false);
    const neighbourhood = step.hover?.assistNeighbourhood;
    if (!neighbourhood) throw new Error("the held partner has no assist neighbourhood");
    const mates = predictedMates(seamPredictions(pair, pair.seamCells - 1), seam);
    const target = nearestPredicted(FOUR_STUDS_BACK, mates, neighbourhood);

    expect({
      cursor: { x: cursor.x, z: cursor.z },
      reach: neighbourhood.ldu,
      target,
      snapsExactlyOntoIt: target !== null && snapsToPredicted(step, target),
    }).toEqual({
      cursor: { x: 640, z: 80 },
      reach: 60,
      target: { along: -6, joints: 0, pose: { x: 640, z: 120, yPlates: 0, rot: 0 } },
      snapsExactlyOntoIt: true,
    });
  },
  TIMEOUT_MS,
);
