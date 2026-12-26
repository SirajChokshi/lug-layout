import { pose16, zeta16 } from "@brr/math";
import { TrackCatalog, type TrackPiece } from "@brr/schema/bundle";
import { decode } from "@brr/schema/decode";
import { expect, it } from "vitest";
import trackCatalogFacts from "../../../../docs/verified-facts/track-catalog.json" with { type: "json" };
import { TrackPieceSet } from "./track-pieces.ts";

const HALF_TURN = 8;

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

function myPiece(
  name: string,
  title: string,
  branchZ: bigint | null,
  form?: TrackPiece["form"],
): TrackPiece {
  const through = {
    from: 0,
    to: 1,
    lengthLdu: 640,
    segments: [{ kind: "straight" as const, lengthLdu: 640 }],
  };
  const branch = {
    from: 0,
    to: 2,
    lengthLdu: 650,
    segments: [0.5, -0.5].map((sweepRadians) => ({
      kind: "arc" as const,
      radiusLdu: 400,
      sweepRadians,
    })),
  };
  return {
    id: `custom:${name}`,
    part: `custom:${name}`,
    title,
    kind: branchZ === null ? "straight" : "switch",
    system: "custom:my-straight",
    joinClass: "lego-train",
    status: "certified",
    connectors: [
      end(0n, 0n, HALF_TURN),
      end(32n, 0n, 0),
      ...(branchZ === null ? [] : [end(32n, branchZ, 0)]),
    ],
    routes: branchZ === null ? [through] : [through, branch],
    size: { straightStuds: 32, radiusStuds: null, turnSteps: null },
    partFrame: { xLdu: 0, zLdu: 0, headingHalfSteps: 0 },
    ...(form === undefined ? {} : { form }),
  };
}

const positions = (name: string, others: ReadonlyArray<string>, setRoute: number) => ({
  others: others.map((other) => `custom:${name}-${other}`),
  setRoute,
});

const MY_PIECES: ReadonlyArray<readonly [number, TrackPiece]> = [
  myPiece("my-straight", "My straight", null),
  myPiece("my-points-thrown", "My points thrown", 8n, positions("my-points", ["closed"], 1)),
  myPiece("my-points-closed", "My points closed", 8n, positions("my-points", ["thrown"], 0)),
  myPiece(
    "my-far-points-f1",
    "My far points Branching",
    -8n,
    positions("my-far-points", ["f2"], 1),
  ),
  myPiece("my-far-points-f2", "My far points Straight", -8n, positions("my-far-points", ["f1"], 0)),
  myPiece("my-yard-f2", "My yard Branching", 16n),
  myPiece("my-lone-points", "My lone points", 8n, positions("my-lone-points", ["lost"], 1)),
].map((piece, index) => [index, piece] as const);

const [STRAIGHT, THROWN, CLOSED, FAR_THROWN, FAR_CLOSED, YARD, LONE] = [0, 1, 2, 3, 4, 5, 6];

it("offers one palette entry for the positions of a builder's own points, and throws between them by the route each sets, whatever the files are called", () => {
  const set = new TrackPieceSet(MY_PIECES);

  expect(set.palette()).toEqual([STRAIGHT, CLOSED, FAR_CLOSED, YARD, LONE]);
  expect([THROWN, CLOSED, FAR_THROWN, FAR_CLOSED].map((index) => set.lever(index))).toEqual([
    "branching",
    "straight",
    "branching",
    "straight",
  ]);
  expect([THROWN, CLOSED, FAR_THROWN, FAR_CLOSED].map((index) => set.thrown(index))).toEqual([
    CLOSED,
    THROWN,
    FAR_CLOSED,
    FAR_THROWN,
  ]);
});

it("gives a piece no lever when no other position of it is among the pieces, though its name ends like a position's or it names one that is missing", () => {
  const set = new TrackPieceSet(MY_PIECES);

  expect([STRAIGHT, YARD, LONE].map((index) => [set.lever(index), set.thrown(index)])).toEqual([
    [null, null],
    [null, null],
    [null, null],
  ]);
  expect(set.element(YARD)).toEqual({ element: "custom:my-yard-f2", title: "My yard Branching" });
});

it("names the positions of one piece by what their names and titles share", () => {
  const set = new TrackPieceSet(MY_PIECES);

  expect([THROWN, CLOSED].map((index) => set.element(index))).toEqual([
    { element: "custom:my-points", title: "My points" },
    { element: "custom:my-points", title: "My points" },
  ]);
  expect(set.label(FAR_THROWN)).toBe("my-far-points My far points");
});

it("mirrors a position onto the position of the mirrored piece that sets the mirrored route", () => {
  const set = new TrackPieceSet(MY_PIECES);

  expect([THROWN, CLOSED, FAR_THROWN, FAR_CLOSED].map((index) => set.mirrored(index))).toEqual([
    FAR_THROWN,
    FAR_CLOSED,
    THROWN,
    CLOSED,
  ]);
  expect(set.mirrored(STRAIGHT)).toBe(null);
});

it("offers each pinned 9V switch once, set straight, and throws and mirrors it by the positions measured on its files", () => {
  const decoded = decode(TrackCatalog, trackCatalogFacts);
  if (!decoded.ok) throw new Error(JSON.stringify(decoded.issues));
  const pieces = decoded.value.pieces.map((piece, index) => [index, piece] as const);
  const set = new TrackPieceSet(pieces);
  const indexOf = (id: string) => pieces.find(([, piece]) => piece.id === id)?.[0] ?? -1;
  const idOf = (index: number | null) => pieces.find(([at]) => at === index)?.[1].id ?? null;
  const switches = ["ldraw:75541-f1", "ldraw:75541-f2", "ldraw:75542-f1", "ldraw:75542-f2"];

  expect(
    set
      .palette()
      .map(idOf)
      .filter((id) => id !== null && switches.includes(id)),
  ).toEqual(["ldraw:75541-f1", "ldraw:75542-f1"]);
  expect(
    switches.map((id) => {
      const index = indexOf(id);
      return [set.lever(index), idOf(set.thrown(index)), idOf(set.mirrored(index))];
    }),
  ).toEqual([
    ["straight", "ldraw:75541-f2", "ldraw:75542-f1"],
    ["branching", "ldraw:75541-f1", "ldraw:75542-f2"],
    ["straight", "ldraw:75542-f2", "ldraw:75541-f1"],
    ["branching", "ldraw:75542-f1", "ldraw:75541-f2"],
  ]);
  expect(set.element(indexOf("ldraw:75541-f2"))).toEqual({
    element: "ldraw:75541",
    title: "Train Track 9V Switch Right",
  });
});
