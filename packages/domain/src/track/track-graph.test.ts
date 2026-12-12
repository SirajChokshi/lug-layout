import { POSE16_IDENTITY, pose16, zeta16 } from "@brr/math";
import { TrackCatalog, type TrackPiece } from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { describe, expect, it } from "vitest";
import catalogJson from "../../../../docs/verified-facts/track-catalog.json" with { type: "json" };
import { pieceEnds, type PieceEnds } from "./piece-ends.ts";
import { TrackGraph, type GraphMembers } from "./track-graph.ts";
import { TrackLayout } from "./track-layout.ts";
import { KernelTrackNetwork } from "./kernel-track-network.ts";
import { NO_TRACK_INSTANCE } from "./track-network.ts";
import { freshLayoutKernel } from "../layout-kernel.test-support.ts";

const kernel = freshLayoutKernel();

const NINE_VOLT_SYSTEMS: ReadonlySet<string> = new Set(["ldraw:74746", "ldraw:32087"]);
const catalog = decodedOrThrow(decode(TrackCatalog, catalogJson), "track-catalog.json");
const pieces = catalog.pieces.filter(
  (piece) => NINE_VOLT_SYSTEMS.has(piece.system) && piece.status === "certified",
);
const specs = pieces.map((piece) => ({
  connectors: piece.connectors.map((connector) => connector.pose),
  routes: piece.routes.map(({ from, to }) => ({ from, to })),
}));

function indexOfKind(kind: TrackPiece["kind"]): number {
  const index = pieces.findIndex((piece) => piece.kind === kind);
  if (index < 0) throw new Error(`the certified 9V catalog has no ${kind}`);
  return index;
}

const STRAIGHT = indexOfKind("straight");
const CURVE = indexOfKind("curve");
const SWITCH = indexOfKind("switch");
const CROSSING = indexOfKind("crossing");
const ENTRY = 0;
const EXIT = 1;
const FAR_STUDS = 400n;
const APART_STUDS = 800n;
const FIRST_OWNER = 10;
const OWNERS = 3;
const PIECE_OFFSET = 100;
const UNRELATED_OWNER = 99;

function onLattice(xStuds: bigint, zStuds: bigint) {
  return pose16(zeta16([xStuds, 0n, 0n, 0n, zStuds, 0n, 0n, 0n]), 0);
}

function switchEnds() {
  const routes = specs[SWITCH]?.routes ?? [];
  const points = routes.find(
    (route) => routes.filter((other) => other.from === route.from).length > 1,
  )?.from;
  const [straightExit, divergingExit] = routes.map((route) => route.to);
  if (points === undefined || straightExit === undefined || divergingExit === undefined) {
    throw new Error("the switch has no end with two routes");
  }
  return { points, straightExit, divergingExit };
}

function fixture() {
  const layout = new TrackLayout(specs);
  const { points, straightExit, divergingExit } = switchEnds();
  const lineA = specs[CROSSING]?.routes[0];
  if (!lineA) throw new Error("the crossing has no route");
  const a = layout.place(STRAIGHT, POSE16_IDENTITY, 0);
  const s = layout.attach(SWITCH, points, { placement: a, connector: EXIT });
  const x = layout.attach(CROSSING, lineA.from, { placement: s, connector: straightExit });
  layout.attach(CURVE, ENTRY, { placement: s, connector: divergingExit });
  layout.attach(STRAIGHT, ENTRY, { placement: x, connector: lineA.to });
  const far = layout.place(STRAIGHT, onLattice(0n, FAR_STUDS), 0);
  const next = layout.attach(STRAIGHT, ENTRY, { placement: far, connector: EXIT });
  layout.place(STRAIGHT, layout.pose(next), 0);
  layout.place(STRAIGHT, onLattice(APART_STUDS, 0n), 0);
  return { layout, switchPlacement: s, crossingPlacement: x };
}

function endsOf(layout: TrackLayout): ReadonlyArray<PieceEnds> {
  return Array.from({ length: layout.count }, (_, p) => {
    const spec = layout.pieces[layout.piece(p)];
    if (!spec) throw new RangeError(`placement ${p} has no piece`);
    return pieceEnds(spec, {
      piece: layout.piece(p),
      pose: layout.pose(p),
      yPlates: layout.yPlates(p),
      rise: layout.rise(p),
      frame: layout.frame(p),
    });
  });
}

function worldMembers(layout: TrackLayout, ends: ReadonlyArray<PieceEnds>): GraphMembers {
  const network = new KernelTrackNetwork(freshLayoutKernel());
  network.insert({
    owner: UNRELATED_OWNER,
    piece: 0,
    instance: NO_TRACK_INSTANCE,
    frame: 0,
    yPlates: 0,
    ownerFrame: POSE16_IDENTITY,
    placement: onLattice(-APART_STUDS, -APART_STUDS),
    ends: (specs[STRAIGHT]?.connectors ?? []).map((pose) => ({ pose, risePlates: 0 })),
  });
  for (let p = layout.count - 1; p >= 0; p--) {
    const piece = ends[p];
    if (!piece) continue;
    network.insert({
      owner: FIRST_OWNER + (p % OWNERS),
      piece: PIECE_OFFSET + p,
      instance: NO_TRACK_INSTANCE,
      frame: piece.placement.frame.id,
      yPlates: layout.yPlates(p),
      ownerFrame: POSE16_IDENTITY,
      placement: POSE16_IDENTITY,
      ends: piece.ends.map((end) => ({
        pose: end.pose,
        risePlates: end.yPlates - layout.yPlates(p),
      })),
    });
  }
  return {
    network,
    member: (placement) => ({
      owner: FIRST_OWNER + (placement % OWNERS),
      piece: PIECE_OFFSET + placement,
    }),
    placementOf: (owner, piece) => {
      const placement = piece - PIECE_OFFSET;
      return owner === FIRST_OWNER + (placement % OWNERS) &&
        placement >= 0 &&
        placement < layout.count
        ? placement
        : -1;
    },
  };
}

function arrays(graph: TrackGraph) {
  return {
    placementCount: graph.placementCount,
    endStart: [...graph.endStart],
    endPlacement: [...graph.endPlacement],
    endConnector: [...graph.endConnector],
    endPartner: [...graph.endPartner],
    endXLdu: [...graph.endXLdu],
    endZLdu: [...graph.endZLdu],
    endHeading: [...graph.endHeading],
    endYPlates: [...graph.endYPlates],
    endFrame: [...graph.endFrame],
    edgePlacement: [...graph.edgePlacement],
    edgeRoute: [...graph.edgeRoute],
    edgeFromEnd: [...graph.edgeFromEnd],
    edgeToEnd: [...graph.edgeToEnd],
    outStart: [...graph.outStart],
    outEdges: [...graph.outEdges],
    successorStart: [...graph.successorStart],
    successors: [...graph.successors],
    edgeSwitch: [...graph.edgeSwitch],
    switchEnd: [...graph.switchEnd],
    openEnds: [...graph.openEnds],
    issues: graph.issues,
  };
}

describe("TrackGraph read from the one track network", () => {
  it("gives the same graph whoever owns each piece in the network and in whatever order they went in, keeping the edge, route, switch, open-end and coincident-end layout the simulator, plan rows and #1308's shared-piece rule rely on, with a switch, a crossing, three ends crowding one point and two ends facing the same way", () => {
    const { layout, switchPlacement, crossingPlacement } = fixture();
    const ends = endsOf(layout);
    const own = TrackGraph.of(layout, kernel);
    const world = TrackGraph.fromNetwork(layout, ends, worldMembers(layout, ends));

    const expectedRoutes = Array.from({ length: layout.count }, (_, p) =>
      (layout.pieces[layout.piece(p)]?.routes ?? []).map((route, r) => ({ p, r, route })),
    ).flat();
    const pairs = Array.from({ length: own.edgePlacement.length / 2 }, (_, k) => ({
      forward: [own.edgePlacement[2 * k], own.edgeRoute[2 * k]],
      reverse: [own.edgePlacement[2 * k + 1], own.edgeRoute[2 * k + 1]],
      reversesEnds:
        own.edgeFromEnd[2 * k] === own.edgeToEnd[2 * k + 1] &&
        own.edgeToEnd[2 * k] === own.edgeFromEnd[2 * k + 1],
      connectors: [
        own.endConnector[own.edgeFromEnd[2 * k] ?? 0],
        own.endConnector[own.edgeToEnd[2 * k] ?? 0],
      ],
    }));
    const switchPoints = own.switchEnd[0] ?? -1;
    const legs = own.outEdges.slice(own.outStart[switchPoints], own.outStart[switchPoints + 1]);
    const crossingRoutes = new Set(
      Array.from(own.edgePlacement.keys())
        .filter((edge) => own.edgePlacement[edge] === crossingPlacement)
        .map((edge) => edge >> 1),
    );
    const openPoints = Array.from(own.openEnds, (end) => {
      const placement = own.endPlacement[end] ?? 0;
      const at = ends[placement]?.ends[own.endConnector[end] ?? 0];
      return Object.is(own.endXLdu[end], at?.xLdu) && Object.is(own.endZLdu[end], at?.zLdu);
    });
    const crowded = own.issues.map((issue) => ({
      ends: issue.ends.length,
      partnered: issue.ends.some((end) => own.endPartner[end] !== -1),
    }));

    expect(arrays(world)).toEqual(arrays(own));
    expect(own.placementCount).toBe(layout.count);
    expect(pairs).toEqual(
      expectedRoutes.map(({ p, r, route }) => ({
        forward: [p, r],
        reverse: [p, r],
        reversesEnds: true,
        connectors: [route.from, route.to],
      })),
    );
    expect({
      switchPointsOnSwitch: own.endPlacement[switchPoints] === switchPlacement,
      switches: own.switchEnd.length,
      legs: Array.from(legs, (edge) => own.edgePlacement[edge] === switchPlacement),
      legRoutes: new Set(Array.from(legs, (edge) => edge >> 1)).size,
      crossingRoutes: crossingRoutes.size,
      openEnds: own.openEnds.length,
      openPointsExact: openPoints.every(Boolean),
      crowded,
    }).toEqual({
      switchPointsOnSwitch: true,
      switches: 1,
      legs: [true, true],
      legRoutes: 2,
      crossingRoutes: 2,
      openEnds: 13,
      openPointsExact: true,
      crowded: [
        { ends: 3, partnered: false },
        { ends: 2, partnered: false },
      ],
    });
  });
});
