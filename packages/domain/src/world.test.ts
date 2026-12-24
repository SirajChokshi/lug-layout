import { CHUNK_LDU } from "@brr/math";
import { decode } from "@brr/schema/decode";
import { GROUP_ID_MAX, PlacementRecordV2 } from "@brr/schema/world";
import { describe, expect, it } from "vitest";
import { SLOT_GROUPED, SLOT_LIVE, World, groupAt } from "./world.ts";

function groupOf(n: number): number | null {
  if (n % 3 === 0) return null;
  return n % 3 === 1 ? 0 : GROUP_ID_MAX - n;
}

describe("World.remove", () => {
  it("frees the slot for the next add in that chunk and makes the old handle stale", () => {
    const world = new World();
    const first = world.add(7, 1, 40, 60, 0, 1, 0, null);
    const second = world.add(8, 2, 80, 60, 0, 2, 0, null);
    world.remove(first);

    expect(first.live).toBe(false);
    expect(() => first.x).toThrow(/stale/u);
    expect(() => world.remove(first)).toThrow(/stale/u);

    const third = world.add(9, 3, 100, 20, 1, 3, 0, null);
    expect(third.slot).toBe(first.slot);
    expect(first.live).toBe(false);
    expect([third.refId, third.x, third.z, third.yPlates, third.rot]).toEqual([9, 100, 20, 1, 3]);
    expect([second.refId, second.x, second.rot]).toEqual([8, 80, 2]);
    expect(world.size).toBe(2);
  });

  it("leaves a removed slot in the chunk view without the live flag", () => {
    const world = new World();
    const kept = world.add(1, 0, 20, 20, 0, 0, 0, null);
    const removed = world.add(2, 0, 40, 20, 0, 0, 0, null);
    world.remove(removed);
    const [view] = world.chunks();

    expect(view?.count).toBe(2);
    expect(view?.liveCount).toBe(1);
    expect((view?.flags[kept.slot] ?? 0) & SLOT_LIVE).toBe(SLOT_LIVE);
    expect((view?.flags[removed.slot] ?? 0) & SLOT_LIVE).toBe(0);
  });

  it("refuses a handle from another world", () => {
    const world = new World();
    world.add(1, 0, 20, 20, 0, 0, 0, null);
    const foreign = new World().add(1, 0, 20, 20, 0, 0, 0, null);

    expect(() => world.remove(foreign)).toThrow(/another world/u);
  });
});

describe("World.add", () => {
  it("keeps every placement and handle in a chunk that grows, including slots freed before it grew", () => {
    const world = new World();
    world.add(1, 0, 20, 20, 0, 0, 0, null);
    const freed = world.add(2, 0, 40, 20, 0, 0, 0, null);
    world.remove(freed);
    const poses = Array.from(
      { length: 200 },
      (_, n): [number, number, number, number, number, number, number, number | null] => [
        n + 10,
        n % 7,
        20 * (n % 32),
        20 * (n >> 5),
        n,
        n % 4,
        (n * 331) % 65_536,
        groupOf(n),
      ],
    );
    const handles = poses.map(([refId, colorId, x, z, yPlates, rot, layer, group]) =>
      world.add(refId, colorId, x, z, yPlates, rot, layer, group),
    );
    const [removed] = handles.splice(4, 1);
    if (removed) world.remove(removed);
    poses.splice(4, 1);
    const [view] = world.chunks();

    expect(world.size).toBe(200);
    expect(view?.liveCount).toBe(200);
    expect(handles[0]?.slot).toBe(freed.slot);
    expect([freed.live, removed?.live]).toEqual([false, false]);
    expect(
      handles.map((handle) => [
        handle.refId,
        handle.colorId,
        handle.x,
        handle.z,
        handle.yPlates,
        handle.rot,
        handle.layer,
        handle.group,
      ]),
    ).toEqual(poses);
  });

  it("refuses a layer that isn't a 16-bit layer id or a group that isn't a 32-bit group id", () => {
    const world = new World();

    for (const layer of [-1, 65_536, 1.5]) {
      expect(() => world.add(1, 0, 20, 20, 0, 0, layer, null)).toThrow(/not a layer id/u);
    }
    for (const group of [-1, GROUP_ID_MAX + 1, 1.5]) {
      expect(() => world.add(1, 0, 20, 20, 0, 0, 0, group)).toThrow(/not a group id/u);
    }
    expect(world.size).toBe(0);
  });

  it("holds exactly the poses a saved world's placement record accepts", () => {
    const poses = [
      { x: 0, z: 0, yPlates: 0, rot: 0 },
      { x: -2_560, z: 40, yPlates: -3, rot: 3 },
      { x: 2 ** 31 - 8, z: 0, yPlates: 0, rot: 0 },
      { x: 2 ** 31 + 12, z: 0, yPlates: 0, rot: 0 },
      { x: 10, z: 0, yPlates: 0, rot: 0 },
      { x: 0, z: -5, yPlates: 0, rot: 0 },
      { x: 249, z: 41, yPlates: 7, rot: 0 },
      { x: 20.5, z: 0, yPlates: 0, rot: 0 },
      { x: 0, z: 0, yPlates: 2 ** 15, rot: 0 },
      { x: 0, z: 0, yPlates: 0.5, rot: 0 },
      { x: 0, z: 0, yPlates: 0, rot: 4 },
    ];

    const verdicts = poses.map((pose) => {
      const world = new World();
      let held = true;
      try {
        world.add(1, 0, pose.x, pose.z, pose.yPlates, pose.rot, 0, null);
      } catch {
        held = false;
      }
      const record = { ref: "ldraw:3811", color: 2, ...pose };
      return { pose, held, saved: decode(PlacementRecordV2, record, "placement").ok };
    });

    expect(verdicts.filter(({ held, saved }) => held !== saved)).toEqual([]);
    expect(verdicts.map(({ held }) => held)).toEqual([
      true,
      true,
      true,
      false,
      true,
      true,
      true,
      false,
      false,
      false,
      false,
    ]);
  });
});

describe("World.has", () => {
  it("finds a live placement only by its whole record, and not once it is removed", () => {
    const world = new World();
    const kept = world.add(7, 1, -640, 1280, 2, 3, 0, null);
    const removed = world.add(7, 1, 40, 60, 0, 0, 0, null);
    world.remove(removed);

    expect([
      world.has(7, 1, -640, 1280, 2, 3),
      world.has(8, 1, -640, 1280, 2, 3),
      world.has(7, 2, -640, 1280, 2, 3),
      world.has(7, 1, -620, 1280, 2, 3),
      world.has(7, 1, -640, 1280, 1, 3),
      world.has(7, 1, -640, 1280, 2, 0),
      world.has(7, 1, 40, 60, 0, 0),
      world.has(7, 1, 2 ** 40, 0, 0, 0),
    ]).toEqual([true, false, false, false, false, false, false, false]);
    expect(kept.live).toBe(true);
  });
});

describe("World.regroup", () => {
  it("retags a placement in place, keeping its handle, pose and live flag, and can take the tag off again", () => {
    const world = new World();
    const handle = world.add(5, 1, 60, 20, 2, 3, 4, null);
    const neighbour = world.add(6, 1, 80, 20, 0, 0, 0, 9);

    world.regroup(handle, 0);
    const [grouped] = world.chunks();
    const tagged = {
      group: handle.group,
      viewed: grouped ? groupAt(grouped, handle.slot) : undefined,
      flags: grouped?.flags[handle.slot],
    };
    world.regroup(handle, null);
    const [ungrouped] = world.chunks();

    expect(tagged).toEqual({ group: 0, viewed: 0, flags: SLOT_LIVE | SLOT_GROUPED });
    expect({
      live: handle.live,
      pose: [handle.refId, handle.x, handle.z, handle.yPlates, handle.rot, handle.layer],
      group: handle.group,
      viewed: ungrouped ? groupAt(ungrouped, handle.slot) : undefined,
      neighbour: neighbour.group,
    }).toEqual({ live: true, pose: [5, 60, 20, 2, 3, 4], group: null, viewed: null, neighbour: 9 });
  });

  it("refuses a stale handle or a group id out of range, and leaves the tag as it was", () => {
    const world = new World();
    const kept = world.add(1, 0, 20, 20, 0, 0, 0, 3);
    const removed = world.add(2, 0, 40, 20, 0, 0, 0, null);
    world.remove(removed);

    expect(() => world.regroup(removed, 1)).toThrow(/stale/u);
    expect(() => world.regroup(kept, GROUP_ID_MAX + 1)).toThrow(/not a group id/u);
    expect(kept.group).toBe(3);
  });
});

function liveOf(world: World, index: number) {
  const view = world.liveChunk(index);
  if (!view) throw new Error(`no chunk ${index}`);
  const slots = Array.from({ length: view.count }, (_, slot) => slot);
  return {
    view,
    liveCount: view.liveCount,
    models: slots
      .filter((slot) => ((view.flags[slot] ?? 0) & SLOT_LIVE) !== 0)
      .map((slot) => [view.refId[slot], view.x[slot], view.z[slot]]),
  };
}

describe("World.liveChunk", () => {
  it("keeps one view per chunk and shows a model added in a new chunk, a chunk whose last model is removed, and a chunk grown past its first slots", () => {
    const world = new World();
    expect(world.chunkCount()).toBe(0);
    expect(world.liveChunk(0)).toBeUndefined();

    const first = world.add(1, 0, 20, 20, 0, 0, 0, null);
    const kept = world.liveChunk(0);
    expect(liveOf(world, 0)).toMatchObject({ liveCount: 1, models: [[1, 20, 20]] });

    world.add(2, 0, 20 + 2 * CHUNK_LDU, 20 - CHUNK_LDU, 0, 0, 0, null);
    expect(world.chunkCount()).toBe(2);
    expect(liveOf(world, 1)).toMatchObject({
      liveCount: 1,
      models: [[2, 20 + 2 * CHUNK_LDU, 20 - CHUNK_LDU]],
    });
    expect(world.liveChunk(1)?.key).toBe(world.chunks()[1]?.key);

    const grown = [first];
    for (let k = 1; k < 9; k++) grown.push(world.add(10 + k, 0, 20 + 40 * k, 60, 0, 0, 0, null));
    expect(world.liveChunk(0)).toBe(kept);
    expect(liveOf(world, 0)).toMatchObject({
      liveCount: 9,
      models: grown.map((handle) => [handle.refId, handle.x, handle.z]),
    });

    for (const handle of grown) world.remove(handle);
    expect(world.liveChunk(0)).toBe(kept);
    expect(liveOf(world, 0)).toMatchObject({ liveCount: 0, models: [] });
    expect(liveOf(world, 1)).toMatchObject({ liveCount: 1 });

    world.add(3, 0, 100, 100, 0, 0, 0, null);
    expect(world.liveChunk(0)).toBe(kept);
    expect(liveOf(world, 0)).toMatchObject({ liveCount: 1, models: [[3, 100, 100]] });
  });
});
