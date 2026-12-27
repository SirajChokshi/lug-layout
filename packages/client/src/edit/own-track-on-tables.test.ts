import { PART_BUNDLE_LOADER } from "@brr/catalog";
import type { PlanOutline } from "@brr/schema/bundle";
import { expect, it, vi } from "vitest";
import trackCatalogFacts from "../../../../docs/verified-facts/track-catalog.json" with { type: "json" };
import { InThreadModelImporter } from "../import/in-thread-importer.test-support.ts";
import { layoutKernelForTests, testLayoutVolumes } from "../layout/layout-module.test-support.ts";
import { PLACEABLE_CATALOG, PLAN_SERVICE, TRACK_WORLD } from "../tokens.ts";
import { startBundleEditor } from "./bundle-editor.test-support.ts";
import { HeldPlanCheck } from "./held-plan-check.ts";
import { runJudge } from "./run-frame-judge.ts";
import { trackRoomText } from "./track-room-text.ts";

const layout = testLayoutVolumes(await layoutKernelForTests());

const HEADING_RADIANS = Math.PI / 8;
const CURVE_RADIUS_LDU = 800;
const FILE_DECIMALS = 9;
const OUTLINE_UNITS_PER_LDU = 1e6;
const ONE_SQUARE_LDU = OUTLINE_UNITS_PER_LDU ** 2;

type Kind = "straight" | "curve";
type Maker = "own" | "official" | "ownJoinedToOfficial";

interface FlatPose {
  readonly x: number;
  readonly z: number;
  readonly heading: number;
}

const OFFICIAL = { straight: "74746.dat", curve: "74747.dat" } as const;
const OWN = { straight: "my-straight.dat", curve: "my-curve.dat" } as const;
const FAR_END: Record<Kind, FlatPose> = {
  straight: { x: 320, z: 0, heading: 0 },
  curve: {
    x: CURVE_RADIUS_LDU * Math.sin(HEADING_RADIANS),
    z: CURVE_RADIUS_LDU * (1 - Math.cos(HEADING_RADIANS)),
    heading: HEADING_RADIANS,
  },
};
const OWN_BODIES: Record<Kind, ReadonlyArray<string>> = {
  straight: [
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 2865a.dat",
    "1 494 0 0 -50.5 1 0 0 0 1 0 0 0 1 u9611.dat",
    "1 494 0 0 50.5 1 0 0 0 1 0 0 0 1 u9611.dat",
  ],
  curve: [
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 2867a.dat",
    "1 494 0 0 0 1 0 0 0 1 0 0 0 1 u9610.dat",
    "1 494 0 0 0 1 0 0 0 1 0 0 0 1 u9621.dat",
  ],
};

function past(from: FlatPose, step: FlatPose): FlatPose {
  const cos = Math.cos(from.heading);
  const sin = Math.sin(from.heading);
  return {
    x: from.x + cos * step.x - sin * step.z,
    z: from.z + sin * step.x + cos * step.z,
    heading: from.heading + step.heading,
  };
}

function catalogId(kind: Kind): string {
  return `ldraw:${OFFICIAL[kind].replace(".dat", "")}`;
}

function partFrame(kind: Kind): FlatPose {
  const id = catalogId(kind);
  const frame = trackCatalogFacts.pieces.find((piece) => piece.id === id)?.partFrame;
  if (!frame) throw new Error(`the catalog measures no ${id}`);
  return {
    x: frame.xLdu,
    z: frame.zLdu,
    heading: (frame.headingHalfSteps * HEADING_RADIANS) / 2,
  };
}

function section(name: string, body: ReadonlyArray<string>): ReadonlyArray<string> {
  return [
    `0 FILE ${name}`,
    `0 ${name}, by a user`,
    `0 Name: ${name}`,
    "0 Author: lug-layout tests",
    "0 !LDRAW_ORG Unofficial_Part",
    "0 !LICENSE Licensed under CC BY 4.0 : see CAreadme.txt",
    ...body,
    "0 NOFILE",
  ];
}

interface Run {
  readonly run: string;
  readonly pieces: ReadonlyArray<Kind>;
  readonly start: FlatPose;
  readonly besideABrick: boolean;
  readonly z: number;
  readonly clear: ReadonlyArray<number>;
  readonly acrossTheSeam: ReadonlyArray<number>;
  readonly overTheEdge: ReadonlyArray<number>;
}

function modelFile(
  { pieces, start, besideABrick }: Pick<Run, "pieces" | "start" | "besideABrick">,
  maker: Maker,
): Uint8Array {
  let end = start;
  const track = pieces.map((kind, nth) => {
    const official = maker === "official" || (maker === "ownJoinedToOfficial" && nth === 0);
    const at = past(end, partFrame(kind));
    end = past(end, FAR_END[kind]);
    const [x, z, cos, sin, back] = [
      at.x,
      -at.z,
      Math.cos(at.heading),
      Math.sin(at.heading),
      -Math.sin(at.heading),
    ].map((value) => value.toFixed(FILE_DECIMALS));
    return `1 72 ${x} 0 ${z} ${cos} 0 ${sin} 0 1 0 ${back} 0 ${cos} ${(official ? OFFICIAL : OWN)[kind]}`;
  });
  const brick = besideABrick ? ["1 4 0 0 -400 1 0 0 0 1 0 0 0 1 3001.dat"] : [];
  const own =
    maker !== "official"
      ? (["straight", "curve"] as const).flatMap((kind) => section(OWN[kind], OWN_BODIES[kind]))
      : [];
  return new TextEncoder().encode(
    [...section("my-track.mpd", [...track, ...brick]), ...own, ""].join("\n"),
  );
}

const RUNS: ReadonlyArray<Run> = [
  {
    run: "two joined curves",
    pieces: ["curve", "curve"],
    start: { x: -300, z: 0, heading: 0 },
    besideABrick: false,
    z: 0,
    clear: [-980, -340, 300, 940],
    acrossTheSeam: [-320, 280],
    overTheEdge: [-1000, 960],
  },
  {
    run: "two joined straights 3.3 LDU off the stud grid",
    pieces: ["straight", "straight"],
    start: { x: -320, z: 3.3, heading: 0 },
    besideABrick: true,
    z: 0,
    clear: [-940, -340, 340, 940],
    acrossTheSeam: [-300, 300],
    overTheEdge: [-980, 980],
  },
  {
    run: "two joined straights turned an eighth of a circle",
    pieces: ["straight", "straight"],
    start: { x: -226, z: -226, heading: 2 * HEADING_RADIANS },
    besideABrick: true,
    z: 400,
    clear: [-980, -300, 300, 980],
    acrossTheSeam: [-280, 280],
    overTheEdge: [-1000, 1000],
  },
  {
    run: "a bend turned a sixteenth of a circle, off the stud grid",
    pieces: ["straight", "curve", "straight"],
    start: { x: -403.7, z: -203.3, heading: HEADING_RADIANS },
    besideABrick: true,
    z: 400,
    clear: [-840, -440, 440, 840],
    acrossTheSeam: [-420, 420],
    overTheEdge: [-860, 860],
  },
];

async function holding(run: Pick<Run, "pieces" | "start" | "besideABrick">, maker: Maker) {
  const { container, editor } = await startBundleEditor({ connectors: false });
  const bytes = modelFile(run, maker);
  expect(await editor.importModelFile({ name: "my-track.mpd", bytes })).toBe(true);
  const item = editor.snapshot().modelImport?.item;
  const placeable = container
    .get(PLACEABLE_CATALOG)
    .placeables()
    .find((candidate) => candidate?.id === item);
  if (!placeable) throw new Error("the model didn't import");
  const trackWorld = container.get(TRACK_WORLD);
  const plans = container.get(PLAN_SERVICE);
  plans.drawTable({ minX: -1280, minZ: -640, maxX: 0, maxZ: 640 });
  plans.drawTable({ minX: 0, minZ: -640, maxX: 1280, maxZ: 640 });
  const check = new HeldPlanCheck(
    (held, at) => trackWorld.carriedTrackAt(held, at),
    (held) => trackWorld.carriedInstances(held),
    layout,
  );
  const regions = plans.tableRegions();
  const roomAt = (x: number) =>
    trackWorld.carriedRoom(placeable, { x, z: 0, yPlates: 0, rot: 0 }, regions);
  return { check, placeable, regions, roomAt };
}

async function kindsAt(
  { check, placeable, regions }: Awaited<ReturnType<typeof holding>>,
  xs: ReadonlyArray<number>,
  z: number,
): Promise<ReadonlyArray<ReadonlyArray<string>>> {
  const said: Array<ReadonlyArray<string>> = [];
  for (const x of xs) {
    const kinds = () => check.hintsFor(placeable, x, z, 0, 0, regions).map(({ kind }) => kind);
    kinds();
    await vi.waitFor(() => expect(runJudge.busy()).toBe(false));
    said.push(kinds());
  }
  return said;
}

it.each(RUNS)(
  "warns of a held model with $run of a user's own track where it warns of the same official track, at a table seam, at the tables' edges and just clear of both",
  async (run) => {
    const { z, clear, acrossTheSeam, overTheEdge } = run;
    const heldAs = async (maker: Maker) => {
      const held = await holding(run, maker);
      return {
        clear: await kindsAt(held, clear, z),
        acrossTheSeam: await kindsAt(held, acrossTheSeam, z),
        overTheEdge: await kindsAt(held, overTheEdge, z),
      };
    };
    const warnings = {
      clear: clear.map(() => []),
      acrossTheSeam: acrossTheSeam.map(() => ["seam"]),
      overTheEdge: overTheEdge.map(() => ["trackOverhang"]),
    };

    expect({ own: await heldAs("own"), official: await heldAs("official") }).toEqual({
      own: warnings,
      official: warnings,
    });
  },
  120_000,
);

it("says how much room a held model's track takes only where all of it is official, not of the official straight a user's own one is joined to", async () => {
  const run = {
    pieces: ["straight", "straight"],
    start: { x: -320, z: 0, heading: 0 },
    besideABrick: false,
  } as const;
  const said = async (maker: Maker) => {
    const room = (await holding(run, maker)).roomAt(0);
    return room && trackRoomText(room);
  };

  expect({ official: await said("official"), joined: await said("ownJoinedToOfficial") }).toEqual({
    official: "takes 33 × 8 studs and fits on the tables (128 × 64 studs together)",
    joined: null,
  });
}, 60_000);

function furthestFrom(corners: PlanOutline, others: PlanOutline): number {
  const near = others.flat();
  return Math.max(
    ...corners
      .flat()
      .map(([x, z]) =>
        Math.min(...near.map(([ox, oz]) => Math.max(Math.abs(x - ox), Math.abs(z - oz)))),
      ),
  );
}

function squareLdu(outline: PlanOutline): number {
  let twice = 0;
  for (const ring of outline) {
    ring.forEach(([x, z], i) => {
      const [nextX, nextZ] = ring[(i + 1) % ring.length] ?? [x, z];
      twice += (x * nextZ - nextX * z) / ONE_SQUARE_LDU;
    });
  }
  return Math.abs(twice / 2);
}

it("reads the plan outline of a user's own straight and curve from their own faces, the same as the bundle's for 74746 and 74747", async () => {
  const { container } = await startBundleEditor({ connectors: false });
  const loader = container.get(PART_BUNDLE_LOADER);
  const bytes = modelFile(
    { pieces: ["straight", "curve"], start: { x: 0, z: 0, heading: 0 }, besideABrick: false },
    "own",
  );
  const { track } = await new InThreadModelImporter(loader).importText(
    "my-track.mpd",
    new TextDecoder().decode(bytes),
  );
  const { trackShapes } = await loader.load("standard", ({ role }) => role === "track");
  const compared = (["straight", "curve"] as const).map((kind) => {
    const own = track?.pieces.find(({ part }) => part.endsWith(`/${OWN[kind]}`))?.outline ?? [];
    const official = trackShapes.find(({ piece }) => piece === catalogId(kind))?.outline ?? [];
    return {
      own: squareLdu(own).toFixed(1),
      official: squareLdu(official).toFixed(1),
      cornersApart: Math.max(furthestFrom(own, official), furthestFrom(official, own)),
    };
  });

  expect(compared).toEqual([
    { own: "31801.8", official: "31801.8", cornersApart: 1 },
    { own: "31578.9", official: "31578.9", cornersApart: 1 },
  ]);
}, 60_000);
