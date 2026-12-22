import { stat } from "node:fs/promises";
import { join } from "node:path";

const PLACEMENT_WALK_ANSWERS = join(
  "packages",
  "test-fixtures",
  "placement-walk",
  "typescript-walk-answers.json.gz",
);
const REPLAYED_BY = "packages/client/src/layout/placement-walk-parity.test.ts";
const WALKS = "packages/client/src/layout/placement-walk-parity.test-support.ts";
const SCENES = "packages/client/src/layout/placement-check-parity.test-support.ts";
const SCENES_AUTHOR = "lug-layout tests";
const SCENES_LICENSE = "(no !LICENSE line)";

export async function renderPlacementWalkAttribution(repoRoot: string): Promise<string> {
  await stat(join(repoRoot, PLACEMENT_WALK_ANSWERS));
  return [
    "## Placement walk answers",
    "",
    `\`${PLACEMENT_WALK_ANSWERS}\` is a golden record, replayed by \`${REPLAYED_BY}\`. It was recorded once, on main at layout protocol 21, while the TypeScript placement search still walked the poses around the cursor, and can't be written again. It holds the walks that \`${WALKS}\` aims in the two scenes built in \`${SCENES}\`: the naming test's world of generated bricks and jumpers, and a world of real Technic pins and holes, Technic bricks whose holes a pin could bridge, palette road plates, a user's sidings on laid track and users' own files. In each scene the search aims a held piece at seeded windows (the held turn, the turn probe and every turn, reaches from one to three studs, precise windows and wide ones), some with a model moving or two withdrawn, and advances each walk whole or a few pauses at a time, a pause being one reading of the clock between the walk's steps. Some walks have a model placed between their steps. It records what \`begin\` answered and what each advance answered (running, settled or stale, with the choice it left). The record is gzipped JSON, \`[{ scene, walks }]\`. What the walks read was derived from LDraw parts by the editor: cell volumes, part boxes, Technic features, stud solids, connectors and track ends, modified from LDraw by measuring them.`,
    "",
    "| Input | Author | License |",
    "|---|---|---|",
    "| The LDraw files listed above | each file's author | each file's `!LICENSE` line |",
    `| The users' files the scenes import, written inline in \`${SCENES}\` or read from \`packages/test-fixtures/user-files\` | ${SCENES_AUTHOR} | ${SCENES_LICENSE} |`,
    "",
    "| File |",
    "|---|",
    `| \`${PLACEMENT_WALK_ANSWERS}\` |`,
    "",
  ].join("\n");
}
