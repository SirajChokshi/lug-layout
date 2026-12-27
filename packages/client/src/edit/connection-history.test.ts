import {
  CandidatePoses,
  KernelMates,
  KernelSearchWorld,
  type WorldBody,
  type WorldModel,
} from "@brr/domain";
import type { Container } from "inversify";
import { expect, it } from "vitest";
import {
  layoutKernelForTests,
  sessionOf,
  sessionPinTables,
} from "../layout/layout-module.test-support.ts";
import { LAYOUT_LINK } from "../tokens.ts";
import { Editor } from "./editor.ts";
import {
  BASEPLATE_LDU,
  SPACING_Z_LDU,
  centreOf,
  displayBase,
  importUsersBricks,
  placeAt,
  siteOf,
  startAimedEditor,
} from "./aimed-editor.test-support.ts";

const BASES = 9;
const STUD_LDU = 20;
const BRICK_LDU = 24;
const MODULE_SITE = { x: 0, z: 2 * SPACING_Z_LDU + BASEPLATE_LDU };
const MODULE_STUDS = 32;
const MODULE_LAYERS = 3;
const MODULE_ATTEMPTS = 400;
const MODULE_SEED = 979_011;
const MODULE_COLOURS = [1, 2, 4, 14, 15];
const NO_TABLE = (): boolean => false;
const PROBE_WINDOW_CELLS = 2;
const PROBE_TURNS = 4;
const HISTORY_TIMEOUT_MS = 300_000;

interface Brick {
  readonly part: string;
  readonly across: number;
  readonly deep: number;
}

const MY_MODULE_BRICKS: ReadonlyArray<Brick> = [
  { part: "3001.dat", across: 4, deep: 2 },
  { part: "3003.dat", across: 2, deep: 2 },
  { part: "3004.dat", across: 2, deep: 1 },
  { part: "3700.dat", across: 2, deep: 1 },
];

function seeded(seed: number): (below: number) => number {
  let state = seed >>> 0;
  return (below) => {
    state = (Math.imul(state, 1_664_525) + 1_013_904_223) >>> 0;
    return state % below;
  };
}

function cell(layer: number, x: number, z: number): number {
  return (layer * MODULE_STUDS + x) * MODULE_STUDS + z;
}

function myModule(): ReadonlyArray<string> {
  const random = seeded(MODULE_SEED);
  const lines = ["1 2 0 0 0 1 0 0 0 1 0 0 0 1 3811.dat"];
  const filled = new Set<number>();
  for (let attempt = 0; attempt < MODULE_ATTEMPTS; attempt++) {
    const brick = MY_MODULE_BRICKS[random(MY_MODULE_BRICKS.length)];
    if (!brick) continue;
    const turned = random(2) === 1;
    const across = turned ? brick.deep : brick.across;
    const deep = turned ? brick.across : brick.deep;
    const layer = random(MODULE_LAYERS);
    const fromX = random(MODULE_STUDS - across + 1);
    const fromZ = random(MODULE_STUDS - deep + 1);
    let fits = true;
    let carried = layer === 0;
    for (let x = fromX; x < fromX + across; x++) {
      for (let z = fromZ; z < fromZ + deep; z++) {
        if (filled.has(cell(layer, x, z))) fits = false;
        if (layer > 0 && filled.has(cell(layer - 1, x, z))) carried = true;
      }
    }
    if (!fits || !carried) continue;
    for (let x = fromX; x < fromX + across; x++) {
      for (let z = fromZ; z < fromZ + deep; z++) filled.add(cell(layer, x, z));
    }
    const centreX = (fromX + across / 2) * STUD_LDU - (MODULE_STUDS * STUD_LDU) / 2;
    const centreZ = (fromZ + deep / 2) * STUD_LDU - (MODULE_STUDS * STUD_LDU) / 2;
    const colour = MODULE_COLOURS[random(MODULE_COLOURS.length)] ?? 4;
    const matrix = turned ? "0 0 1 0 1 0 -1 0 0" : "1 0 0 0 1 0 0 0 1";
    lines.push(
      `1 ${colour} ${centreX} ${-(layer + 1) * BRICK_LDU} ${centreZ} ${matrix} ${brick.part}`,
    );
  }
  return lines;
}

function selectEverything(editor: Editor): void {
  editor.chooseItem(null);
  editor.selectAll();
}

function keptSearchOf(container: Container): KernelSearchWorld {
  return sessionOf(container).search;
}

async function freshSearchOf(container: Container): Promise<KernelSearchWorld> {
  const session = sessionOf(container);
  const kept = session.search;
  const kernel = await layoutKernelForTests();
  const fresh = new KernelSearchWorld(kernel, () => performance.now());
  const keptShapes = kept.shapes;
  for (let shape = fresh.shapes.count; shape < keptShapes.count; shape++) {
    const from = keptShapes.firstSection(shape);
    const sections = Array.from({ length: keptShapes.sectionCount(shape) }, (_, k) => from + k);
    fresh.shapes.add(
      keptShapes.caps(shape),
      keptShapes.slides(shape),
      sections.map((s) => keptShapes.internedCode(s)),
      sections.map((s) => keptShapes.internedSize(s)),
      sections.map((s) => keptShapes.span(s)),
      keptShapes.groupName(shape),
      keptShapes.widest(shape, true),
      keptShapes.widest(shape, false),
    );
  }
  fresh.holes.open(sessionPinTables(session));
  const rebuilt = new Map<WorldBody, WorldBody>();
  const link = container.get(LAYOUT_LINK);
  for (const entry of link["journal"]) {
    if (entry.kind !== "facts") continue;
    const request = link["restaged"].get(entry)?.() ?? entry;
    if (request.kind !== "facts") continue;
    for (const { body, staged, stagedModel } of request.facts.bodies) {
      const held = session["body"](body);
      const again = fresh.body(session["shapedBody"](staged), session["shapedModel"](stagedModel));
      rebuilt.set(held, { ...again, model: held.model });
    }
  }
  const records = kept["records"];
  records.forEach((placed, id) => {
    if (!placed?.body) return;
    const body = rebuilt.get(placed.body);
    if (!body) throw new Error(`placement ${id}'s body isn't in the layout journal`);
    fresh.add(id, body, placed.pose, placed.item);
  });
  return fresh;
}

function matesOf(report: KernelMates): ReadonlyArray<string> {
  const engaged = report.engagement.length / Math.max(1, report.count);
  return Array.from({ length: report.count }, (_, k) =>
    [
      report.connector[k],
      report.partner[k],
      report.instance[k],
      report.partnerInstance[k],
      report.shape[k],
      report.partnerShape[k],
      report.gender[k],
      report.partnerGender[k],
      report.sourceMask[k],
      report.status[k],
      report.family[k],
      ...Array.from(report.engagement.subarray(k * engaged, (k + 1) * engaged)),
    ].join(" "),
  ).toSorted();
}

function proposalsOf(candidates: CandidatePoses): ReadonlyArray<string> {
  return Array.from(
    { length: candidates.count },
    (_, k) =>
      `${candidates.x[k]} ${candidates.z[k]} ${candidates.yPlates[k]} ${candidates.rot[k]} ${candidates.votes[k]}`,
  ).toSorted();
}

function answersOf(
  search: KernelSearchWorld,
  placed: ReadonlyArray<{
    readonly id: number;
    readonly connectors: WorldModel;
    readonly pose: {
      readonly x: number;
      readonly z: number;
      readonly yPlates: number;
      readonly rot: number;
    };
  }>,
): ReadonlyArray<string> {
  const report = new KernelMates();
  const candidates = new CandidatePoses();
  const lattice = new CandidatePoses();
  const solver = search["solver"];
  return placed.flatMap(({ id, connectors, pose }) => {
    search.evaluate(connectors, pose, report);
    const stranded = search.strandedByRemoval(new Set([id]), NO_TABLE);
    solver.rank(
      connectors,
      { ...pose, cells: PROBE_WINDOW_CELLS, plates: 1, turns: 1 },
      candidates,
    );
    solver.proposeMates(
      connectors,
      { ...pose, cells: PROBE_WINDOW_CELLS, plates: 1, turns: PROBE_TURNS },
      lattice,
    );
    return [
      `${id} mates ${matesOf(report).join(" | ")}`,
      `${id} strands ${JSON.stringify(stranded)}`,
      `${id} proposals ${proposalsOf(candidates).join(" | ")}`,
      `${id} lattice proposals ${proposalsOf(lattice).join(" | ")}`,
    ];
  });
}

async function divergence(container: Container): Promise<ReadonlyArray<string>> {
  const kept = keptSearchOf(container);
  const placed = kept["records"].flatMap((record, id) =>
    record ? [{ id, connectors: record.model, pose: record.pose }] : [],
  );
  const keptAnswers = answersOf(kept, placed);
  const fresh = answersOf(await freshSearchOf(container), placed);
  return keptAnswers.flatMap((answer, k) =>
    answer === fresh[k] ? [] : [`${answer}\n  fresh: ${fresh[k]}`],
  );
}

it(
  "answers like a placement search built fresh from the committed layout after every turn, nudge, drag, delete and undo of a user's nine display bases, their bricks and a user's own module, with the turned forms past the cache's budget",
  async () => {
    const { editor, backend, container } = await startAimedEditor();
    if (!(editor instanceof Editor)) throw new Error("the editor token is bound to another class");
    let time = 0;
    const tick = (): number => (time += 1000);
    for (let k = 0; k < BASES; k++) {
      const base = await importUsersBricks(editor, `my-display-base-${k}.ldr`, displayBase(k));
      const site = siteOf(k);
      await placeAt(editor, backend, base, site.x, site.z);
    }
    const brick = await importUsersBricks(editor, "my-red-brick.ldr", [
      "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    ]);
    const jumper = await importUsersBricks(editor, "my-jumper.ldr", [
      "1 14 0 -8 0 1 0 0 0 1 0 0 0 1 3794b.dat",
    ]);
    const brickAt = { x: centreOf(0).x, z: centreOf(0).z - BASEPLATE_LDU / 2 };
    const jumperAt = { x: centreOf(4).x + 2 * STUD_LDU, z: centreOf(4).z };
    await placeAt(editor, backend, brick, brickAt.x, brickAt.z);
    await placeAt(editor, backend, jumper, jumperAt.x, jumperAt.z);
    const divergences: string[] = [];
    const check = async (step: string): Promise<void> => {
      for (const found of await divergence(container)) divergences.push(`${step}: ${found}`);
    };
    await check("placed");

    selectEverything(editor);
    editor.rotate(tick());
    await check("turned once");
    selectEverything(editor);
    editor.rotate(tick());
    await check("turned twice");
    selectEverything(editor);
    editor.moveSelectionBy(STUD_LDU, 0, tick());
    await check("nudged");
    selectEverything(editor);
    const grab = { x: centreOf(4).x + STUD_LDU, z: centreOf(4).z };
    backend.aim(grab.x, grab.z);
    editor.selectDragStart(0, 0, false);
    backend.aim(grab.x + 2 * STUD_LDU, grab.z + STUD_LDU);
    editor.selectDragMove(0, 0);
    editor.selectDragEnd(0, 0, tick());
    await check("dragged");

    const module = await importUsersBricks(editor, "my-module.ldr", myModule());
    await placeAt(editor, backend, module, MODULE_SITE.x, MODULE_SITE.z);
    await check("module placed");
    const placedCount = editor.snapshot().placements;

    for (let turn = 0; turn < 3; turn++) {
      selectEverything(editor);
      editor.rotate(tick());
      await check(`turned with the module ${turn + 1}`);
    }
    selectEverything(editor);
    editor.deleteSelection(tick());
    await check("deleted");
    editor.undo(tick());
    await check("undone");
    editor.undo(tick());
    editor.undo(tick());
    await check("undone twice more");

    expect({ placements: placedCount, divergences }).toEqual({
      placements: BASES + 3,
      divergences: [],
    });
  },
  HISTORY_TIMEOUT_MS,
);
