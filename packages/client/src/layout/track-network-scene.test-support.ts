import { ASSET_FETCHER, PART_BUNDLE_LOADER, type IAssetFetcher } from "@brr/catalog";
import {
  LAID_TRACK_OWNER,
  ModelConnectors,
  NO_TRACK_INSTANCE,
  WORLD_TRACK_FRAME,
  WORLD_TRACK_RUN,
  type ModelTrackPiece,
  type NetworkMember,
  type LayoutKernel,
  type SnapMating,
  type TrackEnd,
} from "@brr/domain";
import {
  POSE16_IDENTITY,
  composePose16,
  pose16,
  posesJoin16,
  zeta16,
  type Pose16,
} from "@brr/math";
import type { TrackCatalog } from "@brr/schema/bundle";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { mainThreadModules } from "../client.module.ts";
import { openTrackEnds } from "../connect/model-track-ends.ts";
import { chainedPoses } from "../connect/track-instances.test-support.ts";
import { SNAP_MATING } from "../tokens.ts";
import { layoutKernelForTests } from "./layout-module.test-support.ts";

const tableKernel = await layoutKernelForTests();

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const RUN_PARTS = ["ldraw:74746", "ldraw:74747", "ldraw:75541-f1", "ldraw:75542-f2", "ldraw:53401"];
const NO_INSTANCES = { count: 0, partIndex: new Int32Array(0), matrices: new Float64Array(0) };

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

export class Seeded {
  constructor(private state: number) {}

  next(): number {
    this.state = (Math.imul(this.state, 1664525) + 1013904223) >>> 0;
    return this.state;
  }

  below(n: number): number {
    return this.next() % n;
  }

  pick<T>(items: ReadonlyArray<T>): T {
    const item = items[this.below(items.length)];
    if (item === undefined) throw new Error("picked from an empty list");
    return item;
  }
}

let trackCatalog: TrackCatalog;
let mating: SnapMating;

export async function loadTrackNetworkScene(): Promise<void> {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  trackCatalog = (await container.get(PART_BUNDLE_LOADER).load("standard", () => false))
    .trackCatalog;
  mating = container.get(SNAP_MATING);
}

function piece(partId: string): TrackCatalog["pieces"][number] {
  const found = trackCatalog.pieces.find((candidate) => candidate.part === partId);
  if (!found) throw new Error(`${partId} is not in the track catalog`);
  return found;
}

function startPose(random: Seeded): Pose16 {
  const position = [0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n];
  position[0] = BigInt(random.below(41) - 20);
  position[4] = BigInt(random.below(41) - 20);
  return pose16(zeta16(position), random.below(4) * 4);
}

function run(random: Seeded, length: number): Array<readonly [string, Pose16]> {
  const parts = Array.from({ length }, () => random.pick(RUN_PARTS));
  return chainedPoses({ parts: [], trackCatalog }, startPose(random), parts);
}

export function laidMembers(random: Seeded, firstPiece: number): NetworkMember[] {
  const yPlates = random.below(3) === 0 ? 1 : 0;
  return run(random, 1 + random.below(6)).map(([partId, placement], k) => ({
    owner: LAID_TRACK_OWNER,
    piece: firstPiece + k,
    instance: NO_TRACK_INSTANCE,
    frame: WORLD_TRACK_FRAME.id,
    yPlates,
    ownerFrame: POSE16_IDENTITY,
    placement,
    ends: piece(partId).connectors.map((connector) => ({ pose: connector.pose, risePlates: 0 })),
  }));
}

export function modelOf(random: Seeded): ModelConnectors {
  return ModelConnectors.fromParts(
    [],
    NO_INSTANCES,
    { kernel: tableKernel, shapes: mating.shapes },
    openEndsOf(random),
  );
}

export function modelWithSomeDoubledEnds(random: Seeded, kernel: LayoutKernel): ModelConnectors {
  const inRun = random.below(4) === 0;
  const pieces: ModelTrackPiece[] = run(random, 1 + random.below(4)).map(
    ([partId, placement], instance) => ({
      ends: piece(partId).connectors.map((connector) => composePose16(placement, connector.pose)),
      yPlates: 0,
      run: inRun && instance > 0 ? 0 : WORLD_TRACK_RUN,
      instance,
    }),
  );
  const first = pieces[0];
  const repeated = first && random.below(5) === 0 ? [...pieces, first] : pieces;
  return ModelConnectors.fromParts(
    [],
    NO_INSTANCES,
    { kernel: tableKernel, shapes: mating.shapes },
    openTrackEnds(repeated, kernel),
    repeated,
  );
}

function openEndsOf(random: Seeded): TrackEnd[] {
  const ends: TrackEnd[] = [];
  run(random, 1 + random.below(4)).forEach(([partId, placement], instance) => {
    for (const connector of piece(partId).connectors) {
      ends.push({
        pose: composePose16(placement, connector.pose),
        yPlates: 0,
        instance,
        frame: WORLD_TRACK_FRAME,
      });
    }
  });
  return ends.filter((end) => !ends.some((other) => posesJoin16(end.pose, other.pose)));
}
