import type { ConsistHandle } from "@brr/domain";
import { expect, it } from "vitest";
import type { PlacedModel } from "./placed-chunks.ts";
import { Selection, type SelectionMember } from "./selection.ts";

const STATION = {} as PlacedModel;
const SHOP = {} as PlacedModel;
const REBUILT_STATION = {} as PlacedModel;
const TRAINS = [{} as ConsistHandle, {} as ConsistHandle];
const NUMBERS = [0, 1, 7];

function wholeMembers(): SelectionMember[] {
  return [
    { kind: "model", model: STATION },
    { kind: "model", model: SHOP },
    ...NUMBERS.map((placement): SelectionMember => ({ kind: "track", placement })),
    ...TRAINS.map((train): SelectionMember => ({ kind: "train", train })),
  ];
}

function everyMember(): SelectionMember[] {
  return [
    ...wholeMembers(),
    ...[STATION, SHOP].flatMap((model) =>
      NUMBERS.map((node): SelectionMember => ({ kind: "child", model, node })),
    ),
    ...TRAINS.flatMap((train) =>
      NUMBERS.map((member): SelectionMember => ({ kind: "vehicle", train, member })),
    ),
  ];
}

it("holds each chosen member once, in the order chosen, and has only the members it holds now", () => {
  const selection = new Selection();
  const held = (): number[] =>
    everyMember().flatMap((member, index) => (selection.has(member) ? [index] : []));
  const eachAlone = everyMember().map((member) => {
    selection.replace([member], null);
    return held();
  });
  const chosen = [...wholeMembers(), ...wholeMembers().toReversed()];
  selection.replace(chosen, null);
  const kept = selection.members.map((member) => chosen.indexOf(member));
  const chosenTwice = held();
  selection.toggle({ kind: "track", placement: 1 });
  const pieceToggled = held();
  selection.swap(STATION, REBUILT_STATION);
  const stationSwapped = held();
  selection.replace([], null);

  expect({
    eachAlone,
    kept,
    chosenTwice,
    pieceToggled,
    stationSwapped,
    cleared: held(),
  }).toEqual({
    eachAlone: everyMember().map((_, index) => [index]),
    kept: [0, 1, 2, 3, 4, 5, 6],
    chosenTwice: [0, 1, 2, 3, 4, 5, 6],
    pieceToggled: [0, 1, 2, 4, 5, 6],
    stationSwapped: [1, 2, 4, 5, 6],
    cleared: [],
  });
});
