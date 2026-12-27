import { stat } from "node:fs/promises";
import { join } from "node:path";

const SOLID_CONTACT_ANSWERS = join(
  "packages",
  "test-fixtures",
  "solid-contact",
  "typescript-solid-answers.json.gz",
);
const REPLAYED_BY = "packages/client/src/layout/solid-contact-parity.test.ts";
const PARTS = [
  "ldraw:74746",
  "ldraw:53401",
  "ldraw:973p84",
  "ldraw:3816",
  "ldraw:3817",
  "ldraw:3820",
  "ldraw:3818",
  "ldraw:3819",
  "ldraw:3815",
  "ldraw:3626bp01",
  "ldraw:3624",
  "ldraw:973p1r",
];

export async function renderSolidContactAttribution(repoRoot: string): Promise<string> {
  await stat(join(repoRoot, SOLID_CONTACT_ANSWERS));
  return [
    "## Solid contact answers",
    "",
    `\`${SOLID_CONTACT_ANSWERS}\` is a golden record, replayed by \`${REPLAYED_BY}\`. It was recorded once, on main at layout protocol 31, while the TypeScript \`solidsCross\` still judged whether two posed part solids cross, and can't be written again; \`corrected\` was added to it later. It holds the solids the test poses and what the TypeScript test answered for each of the test's 5,675 cases. The solids are those of ${PARTS.length} parts of the standard bundle (${PARTS.map((part) => `\`${part}\``).join(", ")}) and the bundle's six stud solids, as the editor read them from the parts' meshes. The cases pose them at lattice and turned poses, coincident, against small boxes in their studs and bounds, and along rays through their own vertices and edge midpoints, and add boxes and triangle soups the test builds itself. The record is gzipped JSON, \`{ primitives, parts, answers, corrected }\`: a solid is its box and its triangles, a part also has its body's triangle count and its stud frames, and an answer is the case's label, a tab and two digits, the verdict as posed and the verdict with both solids moved rigidly together (1 crosses, 0 clear). \`corrected\` lists, by their place in the answers, the cases the TypeScript test called crossing only because its probe ray slipped through a gap in a part's surface, or because rounding put a face that lies on the other solid's surface inside it: the layout module answers clear for each, and none has a point inside both solids. The solids were derived from LDraw parts by the compiler and the editor: each part's triangles and box, modified from LDraw by flattening its sub-files into one mesh in the part's y-up frame.`,
    "",
    "| Input | Author | License |",
    "|---|---|---|",
    "| The LDraw files listed above | each file's author | each file's `!LICENSE` line |",
    "",
    "| File |",
    "|---|",
    `| \`${SOLID_CONTACT_ANSWERS}\` |`,
    "",
  ].join("\n");
}
