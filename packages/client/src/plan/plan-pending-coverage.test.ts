import { planVerdict } from "./plan-verdict.ts";
import type { RpcPort } from "@brr/rpc";
import { Container } from "inversify";
import { expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { bindTestLayoutLoader, loopbackLayout } from "../layout/layout-module.test-support.ts";
import { LAYOUT_DRIVE, LAYOUT_LINK, LAYOUT_WORKER, PLAN_SERVICE } from "../tokens.ts";

async function plansOnHeldWorker() {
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
  const release = async () => {
    worker.holding = false;
    for (let round = 0; round < 200; round++) {
      for (const deliver of worker.queued.splice(0)) deliver();
      await new Promise((resolve) => setImmediate(resolve));
    }
  };
  return { plans, worker, release };
}

it("reports tables and aisles outside the room only after the layout worker checks them, keeping independent errors meanwhile", async () => {
  const { plans, worker, release } = await plansOnHeldWorker();
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 10_000,
    roomDepthMm: 8000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  const messages = () => plans.issues(planId).map((issue) => issue.message);

  worker.holding = true;
  plans.addTable(planId, {
    name: "Inside",
    rect: { x: 1000, z: 1000, width: 1600, depth: 800 },
    heightMm: 730,
  });
  plans.addTable(planId, {
    name: "Overlap",
    rect: { x: 2000, z: 1000, width: 1600, depth: 800 },
    heightMm: 730,
  });
  plans.addTable(planId, {
    name: "Outside",
    rect: { x: 9500, z: 3000, width: 1600, depth: 800 },
    heightMm: 730,
  });
  plans.addVenueItem(planId, "aisles", {
    name: "Lobby",
    rect: { x: 0, z: 7500, width: 800, depth: 1000 },
    side: "public",
  });
  const independent = ['Tables "Inside" and "Overlap" overlap.'];
  const outside = [
    'Table "Outside" is not inside the room.',
    'Aisle "Lobby" is not inside the room.',
  ];
  expect(messages()).toEqual(independent);
  expect(plans.unmeasuredCount(planId)).toBeGreaterThan(0);
  expect(planVerdict(plans, planId)).toMatchObject({
    kind: "toFix",
    tally: { errors: 1, warnings: 0 },
  });

  await release();
  expect(messages()).toEqual([independent[0], ...outside]);

  worker.holding = true;
  plans.addTable(planId, {
    name: "Later",
    rect: { x: 9500, z: 5000, width: 1600, depth: 800 },
    heightMm: 730,
  });
  expect(messages()).toEqual([independent[0], ...outside]);
  expect(planVerdict(plans, planId)).toMatchObject({
    kind: "toFix",
    tally: { errors: 3, warnings: 0 },
  });
  await release();
  expect(messages()).toEqual([
    independent[0],
    outside[0],
    'Table "Later" is not inside the room.',
    outside[1],
  ]);
});

it("gives a plan's first table its id while the table waits for the layout worker, so it's never taken for a full floor", async () => {
  const { plans, worker, release } = await plansOnHeldWorker();
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 10_000,
    roomDepthMm: 8000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  await release();
  const tableIds = () => plans.plans()[0]?.footprint.tables.map((table) => table.id);
  worker.holding = true;
  const added = plans.addNextTable(planId);
  const whileHeld = tableIds();
  await release();

  expect(added).not.toBeNull();
  expect({ whileHeld, released: tableIds() }).toEqual({ whileHeld: [], released: [added] });
});

it("stands tables added one after another side by side, not on one spot, while the first still waits for the layout worker", async () => {
  const { plans, worker, release } = await plansOnHeldWorker();
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 10_000,
    roomDepthMm: 8000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  await release();
  const trestle = plans.addTableType({
    name: "Club trestle",
    widthMm: 1829,
    depthMm: 762,
    heightMm: 740,
    owned: 4,
    color: "#b58b5a",
  });
  if (!trestle.ok) throw new Error("the club trestle type was refused");
  const tables = () => plans.plans()[0]?.footprint.tables;
  worker.holding = true;
  plans.addNextTable(planId, trestle.value);
  plans.addNextTable(planId, trestle.value);
  plans.addNextTable(planId);
  const whileHeld = tables()?.length;
  await release();

  expect({
    whileHeld,
    released: tables()?.map(({ rect, typeId }) => ({ ...rect, typeId })),
  }).toEqual({
    whileHeld: 0,
    released: [
      { x: 0, z: 0, width: 1829, depth: 762, typeId: trestle.value },
      { x: 1829, z: 0, width: 1829, depth: 762, typeId: trestle.value },
      { x: 3658, z: 0, width: 1829, depth: 762, typeId: trestle.value },
    ],
  });
});
