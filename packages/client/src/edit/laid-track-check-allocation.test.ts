import { trackKernelFor } from "../layout/layout-module.test-support.ts";
import {
  ASSET_FETCHER,
  PART_BUNDLE_LOADER,
  type IAssetFetcher,
  type PartBundle,
} from "@brr/catalog";
import { STUD_LDU, pose16, zeta16, type Pose16 } from "@brr/math";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { Session } from "node:inspector/promises";
import * as v8 from "node:v8";
import { beforeAll, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { ColorTable } from "../scene/viewer-scene.ts";
import { TrackDrawing } from "./track-drawing.ts";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";

const kernel = await layoutKernelForTests();
const onKernel = trackKernelFor(kernel);

v8.setFlagsFromString("--no-turbo-inlining");

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const STRAIGHT = "ldraw:74746";
const STRAIGHT_STUDS = 16;
const LINE_STRAIGHTS = 8;
const TRACE_FROM_STUDS = 24;
const TRACE_TO_STUDS = 88;
const TRACE_OFF_LINE_STUDS = 0.3;
const TRACE_SWEEPS = 20;
const WARM_TRACES = 2_000;
const MEASURED_TRACES = 100;
const STUDS_TRACED = MEASURED_TRACES * TRACE_SWEEPS * (TRACE_TO_STUDS - TRACE_FROM_STUDS);
const ALLOCATION_SAMPLING_BYTES = 1_024;
const TIMEOUT_MS = 300_000;

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }

  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

let bundle: PartBundle;

beforeAll(async () => {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  container.rebind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  bundle = await container
    .get(PART_BUNDLE_LOADER)
    .load("standard", (part) => part.role === "track");
});

interface AllocationNode {
  readonly selfSize: number;
  readonly callFrame: { readonly functionName: string };
  readonly children: ReadonlyArray<AllocationNode>;
}

function bytesIn(node: AllocationNode): number {
  return node.children.reduce((sum, child) => sum + bytesIn(child), node.selfSize);
}

function bytesUnder(node: AllocationNode, functionName: string): number {
  if (node.callFrame.functionName === functionName) return bytesIn(node);
  return node.children.reduce((sum, child) => sum + bytesUnder(child, functionName), 0);
}

function studPose(xStuds: number): Pose16 {
  return pose16(zeta16([BigInt(xStuds), 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0);
}

function smartDrawingOnLaidLine(): TrackDrawing {
  const layout = new TrackDrawing(bundle, bundle.parts, new ColorTable(bundle), ...onKernel);
  layout.setSmart(true);
  const straight = bundle.trackCatalog.pieces.findIndex((piece) => piece.id === STRAIGHT);
  if (straight < 0) throw new Error(`${STRAIGHT} is not in the track catalog`);
  for (let i = 0; i < LINE_STRAIGHTS; i++) {
    layout.applyTrack(
      layout.arrangementChange(
        layout.arrangementOfPiece(straight),
        studPose(i * STRAIGHT_STUDS),
        0,
      ),
    );
  }
  return layout;
}

function traceAlongLaidLine(layout: TrackDrawing, traces: number): void {
  for (let trace = 0; trace < traces; trace++) {
    const fromX = TRACE_FROM_STUDS * STUD_LDU;
    layout.beginDrag(fromX, TRACE_OFF_LINE_STUDS * STUD_LDU, fromX, 0);
    for (let sweep = 1; sweep <= TRACE_SWEEPS; sweep++) {
      const outward = sweep % 2 === 1;
      layout.moveDrag(
        (outward ? TRACE_TO_STUDS : TRACE_FROM_STUDS) * STUD_LDU,
        (outward ? -TRACE_OFF_LINE_STUDS : TRACE_OFF_LINE_STUDS) * STUD_LDU,
      );
    }
    layout.endDrag();
  }
}

it(
  "a smart drag traced along laid track allocates less than a byte per stud under onLaidTrack after 2,000 warm-up traces, so no object per stud, with TurboFan inlining off so V8's heap profile keeps onLaidTrack as its own frame and escape analysis can't hide one",
  async () => {
    const layout = smartDrawingOnLaidLine();
    traceAlongLaidLine(layout, WARM_TRACES);
    const session = new Session();
    session.connect();
    await session.post("HeapProfiler.enable");
    await session.post("HeapProfiler.startSampling", {
      samplingInterval: ALLOCATION_SAMPLING_BYTES,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });

    traceAlongLaidLine(layout, MEASURED_TRACES);
    const { profile } = await session.post("HeapProfiler.stopSampling");
    session.disconnect();

    expect(bytesIn(profile.head)).toBeGreaterThan(0);
    expect(bytesUnder(profile.head, "onLaidTrack")).toBeLessThan(STUDS_TRACED);
  },
  TIMEOUT_MS,
);
