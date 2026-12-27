import { LAYOUT_ASK, MateReport, placementChoice } from "@brr/domain";
import { afterEach, expect, it, vi } from "vitest";
import { RESTS_ON_TABLE_Y_PLATES } from "../edit/cursor-pick.ts";
import { chosen } from "../edit/editor-choice.test-support.ts";
import { trackToolId } from "../edit/track-edit-session.ts";
import { addLeftJoints, JointsByPartner, PartnerCounts } from "../placement/left-joins.ts";
import { LAYOUT_LINK } from "../tokens.ts";
import { isLayoutPending } from "./layout-link.ts";
import { editorOn, settle, type Wire } from "./layout-worker-boundary.test-support.ts";

const BASEPLATE = "ldraw:3811@2";
const ROAD = "ldraw:44336p04@72";
const SPAN = 640;
const SHIFTS: ReadonlyArray<readonly [number, number]> = [
  [20, 0],
  [80, 140],
  [0, -400],
  [0, -600],
  [0, -800],
  [200, -700],
  [-640, 0],
  [640, 0],
  [0, 640],
  [320, 320],
  [0, -760],
  [0, -840],
  [0, -880],
  [1280, 0],
];

const joints = (counts: PartnerCounts): Array<[number, number]> =>
  Array.from({ length: counts.size }, (_, k) => [counts.partnerAt(k), counts.countAt(k)]);

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("answers a group's checks in one request exactly as checking each model alone does, over track, roads and other models", async () => {
  const wires: Wire[] = [];
  const { editor, backend, container } = await editorOn(wires, true);
  const link = container.get(LAYOUT_LINK);
  const frames = async (): Promise<void> => {
    for (let k = 0; k < 3; k++) {
      await settle(wires);
      editor["frameWork"](performance.now());
    }
    await settle(wires);
  };
  const finished = async <T>(pending: Promise<T>): Promise<T> => {
    const done = { value: false };
    void pending.finally(() => {
      done.value = true;
    });
    while (!done.value) {
      await frames();
      await new Promise((resolve) => setTimeout(resolve, 1));
    }
    return pending;
  };
  const shed = [
    "0 My custom shed",
    "0 Name: my-custom-shed.ldr",
    "1 4 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "1 14 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "",
  ].join("\n");
  expect(
    await finished(
      editor.importModelFile({ name: "my-custom-shed.ldr", bytes: new TextEncoder().encode(shed) }),
    ),
  ).toBe(true);
  const item = editor.snapshot().modelImport?.item;
  if (!item) throw new Error("the custom shed didn't import");
  const put = async (id: string, spots: ReadonlyArray<readonly [number, number]>) => {
    await finished(chosen(editor, id));
    for (const [x, z] of spots) {
      backend.aim(x, z);
      editor.pointerMove(0, 0);
      await frames();
      editor.click(0, 0, 0);
      await frames();
    }
    editor.chooseItem(null);
    await frames();
  };
  await put(BASEPLATE, [
    [0, 0],
    [SPAN, 0],
    [2 * SPAN, 0],
    [0, SPAN],
  ]);
  await put(ROAD, [
    [SPAN, SPAN],
    [2 * SPAN, SPAN],
  ]);
  await put(item, [
    [80, 80],
    [SPAN + 80, 80],
  ]);
  editor.chooseItem(trackToolId("ldraw:74746"));
  backend.aim(-800, -800);
  editor.pointerMove(0, 0);
  editor.dragStart(0, 0);
  for (let step = 1; step <= 12; step++) {
    backend.aim(-800 + step * 200, -800);
    editor.dragMove(0, 0);
  }
  editor.dragEnd(0, 0, 0);
  await frames();
  editor.chooseItem(null);
  await frames();

  const settled = async <T>(run: () => T): Promise<T> => {
    for (;;) {
      try {
        return run();
      } catch (error) {
        if (!isLayoutPending(error)) throw error;
        await settle(wires);
      }
    }
  };
  const models = Array.from(editor["placed"].models());
  const groups = [
    models.filter(({ handle }) => handle.x < 2 * SPAN && handle.z < SPAN),
    models.filter(({ handle }) => handle.z >= SPAN),
    models.filter(({ placeable }) => placeable.id === item),
    models,
  ];
  const asked: number[] = [];
  const ask = link.ask.bind(link);
  link.ask = (op) => {
    asked.push(op);
    return ask(op);
  };
  const together: Array<string | null> = [];
  const alone: Array<string | null> = [];
  const search = editor["search"];
  const mates = new MateReport();
  const before = new JointsByPartner();
  const after = new JointsByPartner();
  const left = new PartnerCounts();
  const { overlap } = placementChoice();
  const leftTogether: Array<Array<[number, number]>> = [];
  const leftAlone: Array<Array<[number, number]>> = [];
  const liftTogether: Array<[boolean, number]> = [];
  const liftAlone: Array<[boolean, number]> = [];
  for (const group of groups) {
    editor.selectPlacements(group.map(({ handle }) => handle));
    await frames();
    const edit = await settled(() => editor["groupEdit"](editor["selection"].acting, "move"));
    for (const [dx, dz] of SHIFTS) {
      const targets = {
        modelPoses: edit.models.map(({ pose }) => ({ ...pose, x: pose.x + dx, z: pose.z + dz })),
        piecePoses: [],
      };
      together.push((await settled(() => editor["groupRefusal"](edit, targets)))?.reason ?? null);
      const refusal = await settled(() =>
        editor["search"].withdrawn(editor["searchIdsOf"](edit.exempt), () =>
          editor["firstRefusal"](edit, targets.modelPoses, new Set()),
        ),
      );
      alone.push(refusal?.reason ?? null);
      const withheld = editor["heldSearchIds"](edit.exempt);
      leftTogether.push(
        await settled(() => {
          editor["countLeftJoints"](edit, targets.modelPoses);
          return joints(editor["leftJoints"]);
        }),
      );
      leftAlone.push(
        await settled(() =>
          search.withdrawn(withheld, () => {
            left.clear();
            edit.models.forEach((member, index) => {
              const target = targets.modelPoses[index];
              if (!member.model || !target) return;
              const { model } = editor["connectedOf"](member.placeable);
              search.evaluate(model, member.model.handle, mates);
              const was = before.count(mates);
              search.evaluate(model, target, mates);
              addLeftJoints(was, after.count(mates), left);
            });
            return joints(left);
          }),
        ),
      );
      await settled(() => editor["liftedGroup"](edit, targets));
      const answers = editor["groupLiftAnswers"];
      answers.at = 0;
      edit.models.forEach(() => {
        const accepted = answers.next() === 1;
        answers.overlap(overlap);
        liftTogether.push([accepted, overlap.owner]);
      });
      liftAlone.push(
        ...(await settled(() =>
          search.withdrawn(withheld, () =>
            edit.models.map((member, index): [boolean, number] => {
              const target = targets.modelPoses[index] ?? member.pose;
              const accepted = search.accepts(
                editor["connectedOf"](member.placeable),
                target,
                RESTS_ON_TABLE_Y_PLATES,
                overlap,
              );
              return [accepted, overlap.owner];
            }),
          ),
        )),
      );
    }
  }
  expect(together).toEqual(alone);
  expect(together).toContain(null);
  expect(together.some((reason) => reason?.includes("Track"))).toBe(true);
  expect(leftTogether).toEqual(leftAlone);
  expect(leftTogether.some((counts) => counts.length > 0)).toBe(true);
  expect(liftTogether).toEqual(liftAlone);
  expect(liftTogether.some(([accepted]) => !accepted)).toBe(true);
  expect(asked).toContain(LAYOUT_ASK.groupCheck);
  expect(asked).toContain(LAYOUT_ASK.groupAccepts);
  expect(asked).toContain(LAYOUT_ASK.groupEvaluate);
}, 240_000);
