import {
  KernelTrackNetwork,
  LAID_TRACK_OWNER,
  WORLD_NETWORK_FRAME,
  type NetworkMember,
} from "@brr/domain";
import { pose16, zeta16 } from "@brr/math";
import { allocationWindows } from "@brr/config/allocation";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { getHeapStatistics } from "node:v8";
import { expect, it } from "vitest";
import { typedArraysConstructedDuring } from "../connect/typed-arrays.test-support.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";
import { TrackNetworkService } from "./track-network.ts";

const OWNER = 7;
const PIECE = 0;
const WARM_REINSERTS = 100;
const MEASURED_REINSERTS = 1_000;
const WINDOW_CALLS = 4_000;
const WARM_WINDOWS = 4;
const MEASURED_WINDOWS = 10;
const OWNER_CASES = [
  ["a placed model's owner", OWNER],
  ["the laid track owner, 0xffffffff", LAID_TRACK_OWNER],
] as const;
const OWNERS_A_CYCLE = 500;
const PIECES_AN_OWNER = 4;
const MAX_CYCLES = 40;
const SETTLED_REPEATS = 4;
const LAID_PIECES = 64;
const WARM_SYNCS = 20;
const MEASURED_SYNCS = 200;
const TEMPLATE: NetworkMember = {
  owner: OWNER,
  piece: PIECE,
  instance: 0,
  frame: WORLD_NETWORK_FRAME,
  yPlates: 0,
  ownerFrame: pose16(zeta16([3n, 0n, 0n, 0n, 5n, 0n, 0n, 0n]), 4),
  placement: pose16(zeta16([2n, 0n, 0n, 0n, 1n, 0n, 0n, 0n]), 0),
  ends: [
    { pose: pose16(zeta16([0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0), risePlates: 0 },
    { pose: pose16(zeta16([4n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 8), risePlates: 0 },
  ],
};

async function moduleKernel() {
  return layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
}

async function moduleNetwork(): Promise<KernelTrackNetwork> {
  return new KernelTrackNetwork(await moduleKernel());
}

function collectOrThrow(): () => void {
  const collect = globalThis.gc;
  if (!collect) throw new Error("run the allocation tests with --expose-gc");
  return collect;
}

async function nextTask(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

for (const [who, owner] of OWNER_CASES) {
  it(`encodes, looks up, withdraws and puts back, then removes a track piece of ${who} in the layout module's network, constructing no typed array from equal but new member objects and allocating nothing from the same one once warm`, async () => {
    const network = await moduleNetwork();
    const collect = collectOrThrow();
    const template: NetworkMember = { ...TEMPLATE, owner };
    const same: NetworkMember = { ...template };
    const reinsertNew = (): void => {
      network.remove(owner, PIECE);
      network.insert({ ...template });
      network.withdrawOwner(owner);
      network.insert({ ...template });
    };
    const reinsertSame = (): void => {
      network.accepts(same);
      network.remove(owner, PIECE);
      network.insert(same);
      network.withdrawOwner(owner);
      network.insert(same);
    };
    network.insert({ ...template });
    for (let warm = 0; warm < WARM_REINSERTS; warm++) reinsertNew();
    const constructed = await typedArraysConstructedDuring(() => {
      for (let call = 0; call < MEASURED_REINSERTS; call++) reinsertNew();
    });
    collect();
    const windows = allocationWindows(reinsertSame, {
      windowCalls: WINDOW_CALLS,
      warmWindows: WARM_WINDOWS,
      windows: MEASURED_WINDOWS,
    });
    const accepted = network.accepts(same);
    network.withdrawOwner(owner);
    const withdrawn = { members: network.memberCount, live: network.liveMembers().length };
    network.insert(same);
    const putBack = { members: network.memberCount, live: network.liveMembers().length };
    const removed = network.removeOwner(owner);

    expect({
      constructed,
      windows,
      accepted,
      withdrawn,
      putBack,
      removed,
      left: { members: network.memberCount, live: network.liveMembers().length },
    }).toEqual({
      constructed: 0,
      windows: Array.from({ length: MEASURED_WINDOWS }, () => ({
        young: 0,
        old: 0,
        collections: 0,
      })),
      accepted: true,
      withdrawn: { members: 0, live: 0 },
      putBack: { members: 1, live: 1 },
      removed: 1,
      left: { members: 0, live: 0 },
    });
  }, 120_000);
}

for (const [who, owner] of OWNER_CASES) {
  it(`lets the layout module's network forget ${who}'s members once that owner is removed, so they can be collected`, async () => {
    const network = await moduleNetwork();
    const collect = collectOrThrow();
    const insertedAndRemoved = (): WeakRef<NetworkMember> => {
      const member = { ...TEMPLATE, owner };
      network.insert(member);
      network.remove(owner, PIECE);
      network.insert(member);
      network.removeOwner(owner);
      return new WeakRef(member);
    };
    const removed = insertedAndRemoved();
    await nextTask();
    collect();
    await nextTask();

    expect({ members: network.memberCount, collected: removed.deref() === undefined }).toEqual({
      members: 0,
      collected: true,
    });
  });
}

it("frees a deleted owner's slots in the layout module's network, so placing and deleting fresh owners' track pieces cycle after cycle settles the heap and ArrayBuffer bytes after a full collection", async () => {
  const network = await moduleNetwork();
  const collect = collectOrThrow();
  const heap = new Float64Array(MAX_CYCLES);
  const buffers = new Float64Array(MAX_CYCLES);
  let owner = OWNER;
  let repeats = 0;
  let cycles = 0;
  let leftMembers = 0;
  while (cycles < MAX_CYCLES && repeats < SETTLED_REPEATS) {
    const first = owner;
    for (let placed = 0; placed < OWNERS_A_CYCLE; placed++, owner++) {
      for (let piece = 0; piece < PIECES_AN_OWNER; piece++) {
        network.insert({ ...TEMPLATE, owner, piece });
      }
    }
    for (let deleted = first; deleted < owner; deleted++) network.removeOwner(deleted);
    leftMembers = Math.max(leftMembers, network.memberCount);
    await nextTask();
    collect();
    await nextTask();
    collect();
    heap[cycles] = getHeapStatistics().used_heap_size;
    buffers[cycles] = process.memoryUsage().arrayBuffers;
    const same =
      cycles > 0 && heap[cycles] === heap[cycles - 1] && buffers[cycles] === buffers[cycles - 1];
    repeats = same ? repeats + 1 : 0;
    cycles++;
  }

  expect({ leftMembers, settled: repeats === SETTLED_REPEATS }).toEqual({
    leftMembers: 0,
    settled: true,
  });
}, 120_000);

it("re-syncs laid track into the layout module's network from new member objects each time, constructing no typed array once warm", async () => {
  const service = new TrackNetworkService();
  service.useKernel(await moduleKernel());
  const laid = (): NetworkMember[] =>
    Array.from({ length: LAID_PIECES }, (_, piece) => ({
      ...TEMPLATE,
      owner: LAID_TRACK_OWNER,
      piece,
    }));
  const syncs = Array.from({ length: MEASURED_SYNCS }, laid);
  for (let warm = 0; warm < WARM_SYNCS; warm++) service.syncLaid(laid());
  const constructed = await typedArraysConstructedDuring(() => {
    for (const members of syncs) service.syncLaid(members);
  });

  expect({ constructed, members: service.memberCount, onKernel: service.onKernel }).toEqual({
    constructed: 0,
    members: LAID_PIECES,
    onKernel: true,
  });
});
