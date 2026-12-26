import { emptyFacts, PlanDelta } from "@brr/domain";
import type { RpcPort } from "@brr/rpc";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { bindTestLayoutLoader, loopbackLayout } from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_LINK, LAYOUT_WORKER, PLAN_SERVICE } from "../tokens.ts";
import { writeFullRebuild } from "./plan-producer.ts";
import { planVerdict } from "./plan-verdict.ts";

it("keeps a user's model in the displayed plan checks while the worker rechecks its movement, then shows the resolved or deleted state", async () => {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  bindTestLayoutLoader(container);
  const loopback = loopbackLayout();
  const worker = { holding: false, queued: [] as Array<() => void> };
  container.rebind(LAYOUT_WORKER).toConstantValue((): RpcPort => {
    const port = loopback.start();
    return {
      postMessage: (message, transfer) => port.postMessage(message, transfer),
      addEventListener: (type, listener) =>
        port.addEventListener(type, (event) => {
          const held = { data: structuredClone(event.data) };
          worker.queued.push(() => listener(held));
          if (!worker.holding)
            setImmediate(() => {
              if (!worker.holding) for (const deliver of worker.queued.splice(0)) deliver();
            });
        }),
      onFailure: () => undefined,
    };
  });
  container.rebind(LAYOUT_DRIVE).toConstantValue(loopback.drive);
  const layout = container.get(LAYOUT_LINK);
  const plans = container.get(PLAN_SERVICE);
  await layout.start();

  const shown = (planId: string) =>
    plans
      .displayedCoverage(planId)
      .rules.flatMap((rule) => rule.issues)
      .filter((issue) => issue.rule === "fit")
      .map((issue) => issue.message);
  const place = (x: number | null) => {
    const delta = new PlanDelta();
    writeFullRebuild(
      delta,
      x === null
        ? []
        : [
            {
              id: 1,
              order: 1,
              handle: { chunkKey: 5, slot: 2, x, z: 320, name: "My garden shed" },
              placeable: { id: "ldraw:3811", label: "my-shed.ldr" },
              box: { minX: x - 60, minY: 0, minZ: 280, maxX: x + 60, maxY: 96, maxZ: 360 },
              shape: null,
              carried: null,
              facts: emptyFacts(),
              meetings: new Float64Array(0),
            },
          ],
      null,
    );
    plans.apply(delta);
  };
  const release = async (planId: string) => {
    worker.holding = false;
    for (let round = 0; round < 100; round++) {
      for (const deliver of worker.queued.splice(0)) deliver();
      await new Promise((resolve) => setImmediate(resolve));
      plans.displayedCoverage(planId);
      if (round > 2 && worker.queued.length === 0 && plans.unmeasuredCount(planId) === 0) return;
    }
    throw new Error("plan checks did not settle");
  };

  const planId = plans.createPlan({
    name: "My room",
    roomWidthMm: 4000,
    roomDepthMm: 3000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  plans.addTable(planId, {
    name: "My table",
    rect: { x: 800, z: 0, width: 1600, depth: 1200 },
    heightMm: 750,
  });
  place(400);
  await release(planId);
  const initial = shown(planId);
  expect(initial).toEqual([expect.stringMatching(/^My garden shed.*overhangs the tables/u)]);

  worker.holding = true;
  place(440);
  expect(shown(planId)).toEqual(initial);
  expect(plans.unmeasuredCount(planId)).toBeGreaterThan(0);
  place(480);
  expect(shown(planId)).toEqual(initial);
  await release(planId);
  const moved = shown(planId);
  expect(moved).toEqual([expect.stringContaining("overhangs the tables")]);
  expect(moved).not.toEqual(initial);

  worker.holding = true;
  place(2400);
  expect(shown(planId)).toEqual(moved);
  await release(planId);
  expect(shown(planId)).toEqual([]);
  expect(plans.displayedCoverage(planId).verdict.kind).toBe("buildable");

  worker.holding = true;
  place(500);
  const pending = plans.displayedCoverage(planId);
  expect(plans.unmeasuredCount(planId)).toBeGreaterThan(0);
  expect(pending.verdict).toEqual(planVerdict(plans, planId));
  expect(pending.verdict.kind).toBe("toFix");

  const overlap = plans.addTable(planId, {
    name: "My overlapping table",
    rect: { x: 1000, z: 0, width: 1600, depth: 1200 },
    heightMm: 750,
  });
  const allShown = () =>
    plans
      .displayedCoverage(planId)
      .rules.flatMap((row) => row.issues)
      .map((issue) => issue.message);
  const overlapMessage = 'Tables "My table" and "My overlapping table" overlap.';
  expect(allShown()).toContain(overlapMessage);
  await release(planId);
  expect(shown(planId)).toHaveLength(1);

  worker.holding = true;
  place(510);
  plans.removeTable(planId, overlap);
  expect(allShown()).not.toContain(overlapMessage);
  expect(shown(planId)).toHaveLength(1);
  place(null);
  expect(shown(planId)).toEqual([]);
  await release(planId);

  place(520);
  await release(planId);
  expect(shown(planId)).toHaveLength(1);
  place(null);
  await release(planId);
  expect(shown(planId)).toEqual([]);

  place(560);
  await release(planId);
  const previousWorld = shown(planId);
  expect(previousWorld).toHaveLength(1);
  worker.holding = true;
  const regions = plans.plans().map((plan) => ({ ...plan, maxOverhangMm: plan.maxOverhangMm + 1 }));
  plans.open({ regions, activePlanId: planId, tableTypes: plans.tableTypes() });
  place(600);
  expect(shown(planId)).not.toEqual(previousWorld);
  await release(planId);
  expect(shown(planId)).toEqual([expect.stringContaining("overhangs the tables")]);
});
