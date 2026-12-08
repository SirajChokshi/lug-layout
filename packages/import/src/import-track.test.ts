import { readFileSync } from "node:fs";
import { pieceRails, RAILS_POWERED, RAILS_UNKNOWN, RAILS_UNPOWERED } from "@brr/domain";
import { CUSTOM_PART_NAMESPACE } from "@brr/schema/bundle";
import { describe, expect, it } from "vitest";
import { importedTrack } from "./import-track.ts";

const IMPORT_PIECES = new URL(
  "../../test-fixtures/compiler-wire/track-geometry-import-pieces.json",
  import.meta.url,
);
const NINE_VOLT_STRAIGHT = "my-9v-straight";
const PLASTIC_STRAIGHT = "my-straight";
const VENDOR_CURVE = "FxTrackR56";
const RAIL_COLOR = "railColor";

type Connector = Readonly<Record<string, unknown>>;
type Row = Readonly<Record<string, unknown>> & {
  readonly part: string;
  readonly piece?: { readonly connectors: ReadonlyArray<Connector> };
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

  it("still import when no connector carries a rail colour, which then counts as neither powered nor unpowered", () => {
    const rows = compilerRows();
    const contact = contactColorOf(rows);
    const { pieces } = importedTrack(withoutRailColor(rows), candidatesOf(rows));
    expect(pieces.flatMap((piece) => piece.connectors.map(({ railColor }) => railColor))).toEqual(
      pieces.flatMap((piece) => piece.connectors.map(() => undefined)),
    );
    expect(pieces.map((piece) => pieceRails(piece.connectors, new Set([contact])))).toEqual(
      pieces.map(() => RAILS_UNKNOWN),
    );
  });
});
