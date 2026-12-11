import { stat } from "node:fs/promises";
import { join } from "node:path";

const PLACEMENT_CHECK_ANSWERS = join(
  "packages",
  "test-fixtures",
  "placement-check",
  "typescript-check-answers.json.gz",
);
const REPLAYED_BY = "packages/client/src/layout/placement-check-parity.test.ts";
const SCENES = "packages/client/src/layout/placement-check-parity.test-support.ts";
const SCENES_AUTHOR = "lug-layout tests";
const SCENES_LICENSE = "(no !LICENSE line)";

export async function renderPlacementCheckAttribution(repoRoot: string): Promise<string> {
  await stat(join(repoRoot, PLACEMENT_CHECK_ANSWERS));
  return [
    "## Placement check answers",
    "",
    `\`${PLACEMENT_CHECK_ANSWERS}\` is a golden record, replayed by \`${REPLAYED_BY}\`. It was recorded once, on main at layout protocol 20, while the TypeScript placement search still made the per-pose check, and can't be written again. It holds the answers of two scenes built in \`${SCENES}\`: the naming test's world of generated bricks and jumpers, and a world of real Technic pins and holes, Technic bricks whose holes a pin could bridge, palette road plates (one raised three plates) and users' own files. In each scene the search holds a piece at seeded and fixed poses and records what \`check\` answered (the pose, votes, footing, the plate it rests on and the overlap it names), what a search of a window around a pose chose, and which model each placement overlaps. The record is gzipped JSON, \`[{ checks, searches, overlaps }]\`. What the checks read was derived from LDraw parts by the editor: cell volumes, part boxes, Technic features, stud solids and connectors, modified from LDraw by measuring them.`,
    "",
    "| Input | Author | License |",
    "|---|---|---|",
    "| The LDraw files listed above | each file's author | each file's `!LICENSE` line |",
    `| The users' files the scenes import, written inline in \`${SCENES}\` or read from \`packages/test-fixtures/user-files\` | ${SCENES_AUTHOR} | ${SCENES_LICENSE} |`,
    "",
    "| File |",
    "|---|",
    `| \`${PLACEMENT_CHECK_ANSWERS}\` |`,
    "",
  ].join("\n");
}
