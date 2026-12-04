import { readFileSync } from "node:fs";
import { pieceRails, RAILS_POWERED, RAILS_UNKNOWN } from "@brr/domain";
import { CUSTOM_PART_NAMESPACE } from "@brr/schema/bundle";
import { describe, expect, it } from "vitest";
import { importedTrack } from "./import-track.ts";

const IMPORT_PIECES = new URL(
  "../../test-fixtures/compiler-wire/track-geometry-import-pieces.json",
  import.meta.url,
);
const METAL_STRAIGHT = "my-metal-straight";
const ONE_CONTACT_RAIL = "my-one-contact-rail";
const RAIL_COLOR = "railColor";

type Connector = Readonly<Record<string, unknown>>;
type Row = Readonly<Record<string, unknown>> & {
  readonly piece: { readonly connectors: ReadonlyArray<Connector> };
};

function compilerRows(): ReadonlyArray<Row> {
  const exchange: { readonly reply: { readonly result: ReadonlyArray<Row> } } = JSON.parse(
    readFileSync(IMPORT_PIECES, "utf8"),
  );
  return exchange.reply.result;
}

const candidates: ReadonlyMap<string, string> = new Map(
  [METAL_STRAIGHT, ONE_CONTACT_RAIL].map((part) => [part, `${CUSTOM_PART_NAMESPACE}${part}`]),
);

function contactColorOf(rows: ReadonlyArray<Row>): number {
  const color = rows[0]?.piece.connectors[0]?.[RAIL_COLOR];
  if (typeof color !== "number") throw new Error(`${METAL_STRAIGHT} has no rail colour`);
  return color;
}

function withoutRailColor(rows: ReadonlyArray<Row>): ReadonlyArray<Row> {
  return rows.map((row) => ({
    ...row,
    piece: {
      ...row.piece,
      connectors: row.piece.connectors.map((connector) =>
        Object.fromEntries(Object.entries(connector).filter(([key]) => key !== RAIL_COLOR)),
      ),
    },
  }));
}

describe("a user's own straights through the compiler's import-pieces reply", () => {
  it("keep the colour each end's rail heads are drawn in, and null where the heads differ", () => {
    const rows = compilerRows();
    const contact = contactColorOf(rows);
    const { pieces } = importedTrack(rows, candidates);
    expect(pieces.map((piece) => piece.part)).toEqual([...candidates.values()]);
    expect(pieces.map((piece) => piece.connectors.map(({ railColor }) => railColor))).toEqual([
      [contact, contact],
      [null, null],
    ]);
    expect(pieces.map((piece) => pieceRails(piece.connectors, new Set([contact])))).toEqual([
      RAILS_POWERED,
      RAILS_UNKNOWN,
    ]);
  });

  it("still import when no connector carries a rail colour, which then counts as neither powered nor unpowered", () => {
    const rows = compilerRows();
    const contact = contactColorOf(rows);
    const { pieces } = importedTrack(withoutRailColor(rows), candidates);
    expect(pieces.map((piece) => piece.part)).toEqual([...candidates.values()]);
    expect(pieces.map((piece) => piece.connectors.map(({ railColor }) => railColor))).toEqual([
      [undefined, undefined],
      [undefined, undefined],
    ]);
    expect(pieces.map((piece) => pieceRails(piece.connectors, new Set([contact])))).toEqual([
      RAILS_UNKNOWN,
      RAILS_UNKNOWN,
    ]);
  });
});
