import { emptyFacts, PlanDelta } from "@brr/domain";
import { STUD_LDU } from "@brr/math";
import { expect, it } from "vitest";
import { fixtureModel } from "../edit/fixture-model.test-support.ts";
import { HeldPlanCheck } from "../edit/held-plan-check.ts";
import { layoutKernelForTests, testLayoutVolumes } from "../layout/layout-module.test-support.ts";
import { LateLayoutWorker } from "./plan-late-answers.test-support.ts";
import { writeViewUpdate, type PlanModelSource } from "./plan-producer.ts";
import { PlanService } from "./plan-service.ts";
import { RecordingBackend } from "./plan-sync.test-support.ts";

const TABLE = { minX: 0, minZ: 0, maxX: 64 * STUD_LDU, maxZ: 32 * STUD_LDU };

interface Hall {
  readonly worker: LateLayoutWorker;
  readonly plans: PlanService;
  readonly planId: string;
  readonly told: { count: number };
  place(id: number, xStuds: number): void;
}

function shed(id: number, xStuds: number): PlanModelSource {
  const x = xStuds * STUD_LDU;
  return {
    id,
    order: id,
    handle: { chunkKey: 0, slot: id, x, z: 320, name: "My garden shed" },
    placeable: { id: "my-shed", label: "my-shed.ldr" },
    box: { minX: x - 80, minY: 0, minZ: 240, maxX: x + 80, maxY: 96, maxZ: 400 },
    shape: null,
    carried: null,
    facts: emptyFacts(),
    meetings: new Float64Array(0),
  };
}

async function hall(): Promise<Hall> {
  const worker = new LateLayoutWorker(await layoutKernelForTests());
  const plans = new PlanService(new RecordingBackend(), worker.layout);
  const delta = new PlanDelta();
  const { planId } = plans.drawTable(TABLE);
  const told = { count: 0 };
  plans.subscribe(() => told.count++);
  const place = (id: number, xStuds: number): void => {
    writeViewUpdate(delta, { removed: [], added: [shed(id, xStuds)] });
    plans.apply(delta);
  };
  place(1, 0);
  worker.answerEverything();
  plans.issues(planId);
  worker.answerEverything();
  told.count = 0;
  return { worker, plans, planId, told, place };
}

it("leaves a user's finished plan checks as they are while the layout worker answers about a model held over the table", async () => {
  const { worker, plans, planId, told } = await hall();
  const layout = testLayoutVolumes(await layoutKernelForTests());
  const check = new HeldPlanCheck(
    () => null,
    () => null,
    layout,
  );
  const kiosk = await fixtureModel("my-kiosk-with-chimney");
  const issues = plans.issues(planId);
  const unmeasured: number[] = [];
  const hintsAt = (xStuds: number) => {
    const ask = () => check.hintsFor(kiosk, xStuds * STUD_LDU, 320, 0, 0, plans.tableRegions());
    ask();
    unmeasured.push(plans.unmeasuredCount(planId));
    worker.answerEverything();
    return ask().map((hint) => hint.kind);
  };

  const hints = [32, 33, 64].map(hintsAt);

  expect(hints).toEqual([[], [], ["overhang"]]);
  expect(issues).toHaveLength(1);
  expect(plans.issues(planId)).toBe(issues);
  expect({ told: told.count, unmeasured }).toEqual({ told: 0, unmeasured: [0, 0, 0] });
});

it("tells the panels once when a model's answers change its plan, and not when they leave everything as it was", async () => {
  const { worker, plans, planId, told, place } = await hall();
  const answer = (which: number) => {
    told.count = 0;
    worker.answer(which);
    return {
      told: told.count,
      issues: plans.issueCount(planId),
      checking: plans.unmeasuredCount(planId) > 0,
    };
  };

  place(2, 20);
  worker.send();
  place(3, 64);
  worker.send();
  place(4, 40);
  worker.send();

  expect([answer(0), answer(0), answer(0)]).toEqual([
    { told: 0, issues: 1, checking: true },
    { told: 1, issues: 2, checking: true },
    { told: 1, issues: 2, checking: false },
  ]);
});
