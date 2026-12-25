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
  await reading;

  expect(bucket.fetched).toEqual(["house.bin high"]);
});

it("leaves the meshes of a pack that fails to load to their own files, and asks for the pack again next time", async () => {
  const { packs, bucket } = packsOver([HOUSE], new Set([HOUSE.file]));

  expect(await read(packs, ["door", "roof"])).toEqual([null, null]);
  await read(packs, ["wall", "window"]);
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
