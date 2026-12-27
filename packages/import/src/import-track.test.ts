import { readFileSync } from "node:fs";
import { pieceRails, RAILS_POWERED, RAILS_UNKNOWN, RAILS_UNPOWERED } from "@brr/domain";
import { CUSTOM_PART_NAMESPACE } from "@brr/schema/bundle";
import { describe, expect, it } from "vitest";
import { withoutReservedPaths } from "./custom-parts.ts";
import { importedTrack, trackReport } from "./import-track.ts";

const IMPORT_PIECES = new URL(
  "../../test-fixtures/compiler-wire/track-geometry-import-pieces.json",
  import.meta.url,
);
const NINE_VOLT_STRAIGHT = "my-9v-straight";
const PLASTIC_STRAIGHT = "my-straight";
const TWO_COLOUR_STRAIGHT = "my-two-colour-straight";
const VENDOR_CURVE = "FxTrackR56";
const RAIL_COLOR = "railColor";
const OWN_RAIL_TOP = "-7.5";

type Connector = Readonly<Record<string, unknown>>;
type Row = Readonly<Record<string, unknown>> & {
  readonly part: string;
  readonly piece?: { readonly connectors: ReadonlyArray<Connector>; readonly railTopY?: unknown };
};

function compilerRows(): ReadonlyArray<Row> {
  const exchange: { readonly reply: { readonly result: ReadonlyArray<Row> } } = JSON.parse(
    readFileSync(IMPORT_PIECES, "utf8"),
  );
  return exchange.reply.result;
}

function customId(part: string): string {
  return `${CUSTOM_PART_NAMESPACE}${part}`;
}

function candidatesOf(rows: ReadonlyArray<Row>): ReadonlyMap<string, string> {
  return new Map(rows.map(({ part }) => [part, customId(part)]));
}

function replyColors(rows: ReadonlyArray<Row>, part: string): ReadonlyArray<unknown> {
  const connectors = rows.find((row) => row.part === part)?.piece?.connectors;
  if (connectors === undefined) throw new Error(`the reply builds no piece for ${part}`);
  return connectors.map((connector) => connector[RAIL_COLOR]);
}

function contactColorOf(rows: ReadonlyArray<Row>): number {
  const color = replyColors(rows, NINE_VOLT_STRAIGHT)[0];
  if (typeof color !== "number") throw new Error(`${NINE_VOLT_STRAIGHT} has no rail colour`);
  return color;
}

function withoutRailColor(rows: ReadonlyArray<Row>): ReadonlyArray<Row> {
  return rows.map((row) =>
    row.piece === undefined
      ? row
      : {
          ...row,
          piece: {
            ...row.piece,
            connectors: row.piece.connectors.map((connector) =>
              Object.fromEntries(Object.entries(connector).filter(([key]) => key !== RAIL_COLOR)),
            ),
          },
        },
  );
}

describe("a user's own track through the compiler's import-pieces reply", () => {
  it("keeps the colour each end's rail heads are drawn in, so only the user's 9V straight is powered", () => {
    const rows = compilerRows();
    const contact = contactColorOf(rows);
    const { pieces } = importedTrack(rows, candidatesOf(rows));
    const parts = [NINE_VOLT_STRAIGHT, PLASTIC_STRAIGHT, VENDOR_CURVE];
    expect(
      parts.map((part) =>
        pieces
          .find((piece) => piece.part === customId(part))
          ?.connectors.map(({ railColor }) => railColor),
      ),
    ).toEqual(parts.map((part) => replyColors(rows, part)));
    expect(
      parts.map((part) => {
        const piece = pieces.find(({ part: id }) => id === customId(part));
        return piece === undefined ? null : pieceRails(piece.connectors, new Set([contact]));
      }),
    ).toEqual([RAILS_POWERED, RAILS_UNPOWERED, RAILS_UNPOWERED]);
  });

  it("keeps why an end's rail colour isn't measured, so the user's straight with rails in two plain colours counts as neither", () => {
    const rows = compilerRows();
    const piece = importedTrack(rows, candidatesOf(rows)).pieces.find(
      ({ part }) => part === customId(TWO_COLOUR_STRAIGHT),
    );
    const reply = rows.find(({ part }) => part === TWO_COLOUR_STRAIGHT)?.piece?.connectors;
    expect(piece?.connectors.map(({ railColorReason }) => railColorReason)).toEqual(
      reply?.map(({ railColorReason }) => railColorReason),
    );
    expect(piece?.connectors.map(({ railColorReason }) => railColorReason?.kind)).toEqual([
      "mixed-heads",
      "mixed-heads",
    ]);
    expect(
      piece === undefined ? null : pieceRails(piece.connectors, new Set([contactColorOf(rows)])),
    ).toBe(RAILS_UNKNOWN);
  });

  it("takes each user's piece's rail top from the height the compiler measured on that piece", () => {
    const rows = compilerRows().map((row) =>
      row.part === PLASTIC_STRAIGHT && row.piece !== undefined
        ? { ...row, piece: { ...row.piece, railTopY: OWN_RAIL_TOP } }
        : row,
    );
    const { pieces } = importedTrack(rows, candidatesOf(rows));
    const topOf = (part: string) => pieces.find((piece) => piece.part === customId(part))?.railTopY;
    expect([topOf(PLASTIC_STRAIGHT), topOf(NINE_VOLT_STRAIGHT)]).toEqual([
      OWN_RAIL_TOP,
      rows.find((row) => row.part === NINE_VOLT_STRAIGHT)?.piece?.railTopY,
    ]);
  });

  it("leaves a user's piece whose ends identify to no rail without a rail top", () => {
    const rows = compilerRows();
    const reply = rows.find((row) => row.part === VENDOR_CURVE)?.piece;
    expect(reply?.connectors.every((connector) => connector["railPart"] === null)).toBe(true);
    const piece = importedTrack(rows, candidatesOf(rows)).pieces.find(
      ({ part }) => part === customId(VENDOR_CURVE),
    );
    expect(piece).toBeDefined();
    expect(piece?.railTopY).toBeUndefined();
  });

  it("keeps a user's own track part nested in their assembly as that part, beside catalog track", () => {
    const identity = ["1", "0", "0", "0", "0", "1", "0", "0", "0", "0", "1", "0"];
    const rows: ReadonlyArray<Row> = [
      {
        part: "brr-custom/abc/my-assembly",
        faceEnds: 0,
        gate: [],
        placed: [
          { part: "3228bc01", matrix: identity },
          { part: "brr-custom/abc/my-own-curve", matrix: identity },
        ],
      },
    ];
    const candidates = new Map([
      ["brr-custom/abc/my-assembly", customId("abc/my-assembly")],
      ["brr-custom/abc/my-own-curve", customId("abc/my-own-curve")],
    ]);
    expect(importedTrack(rows, candidates).placed.map((sub) => sub.catalogPart)).toEqual([
      "ldraw:3228bc01",
      customId("abc/my-own-curve"),
    ]);
  });

  it("names a system after the user's own piece whose file name has spaces, which its custom part id keeps", () => {
    const rows = compilerRows();
    const spaced = customId("0123456789ab/my wide curve.dat");
    const { pieces } = importedTrack(
      rows,
      new Map([...candidatesOf(rows), [VENDOR_CURVE, spaced]]),
    );
    expect(pieces.find(({ part }) => part === spaced)?.system).toBe(spaced);
  });

  it("reports a user's own track by the names of the user's files, in its row, its system, its reasons and the track it places", () => {
    const hash = "0123456789ab";
    const identity = ["1", "0", "0", "0", "0", "1", "0", "0", "0", "0", "1", "0"];
    const path = (file: string) => `brr-custom/${hash}/${file}`;
    const id = (file: string) => customId(`${hash}/${file}.dat`);
    const curve = compilerRows().find(({ part }) => part === VENDOR_CURVE);
    const rows: ReadonlyArray<Row> = [
      { ...curve, part: path("my-curve"), system: { own: path("my-curve") } },
      {
        part: path("my-buffer"),
        refusal: `${path("my-buffer")}: no rail pair at the reference end`,
      },
      {
        part: path("my-damaged"),
        unreadable: `${path("my-damaged")} places a file it doesn't have`,
      },
      {
        part: path("my-assembly"),
        faceEnds: 0,
        gate: [],
        placed: [
          { part: "3228bc01", matrix: identity },
          { part: path("my-curve"), matrix: identity },
        ],
      },
    ];
    const files = ["my-curve", "my-buffer", "my-damaged", "my-assembly"];
    const track = importedTrack(rows, new Map(files.map((file) => [path(file), id(file)])));
    expect(
      trackReport(track, withoutReservedPaths).map(
        ({ name, outcome, system, placed, unreadable, refusal }) => ({
          name,
          outcome,
          system,
          placed,
          reason: unreadable ?? refusal,
        }),
      ),
    ).toEqual([
      {
        name: "my-curve.dat",
        outcome: "derived",
        system: "my-curve.dat",
        placed: [],
        reason: null,
      },
      {
        name: "my-buffer.dat",
        outcome: "none",
        system: null,
        placed: [],
        reason: "my-buffer: no rail pair at the reference end",
      },
      {
        name: "my-damaged.dat",
        outcome: "none",
        system: null,
        placed: [],
        reason: "my-damaged places a file it doesn't have",
      },
      {
        name: "my-assembly.dat",
        outcome: "placed",
        system: null,
        placed: ["ldraw:3228bc01", "my-curve"],
        reason: null,
      },
    ]);
  });

  it("refuse a reply whose connectors carry no rail colour, which the protocol requires as a colour or null", () => {
    const rows = compilerRows();
    expect(() => importedTrack(withoutRailColor(rows), candidatesOf(rows))).toThrow(
      /^imported track: .*railColor/u,
    );
  });
});
