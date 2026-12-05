import { KernelTrackNetwork, WORLD_NETWORK_FRAME, type NetworkMember } from "@brr/domain";
import { pose16, zeta16 } from "@brr/math";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { expect, it } from "vitest";
import { typedArraysConstructedDuring } from "../connect/typed-arrays.test-support.ts";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const OWNER = 7;
const PIECE = 0;
const WARM_REINSERTS = 100;
const MEASURED_REINSERTS = 1_000;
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

async function moduleNetwork(): Promise<KernelTrackNetwork> {
  const kernel = await layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
  return new KernelTrackNetwork(kernel);
}

async function nextTask(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

it("reinserts a track piece into the layout module's network from an equal but new member object each time, constructing no typed array once warm", async () => {
  const network = await moduleNetwork();
  const reinsert = (): void => {
    network.remove(OWNER, PIECE);
    network.insert({ ...TEMPLATE });
  };
  network.insert({ ...TEMPLATE });
  for (let warm = 0; warm < WARM_REINSERTS; warm++) reinsert();
  const constructed = await typedArraysConstructedDuring(() => {
    for (let call = 0; call < MEASURED_REINSERTS; call++) reinsert();
  });

  expect({
    constructed,
    members: network.memberCount,
    accepted: network.accepts({ ...TEMPLATE }),
  }).toEqual({ constructed: 0, members: 1, accepted: true });
});

it("lets the layout module's network forget a removed owner's members, so they can be collected", async () => {
  const network = await moduleNetwork();
  const collect = globalThis.gc;
  if (!collect) throw new Error("run the allocation tests with --expose-gc");
  const insertedAndRemoved = (): WeakRef<NetworkMember> => {
    const member = { ...TEMPLATE };
    network.insert(member);
    network.remove(OWNER, PIECE);
    network.insert(member);
    network.removeOwner(OWNER);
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
