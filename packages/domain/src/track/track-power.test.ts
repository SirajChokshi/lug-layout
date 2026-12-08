import { expect, it } from "vitest";
import { RAILS_POWERED, RAILS_UNKNOWN, RAILS_UNPOWERED, pieceRails } from "./track-power.ts";

const CONTACT = 494;
const MAIN = 16;

function ends(...colors: ReadonlyArray<number | null>) {
  return colors.map((railColor) => ({ railColor }));
}

it("reads a piece's rails as powered only when every end's rail colour is a contact colour, unpowered only when none is, and unknown when no end has one or they disagree", () => {
  const contacts = new Set([CONTACT]);

  expect(
    [
      ends(CONTACT, CONTACT),
      ends(MAIN, MAIN),
      ends(CONTACT, null),
      ends(null, null),
      ends(),
      ends(CONTACT, MAIN),
      [{}, {}],
    ].map((connectors) => pieceRails(connectors, contacts)),
  ).toEqual([
    RAILS_POWERED,
    RAILS_UNPOWERED,
    RAILS_POWERED,
    RAILS_UNKNOWN,
    RAILS_UNKNOWN,
    RAILS_UNKNOWN,
    RAILS_UNKNOWN,
  ]);
});
