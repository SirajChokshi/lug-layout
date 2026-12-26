import { TrackGraph, TrackLayout } from "@brr/domain";
import { POSE16_IDENTITY, pose16, zeta16 } from "@brr/math";
import type { TrackPiece } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import type { PlayTrack } from "../edit/track-drawing.ts";
import { layoutKernelForTests } from "../layout/layout-module.test-support.ts";
import { RailTrack } from "./rail-track.ts";

type Route = TrackPiece["routes"][number];

const HALF_TURN = 8;
const kernel = await layoutKernelForTests();

function end(xStuds: bigint, zStuds: bigint, heading: number): TrackPiece["connectors"][number] {
  return {
    coefficients: [xStuds, 0n, 0n, 0n, zStuds, 0n, 0n, 0n].map(String),
    heading,
    pose: pose16(zeta16([xStuds, 0n, 0n, 0n, zStuds, 0n, 0n, 0n]), heading),
    status: "certified",
    residualLdu: 0,
    railPart: null,
  };
}

function route(from: number, to: number, sweeps: ReadonlyArray<number>): Route {
  return {
    from,
    to,
    lengthLdu: 640,
    segments:
      sweeps.length === 0
        ? [{ kind: "straight", lengthLdu: 640 }]
        : sweeps.map((sweepRadians) => ({ kind: "arc" as const, radiusLdu: 400, sweepRadians })),
  };
}

function railsOf(
  connectors: TrackPiece["connectors"],
  routes: ReadonlyArray<Route>,
  position: Partial<Pick<TrackPiece, "id" | "form">> = {},
): RailTrack {
  const piece: TrackPiece = {
    id: "custom:my-track",
    part: "my-track",
    title: "My track",
    kind: "switch",
    system: "custom:my-track",
    joinClass: "lego-train",
    status: "certified",
    connectors,
    routes: [...routes],
    size: { straightStuds: null, radiusStuds: null, turnSteps: null },
    partFrame: { xLdu: 0, zLdu: 0, headingHalfSteps: 0 },
    ...position,
  };
  const layout = new TrackLayout([
    { connectors: connectors.map(({ pose }) => pose), routes: [...routes] },
  ]);
  layout.place(0, POSE16_IDENTITY, 0);
  const play: PlayTrack = {
    layout,
    graph: TrackGraph.of(layout, kernel),
    pieces: [piece],
    railPart: "my-rail",
    railTopY: 24,
    pieceRailTops: [24],
    halfWidthLdu: 50,
    railHeads: [],
  };
  return new RailTrack(play, []);
}

function legsOf(rails: RailTrack, switchIndex: number) {
  return Array.from({ length: rails.legCount(switchIndex) }, (_, leg) =>
    rails.branchOf(switchIndex, leg),
  );
}

it("gives a user's own three-way switch one lever with three settings, starting straight", () => {
  const rails = railsOf(
    [end(0n, 0n, HALF_TURN), end(32n, -8n, 0), end(32n, 0n, 0), end(32n, 8n, 0)],
    [route(0, 1, [-0.5, 0.5]), route(0, 2, []), route(0, 3, [0.5, -0.5])],
  );
  expect(rails.sites).toHaveLength(1);
  expect(legsOf(rails, 0)).toEqual(["left", null, "right"]);
  expect([...rails.switchStates]).toEqual([1]);
});

function startOf(position: Partial<Pick<TrackPiece, "id" | "form">>) {
  const rails = railsOf(
    [end(0n, 0n, HALF_TURN), end(32n, 0n, 0), end(32n, 8n, 0)],
    [route(0, 1, []), route(0, 2, [0.5, -0.5])],
    position,
  );
  return rails.branchOf(0, rails.switchStates[0] ?? -1);
}

it("starts a builder's own points on the route their position sets, and reads nothing from what they are called", () => {
  expect(
    startOf({
      id: "custom:my-points-closed",
      form: { others: ["custom:my-points-thrown"], setRoute: 0 },
    }),
  ).toBe(null);
  expect(
    startOf({
      id: "custom:my-points-thrown",
      form: { others: ["custom:my-points-closed"], setRoute: 1 },
    }),
  ).toBe("right");
  expect(startOf({ id: "custom:my-points-f2" })).toBe(null);
});

it("gives a user's own double crossover a lever of its own at each end, apart from the others, all starting straight", () => {
  const rails = railsOf(
    [end(0n, 0n, HALF_TURN), end(32n, 0n, 0), end(32n, 16n, 0), end(0n, 16n, HALF_TURN)],
    [route(0, 1, []), route(0, 2, [0.5, -0.5]), route(1, 3, [-0.5, 0.5]), route(2, 3, [])],
  );
  expect(rails.sites.map((_, s) => legsOf(rails, s))).toEqual([
    [null, "right"],
    [null, "left"],
    ["right", null],
    ["left", null],
  ]);
  expect(rails.sites.map((_, s) => rails.branchOf(s, rails.switchStates[s] ?? -1))).toEqual([
    null,
    null,
    null,
    null,
  ]);
  expect(new Set(rails.sites.map(({ x, z }) => `${x} ${z}`)).size).toBe(4);
});
