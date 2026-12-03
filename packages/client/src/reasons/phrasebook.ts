import type { CoreReason, LayerReason, ReasonBlocker, ReasonRemedy } from "@brr/domain";
import type { RoadReason } from "../edit/road-reasons.ts";
import type { TrackReason } from "../edit/track-reasons.ts";
import type { RailReason } from "../trains/rail-reasons.ts";
import { builderName } from "./builder-name.ts";

export type AnyReason = CoreReason | LayerReason | TrackReason | RailReason | RoadReason;

export type ReasonCode = AnyReason["code"];

export interface BlockerName {
  readonly name: string;
  readonly sameAsHeld: boolean;
}

export interface ReasonWords {
  nameOf(blocker: ReasonBlocker): BlockerName | null;
}

const SOMETHING = "something";
const REMEDY_JOIN = " or ";
const LINE_JOIN = " · ";
const LAST_JOIN = " and ";
const LIST_JOIN = ", ";
const ONE_TURN = 1;
const HALF_TURN = 2;
const THREE_TURNS = 3;

function named(blocker: ReasonBlocker | undefined, words: ReasonWords): string {
  if (!blocker) return SOMETHING;
  return words.nameOf(blocker)?.name ?? SOMETHING;
}

function namedOr(blocker: ReasonBlocker | undefined, words: ReasonWords, fallback: string): string {
  const found = blocker ? words.nameOf(blocker) : null;
  return found?.name ?? fallback;
}

function namedOther(
  blocker: ReasonBlocker | undefined,
  words: ReasonWords,
  subject: string | null,
): string {
  if (!blocker) return SOMETHING;
  const found = words.nameOf(blocker);
  if (!found) return SOMETHING;
  const another = found.sameAsHeld || found.name === subject;
  return another ? `another ${found.name}` : found.name;
}

function namedAll(blockers: ReadonlyArray<ReasonBlocker>, words: ReasonWords): string {
  const names = [...new Set(blockers.map((blocker) => named(blocker, words)))];
  if (names.length === 0) return SOMETHING;
  const last = names.pop() ?? SOMETHING;
  return names.length === 0 ? last : `${names.join(LIST_JOIN)}${LAST_JOIN}${last}`;
}

function first(reason: AnyReason): ReasonBlocker | undefined {
  return reason.blockers[0];
}

function capitalised(text: string): string {
  return text.length === 0 ? text : `${text[0]?.toUpperCase() ?? ""}${text.slice(1)}`;
}

export function reasonText(
  reason: AnyReason,
  words: ReasonWords,
  subject: string | null = null,
): string {
  switch (reason.code) {
    case "core.overlap":
      return `Overlaps ${namedOther(first(reason), words, subject)}`;
    case "core.no-support":
      return "Nothing here to rest on";
    case "core.lift-strands":
      return `Can't replace the plates under it: ${namedAll(reason.blockers, words)} would be left without support`;
    case "core.shapes-pending":
      return `Waiting for part shapes to check it against ${named(first(reason), words)}…`;
    case "core.shape-missing":
      return `Can't check it against ${named(first(reason), words)}: the shape of ${reason.facts.part} didn't load`;
    case "core.connectors-pending":
      return "Its connectors are still being read, so it can't be checked here yet";
    case "layers.locked":
      return `Layer "${named(first(reason), words)}" is locked, so nothing can be added to it`;
    case "layers.hidden":
      return `Layer "${named(first(reason), words)}" is hidden, so nothing can be added to it`;
    case "track.crosses-piece":
      return `Crosses the ${namedOr(first(reason), words, "track")} laid there`;
    case "track.crosses-run":
      return "Crosses the run you're drawing";
    case "track.runs-into-model":
      return `Runs into ${namedOther(first(reason), words, subject)}`;
    case "track.on-studless-top":
      return `Would sit on ${named(first(reason), words)} where it has no studs`;
    case "track.locked-layer":
      return `The track there is on locked layer "${named(first(reason), words)}"`;
    case "track.train-on-piece":
      return `${named(first(reason), words)} stands on this track`;
    case "rolling.off-rails":
      return "Not on the rails";
    case "rolling.seat-by-click":
      return "Stands on the rails here: a click sets it on them";
    case "rolling.cuts-train":
      return `Cuts through ${named(first(reason), words)} standing there`;
    case "roads.overlap":
      return `Overlaps ${reason.facts.cells} ${reason.facts.cells === 1 ? "stud" : "studs"} of road`;
    default: {
      const unhandled: never = reason;
      throw new Error(`unhandled reason ${String(unhandled)}`);
    }
  }
}

function turnText(quarterTurns: number): string {
  switch (quarterTurns) {
    case ONE_TURN:
      return "R turns it to fit";
    case HALF_TURN:
      return "R twice turns it to fit";
    case THREE_TURNS:
      return "Shift+R turns it to fit";
    default:
      throw new RangeError(`a turn remedy is 1 to 3 quarter turns, not ${quarterTurns}`);
  }
}

export function remedyText(remedy: ReasonRemedy, words: ReasonWords): string {
  switch (remedy.kind) {
    case "turn":
      return turnText(remedy.quarterTurns);
    case "onto-rails":
      return "move it onto the track";
    case "clear":
      return `move or delete ${named(remedy.blocker, words)} first`;
    default: {
      const unhandled: never = remedy;
      throw new Error(`unhandled remedy ${String(unhandled)}`);
    }
  }
}

export function reasonLine(
  reason: AnyReason,
  words: ReasonWords,
  subject: string | null = null,
): string {
  const text = reasonText(reason, words, subject);
  if (reason.remedies.length === 0) return text;
  const remedies = reason.remedies.map((remedy) => remedyText(remedy, words)).join(REMEDY_JOIN);
  return `${text}${LINE_JOIN}${capitalised(remedies)}`;
}

function lowerFirst(line: string): string {
  return `${line[0]?.toLowerCase() ?? ""}${line.slice(1)}`;
}

export function reasonClause(reason: AnyReason, words: ReasonWords): string {
  return lowerFirst(reasonLine(reason, words));
}

export function subjectLine(subject: string, reason: AnyReason, words: ReasonWords): string {
  const name = builderName(subject);
  return `${name}: ${lowerFirst(reasonLine(reason, words, name))}`;
}
