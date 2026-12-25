import { CONNECTIVITY_LICENSE } from "@brr/schema/bundle";
import { stat } from "node:fs/promises";
import { join } from "node:path";
import type { ConnectivityLock } from "./fetch-ldraw.ts";
import { SHADOW_AUTHORS } from "./section-vocabulary.ts";

const USERS_DOUBLE_LINE = "packages/import/test-data/my-twin-line-yard.ldr";
const USERS_LICENSE = "Licensed under CC BY 4.0 : see CAreadme.txt";
const TESTS_AUTHOR = "lug-layout tests";
const NO_LICENSE_LINE = "(no !LICENSE line)";

interface GoldenRecord {
  readonly title: string;
  readonly file: string;
  readonly importedFile?: string;
  readonly prose: ReadonlyArray<string>;
  readonly inputs: ReadonlyArray<string>;
}

function goldenRecords({ source }: ConnectivityLock): ReadonlyArray<GoldenRecord> {
  const { repo, commit } = source;
  return [
    {
      title: "Excuse cases",
      file: "packages/test-fixtures/excuse-cases.json",
      prose: [
        `\`crates/brick-layout-wasm/src/excuse_cases.rs\`. It was recorded once, while the TypeScript excuses still existed, and can't be written again. Each entry is one call the placement search's kernel driver made to the layout module, with the words it staged and the answer the TypeScript excuses gave. The staged words carry what the editor derived from its models at load: cell volumes, part boxes, Technic holes and shafts, stud solids and connector origins, modified from LDraw by measuring them, and the snap shapes their connectors mate by.`,
        "When the layout module began building its own mate classes (#1571), the record's inputs were converted mechanically, not recorded again. Each of its 12 uploads of TypeScript class tables became a staging of the snap shapes those classes stand for into the module's shape mirror, and each body's connectors name their shape and gender instead of a class. The conversion was checked before it was committed: the staged shapes rebuild every uploaded table word for word, pair for pair and range for range, through the module's own mate classes, the module numbers every body connector with its recorded class, and every other call is unchanged. The TypeScript excuses' answers are untouched.",
      ],
      inputs: [
        `| LDCad Shadow Library, github.com/${repo} at ${commit} | ${SHADOW_AUTHORS} | ${CONNECTIVITY_LICENSE} |`,
        `| Brick Railroad shadow patches, \`tools/asset-pipeline/shadow-patches\` | Brick Railroad | ${CONNECTIVITY_LICENSE} |`,
        `| \`packages/import/test-data/terrain-module.ldr\` and the users' files and generated models the recording wrote | Brick Railroad | ${USERS_LICENSE} |`,
      ],
    },
    {
      title: "Road parity answers",
      file: "packages/test-fixtures/road-parity/typescript-road-answers.json.gz",
      prose: [
        `the road parity runs in \`packages/client/src/edit/editor.test.ts\`. It was recorded once, while the TypeScript road snap, road network and lift cover still existed (#1578's screening), and can't be written again. It holds 9 seeded runs, 330 steps in all: in each step the editor holds a palette road plate, a user's road file or a user's bricks, turns it, hovers it at a stud, and clicks, undoes or only hovers, and the record keeps what the editor showed and held afterwards (the settled hover, the road snap, the refusal, the placements and the road report). Its six lift runs were dropped when a lifting click began laying plates around the model, which the TypeScript lift cover never did. Its refusals in 37 steps of seeds 1, 2, 4, 6 and 8 were edited when a refused plate swap began naming what stops it (the locked layer, or the laid track a model would cross); no placement, snap, road report or pose changed. The road plates' names in 124 steps of all nine seeds were edited when a plate's colour began to be written in words (\`Dark_Bluish_Grey\` became \`Dark Bluish Grey\`), and nothing else in those steps changed. The record is gzipped JSON, \`{ road: [{ seed, span, answers }] }\`. What the hovers read was derived from LDraw parts by the editor: road cells, part boxes and connectors, modified from LDraw by measuring them.`,
      ],
      inputs: [
        `| The users' road files and bricks the runs import, written inline in \`packages/client/src/edit/editor.test.ts\` | ${TESTS_AUTHOR} | ${NO_LICENSE_LINE} |`,
      ],
    },
    {
      title: "Placement check answers",
      file: "packages/test-fixtures/placement-check/typescript-check-answers.json.gz",
      prose: [
        `\`packages/client/src/layout/placement-check-parity.test.ts\`. It was recorded once, on main at layout protocol 20, while the TypeScript placement search still made the per-pose check, and can't be written again. It holds the answers of two scenes built in \`packages/client/src/layout/placement-check-parity.test-support.ts\`: the naming test's world of generated bricks and jumpers, and a world of real Technic pins and holes, Technic bricks whose holes a pin could bridge, palette road plates (one raised three plates) and users' own files. In each scene the search holds a piece at seeded and fixed poses and records what \`check\` answered (the pose, votes, footing, the plate it rests on and the overlap it names), what a search of a window around a pose chose, and which model each placement overlaps. The record is gzipped JSON, \`[{ checks, searches, overlaps }]\`. What the checks read was derived from LDraw parts by the editor: cell volumes, part boxes, Technic features, stud solids and connectors, modified from LDraw by measuring them.`,
      ],
      inputs: [
        `| The users' files the scenes import, written inline in \`packages/client/src/layout/placement-check-parity.test-support.ts\` or read from \`packages/test-fixtures/user-files\` | ${TESTS_AUTHOR} | ${NO_LICENSE_LINE} |`,
      ],
    },
    {
      title: "Track parity answers",
      file: "packages/test-fixtures/track-parity/typescript-track-answers.json.gz",
      importedFile: USERS_DOUBLE_LINE,
      prose: [
        `the track parity runs in \`packages/client/src/edit/editor.test.ts\`. It was recorded once, on main at 70debeff while the TypeScript track network and the TypeScript clear-closure search still existed, with both standing in for the layout module's (the runs' record mode, in the first commit of the pull request that removed them), and can't be written again. It holds 10 seeded runs of 48 steps, except runs 6 and 8. Run 6 ends at step 17 and run 8 at step 12. Each of those steps is recorded again because a Smart track drag there now keeps the run it draws up to laid track where no switch or crossing fits. The runs end there because that new stop-short piece sends the seeded driver down a different path, so their later steps no longer match the recorded ones. Each run opens a user's hand-edited world: a 9V straight at the origin, two runs of straights whose ℤ[ζ₁₆] coefficients pass int32 and exact doubles (Pell convergents of √2), a run whose last straight is repeated so that three ends meet at one point, and a plain run. It then imports a user's own double line and a user's one-straight model, and in each step lays a palette track piece at an open end, drags a stroke with the track tool, places one of the users' models, scans the loop closer and closes a loop, undoes, or only hovers. The record keeps what the editor and the world's track network held afterwards: the laid track, its open ends, the placements, and the network's members, joins, open ends, the ends at each open end's point and every laid end's partner, plus the loops offered and the one closed. The record is gzipped JSON, \`[{ seed, answers }]\`. The track pieces' ends were derived from LDraw parts by the pipeline, modified from LDraw by measuring them.`,
      ],
      inputs: [
        `| \`${USERS_DOUBLE_LINE}\` | Brick Railroad tests | ${USERS_LICENSE} |`,
        `| The user's one-straight model and hand-edited world, written inline in \`packages/client/src/edit/editor.test.ts\` | ${TESTS_AUTHOR} | ${USERS_LICENSE} |`,
      ],
    },
    {
      title: "Closure parity answers",
      file: "packages/test-fixtures/track-drawing/typescript-closure-answers.json.gz",
      importedFile: USERS_DOUBLE_LINE,
      prose: [
        `\`packages/client/src/edit/smart-track.test.ts\`. It was first recorded on main at 6869a3e0 while the TypeScript clear-closure search still joined drawn strokes and Smart track runs (the test's record mode, in the first commit of the pull request that removed it). It was recorded again when Smart track began to keep the run a stroke draws up to laid track where no switch or crossing fits: only strokes that had laid nothing as blocked changed, each now laying that run and stopping short there. It was rewritten for #1692, where six strokes that had laid nothing now lay a switch on the stroke's side. It holds every blueprint of each track system the bundle draws, at four sizes and both hands, and the strokes a standalone track drawing draws with Smart track on: every stroke of \`packages/client/src/edit/stroke-corpus.test-support.ts\` on its layout, and aimed and seeded strokes on a line at the world's edge, runs of straights whose ℤ[ζ₁₆] coefficients pass int32 and exact doubles (Pell convergents of √2), a user's own double line laid as track, laid reversing-loop, passing-siding and double-oval blueprints, and a comb of short lines. For each stroke it keeps what the drawing showed and laid: the route's pieces, closure and blocker, the ghost's parts and colours, the pieces lifted and laid with their exact poses, and the open ends and joins afterwards. The record is gzipped JSON, \`{ blueprints, corpus, layouts }\`. The track pieces and their outlines were derived from LDraw parts by the pipeline, modified from LDraw by measuring them.`,
      ],
      inputs: [`| \`${USERS_DOUBLE_LINE}\` | Brick Railroad tests | ${USERS_LICENSE} |`],
    },
    {
      title: "Placement walk answers",
      file: "packages/test-fixtures/placement-walk/typescript-walk-answers.json.gz",
      prose: [
        `\`packages/client/src/layout/placement-walk-parity.test.ts\`. It was recorded once, on main at layout protocol 21, while the TypeScript placement search still walked the poses around the cursor, and can't be written again. It holds the walks that \`packages/client/src/layout/placement-walk-parity.test-support.ts\` aims in the two scenes built in \`packages/client/src/layout/placement-check-parity.test-support.ts\`: the naming test's world of generated bricks and jumpers, and a world of real Technic pins and holes, Technic bricks whose holes a pin could bridge, palette road plates, a user's sidings on laid track and users' own files. In each scene the search aims a held piece at seeded windows (the held turn, the turn probe and every turn, reaches from one to three studs, precise windows and wide ones), some with a model moving or two withdrawn, and advances each walk whole or a few pauses at a time, a pause being one reading of the clock between the walk's steps. Some walks have a model placed between their steps. It records what \`begin\` answered and what each advance answered (running, settled or stale, with the choice it left). The record is gzipped JSON, \`[{ scene, walks }]\`. What the walks read was derived from LDraw parts by the editor: cell volumes, part boxes, Technic features, stud solids, connectors and track ends, modified from LDraw by measuring them.`,
      ],
      inputs: [
        `| The users' files the scenes import, written inline in \`packages/client/src/layout/placement-check-parity.test-support.ts\` or read from \`packages/test-fixtures/user-files\` | ${TESTS_AUTHOR} | ${NO_LICENSE_LINE} |`,
      ],
    },
  ];
}

async function renderGoldenRecord(
  repoRoot: string,
  { title, file, importedFile, prose, inputs }: GoldenRecord,
): Promise<string> {
  await stat(join(repoRoot, file));
  if (importedFile !== undefined) await stat(join(repoRoot, importedFile));
  return [
    `## ${title}`,
    "",
    `\`${file}\` is a golden record, replayed by ${prose.join("\n\n")}`,
    "",
    "| Input | Author | License |",
    "|---|---|---|",
    "| The LDraw files listed above | each file's author | each file's `!LICENSE` line |",
    ...inputs,
    "",
    "| File |",
    "|---|",
    `| \`${file}\` |`,
    "",
  ].join("\n");
}

export async function renderGoldenRecordAttribution(
  repoRoot: string,
  connectivity: ConnectivityLock,
): Promise<ReadonlyArray<string>> {
  return Promise.all(
    goldenRecords(connectivity).map((record) => renderGoldenRecord(repoRoot, record)),
  );
}
