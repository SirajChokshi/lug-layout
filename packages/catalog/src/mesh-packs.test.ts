import type { CatalogPackFiles, MeshPackRef } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import { MeshPacks, type MeshPackSource } from "./mesh-packs.ts";

const encoder = new TextEncoder();

class PackBucket implements MeshPackSource {
  readonly fetched: string[] = [];
  readonly hurried: string[] = [];

  constructor(
    private readonly refs: ReadonlyArray<MeshPackRef>,
    private readonly broken: ReadonlySet<string> = new Set(),
  ) {}

  async fetch(file: string, priority: string): Promise<CatalogPackFiles> {
    this.fetched.push(`${file} ${priority}`);
    if (this.broken.has(file)) throw new Error(`GET ${file} failed with 404`);
    const meshes = this.refs.find((ref) => ref.file === file)?.meshes ?? [];
    return new Map(meshes.map((mesh) => [mesh, encoder.encode(`${mesh} of ${file}`)]));
  }

  setPriority(file: string, priority: string): void {
    this.hurried.push(`${file} ${priority}`);
  }
}

const START: MeshPackRef = { file: "start.bin", meshes: ["plate", "brick"], atStart: true };
const HOUSE: MeshPackRef = {
  file: "house.bin",
  meshes: ["plate", "door", "roof", "wall", "window"],
};
const TOWN: MeshPackRef = {
  file: "town.bin",
  meshes: ["door", "roof", ...Array.from({ length: 10 }, (_, i) => `town-${i}`)],
};

function packsOver(refs: ReadonlyArray<MeshPackRef>, broken?: ReadonlySet<string>) {
  const bucket = new PackBucket(refs, broken);
  return { packs: new MeshPacks(refs, bucket), bucket };
}

async function read(packs: MeshPacks, meshes: ReadonlyArray<string>) {
  const found = await Promise.all(meshes.map((mesh) => packs.mesh(mesh, "low")));
  return found.map((bytes) => (bytes === null ? null : new TextDecoder().decode(bytes)));
}

it("reads every mesh asked for together from the one pack that holds the most of them", async () => {
  const { packs, bucket } = packsOver([START, HOUSE, TOWN]);

  expect(await read(packs, ["door", "roof", "wall"])).toEqual([
    "door of house.bin",
    "roof of house.bin",
    "wall of house.bin",
  ]);
  expect(bucket.fetched).toEqual(["house.bin low"]);
});

it("leaves a mesh to its own file when less than a quarter of any pack holding it is wanted", async () => {
  const { packs, bucket } = packsOver([TOWN]);

  expect(await read(packs, ["town-0", "town-1"])).toEqual([null, null]);
  expect(bucket.fetched).toEqual([]);
  expect(await read(packs, ["town-0", "town-1", "town-2"])).toEqual([
    "town-0 of town.bin",
    "town-1 of town.bin",
    "town-2 of town.bin",
  ]);
});

it("opens the start pack before any mesh is asked for and reads a lone mesh from it with no more requests", async () => {
  const { packs, bucket } = packsOver([START, HOUSE]);
  packs.openAtStart();

  expect(await read(packs, ["plate"])).toEqual(["plate of start.bin"]);
  expect(bucket.fetched).toEqual(["start.bin high"]);
});

it("hurries an open pack when one of its meshes is wanted sooner", async () => {
  const { packs, bucket } = packsOver([HOUSE]);
  const reading = read(packs, ["door", "roof"]);
  await Promise.resolve();
  packs.setPriority("door", "high");
  await reading;

  expect(bucket.hurried).toEqual(["house.bin high"]);
});

it("opens a pack at the priority its meshes have by the time it is chosen", async () => {
  const { packs, bucket } = packsOver([HOUSE]);
  const reading = read(packs, ["door", "roof"]);
  packs.setPriority("door", "high");
  packs.setPriority("roof", "high");
  await reading;

  expect(bucket.fetched).toEqual(["house.bin high"]);
});

it("opens a pack ahead of the others when the meshes wanted soonest fill a quarter of it, and reads the rest asked with them from it too", async () => {
  const { packs, bucket } = packsOver([TOWN]);
  const reading = read(packs, ["town-0", "town-1", "town-2", "town-3"]);
  for (const mesh of ["town-0", "town-1", "town-2"]) packs.setPriority(mesh, "high");

  expect(await reading).toEqual([
    "town-0 of town.bin",
    "town-1 of town.bin",
    "town-2 of town.bin",
    "town-3 of town.bin",
  ]);
  expect(bucket.fetched).toEqual(["town.bin high"]);
});

it("leaves a mesh wanted sooner than the rest to its own file when such meshes are under a quarter of its pack, and still opens that pack, unhurried, for the rest", async () => {
  const { packs, bucket } = packsOver([TOWN]);
  const reading = read(packs, ["town-0", "town-1", "town-2"]);
  packs.setPriority("town-0", "high");

  expect(await reading).toEqual([null, "town-1 of town.bin", "town-2 of town.bin"]);
  expect(bucket.fetched).toEqual(["town.bin low"]);
  expect(bucket.hurried).toEqual([]);
});

it("hurries the pack a mesh is being read from, not another open pack that also holds it", async () => {
  const { packs, bucket } = packsOver([HOUSE, TOWN]);
  const reading = read(packs, ["door", "roof", "wall", "window", "town-0", "town-1", "town-2"]);
  await Promise.resolve();
  packs.setPriority("door", "high");
  await reading;

  expect(bucket.fetched).toEqual(["town.bin low", "house.bin low"]);
  expect(bucket.hurried).toEqual(["town.bin high"]);
});

it("chooses no pack for meshes asked while they are being gathered, then chooses for all of them at the priorities they have when the gathering ends", async () => {
  const { packs, bucket } = packsOver([TOWN]);
  const choose = packs.gather();
  const reading = read(packs, ["town-0", "town-1", "town-2"]);
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(bucket.fetched).toEqual([]);
  for (const mesh of ["town-0", "town-1", "town-2"]) packs.setPriority(mesh, "high");
  choose();

  expect(await reading).toEqual([
    "town-0 of town.bin",
    "town-1 of town.bin",
    "town-2 of town.bin",
  ]);
  expect(bucket.fetched).toEqual(["town.bin high"]);
});

it("keeps gathering until every gatherer has ended, and ending one twice ends it once", async () => {
  const { packs, bucket } = packsOver([TOWN]);
  const first = packs.gather();
  const second = packs.gather();
  const reading = read(packs, ["town-0", "town-1", "town-2"]);
  first();
  first();
  await new Promise((resolve) => setTimeout(resolve, 0));
  expect(bucket.fetched).toEqual([]);
  second();
  await reading;

  expect(bucket.fetched).toEqual(["town.bin low"]);
});

it("leaves the meshes of a pack that fails to load to their own files, and asks for the pack again next time", async () => {
  const { packs, bucket } = packsOver([HOUSE], new Set([HOUSE.file]));

  expect(await read(packs, ["door", "roof"])).toEqual([null, null]);
  await read(packs, ["wall", "window"]);
  expect(bucket.fetched).toEqual(["house.bin low", "house.bin low"]);
});

it("lets a pack's contents go once the rest of it has been read, when one of its meshes was left to its own file", async () => {
  const { packs, bucket } = packsOver([HOUSE]);
  const reading = read(packs, ["door", "plate", "roof", "wall", "window"]);
  packs.setPriority("door", "high");
  expect((await reading)[0]).toBeNull();
  await read(packs, ["door", "roof"]);

  expect(bucket.fetched).toEqual(["house.bin low", "house.bin low"]);
});

it("lets a pack's contents go once every mesh in it has been read, from whichever pack", async () => {
  const { packs, bucket } = packsOver([START, HOUSE]);
  packs.openAtStart();
  await read(packs, ["plate"]);
  await read(packs, ["door", "roof", "wall", "window"]);
  await read(packs, ["door", "roof"]);

  expect(bucket.fetched).toEqual(["start.bin high", "house.bin low", "house.bin low"]);
});
