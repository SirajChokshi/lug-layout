import type { Change, Outcome, Subject } from "@brr/schema/outcome";
import { CHANGE, SUBJECT } from "./outcome-codes.ts";
import { builderName } from "./builder-name.ts";
import { countedNoun, placedNoun, type CountNoun } from "./count-nouns.ts";
import { reasonText, type LocationFormatter } from "./reason-text.ts";

export interface OutcomeAction {
  readonly name: string;
  readonly done: string;
  readonly refused?: string;
  readonly object?: string;
  readonly held?: string;
  readonly primaryOnly?: true;
}

export type OutcomeTone = "done" | "partial" | "refused" | "unchanged";

export interface OutcomeText {
  readonly tone: OutcomeTone;
  readonly headline: string;
  readonly detail: string | null;
}

const NOUNS: Readonly<Record<string, CountNoun>> = {
  [SUBJECT.placement]: placedNoun(1, 0),
  [SUBJECT.loosePart]: placedNoun(1, 1),
  [SUBJECT.part]: ["part", "parts"],
  [SUBJECT.trackPiece]: ["track piece", "track pieces"],
  [SUBJECT.train]: ["train", "trains"],
  [SUBJECT.vehicle]: ["vehicle", "vehicles"],
  [SUBJECT.layer]: ["layer", "layers"],
  [SUBJECT.group]: ["group", "groups"],
  [SUBJECT.selection]: ["item", "items"],
  [SUBJECT.catalogItem]: ["model", "models"],
  [SUBJECT.colour]: ["part in an unknown colour", "parts in unknown colours"],
  [SUBJECT.oldPart]: ["moved part", "moved parts"],
  [SUBJECT.modelSection]: ["loose shape", "loose shapes"],
  [SUBJECT.world]: ["world", "worlds"],
  [SUBJECT.file]: ["file", "files"],
  [SUBJECT.kit]: ["kit", "kits"],
  [SUBJECT.eventDetails]: ["event details", "event details"],
  [SUBJECT.tableType]: ["table type", "table types"],
  [SUBJECT.studioLine]: ["Studio part line", "Studio part lines"],
  [SUBJECT.modelLine]: ["damaged line", "damaged lines"],
  [SUBJECT.table]: ["table", "tables"],
  [SUBJECT.room]: ["room", "rooms"],
  [SUBJECT.obstacle]: ["obstacle", "obstacles"],
  [SUBJECT.aisle]: ["aisle", "aisles"],
  [SUBJECT.plan]: ["plan", "plans"],
};

const CHANGE_PHRASES: Readonly<Record<string, string>> = {
  [CHANGE.loopClosed]: "closed the loop",
};

const PIN_NOUN: CountNoun = ["pin", "pins"];
const OTHER_NOUN: CountNoun = ["item", "items"];

function countedKinds(byKind: ReadonlyMap<string, number>): string {
  const models = byKind.get(SUBJECT.placement) ?? 0;
  const looseParts = byKind.get(SUBJECT.loosePart) ?? 0;
  const placed = models + looseParts;
  const phrases = [...byKind].flatMap(([kind, count]) =>
    kind === SUBJECT.placement || kind === SUBJECT.loosePart
      ? []
      : [countedNoun(count, NOUNS[kind] ?? OTHER_NOUN)],
  );
  if (placed > 0) phrases.unshift(countedNoun(placed, placedNoun(placed, looseParts)));
  return listed(phrases);
}

function listed(phrases: ReadonlyArray<string>): string {
  if (phrases.length <= 1) return phrases[0] ?? "";
  return `${phrases.slice(0, -1).join(", ")} and ${phrases.at(-1) ?? ""}`;
}

export function subjectsText(subjects: ReadonlyArray<Subject>): string {
  const only = subjects.length === 1 ? subjects[0] : undefined;
  if (only?.name !== undefined) return only.name;
  const byKind = new Map<string, number>();
  for (const { kind } of subjects) byKind.set(kind, (byKind.get(kind) ?? 0) + 1);
  return countedKinds(byKind);
}

interface ChangedSubjects {
  readonly primary: ReadonlyArray<Subject>;
  readonly removed: ReadonlyArray<Subject>;
}

function changedSubjects(changes: ReadonlyArray<Change>): ChangedSubjects {
  const primary: Subject[] = [];
  const removed: Subject[] = [];
  const seen = new Set<string>();
  const add = (into: Subject[], subject: Subject): void => {
    const key = `${subject.kind} ${subject.id}`;
    if (seen.has(key)) return;
    seen.add(key);
    into.push(subject);
  };
  for (const change of changes) {
    switch (change.kind) {
      case "added":
      case "moved":
        add(primary, change.subject);
        break;
      case "replaced":
        add(primary, change.by);
        break;
      case "removed":
        add(removed, change.subject);
        break;
      case "extension":
        if (change.code === CHANGE.pinned) break;
        for (const subject of change.subjects) add(primary, subject);
        break;
      case "joined":
      case "unjoined":
      case "skipped":
        break;
      default: {
        const unhandled: never = change;
        throw new Error(`unhandled change ${JSON.stringify(unhandled)}`);
      }
    }
  }
  return { primary, removed };
}

function skippedText(changes: ReadonlyArray<Change>): string {
  const byKind = new Map<string, number>();
  for (const change of changes) {
    if (change.kind !== "skipped") continue;
    const kind = change.subject?.kind ?? "";
    byKind.set(kind, (byKind.get(kind) ?? 0) + change.count);
  }
  return `skipped ${countedKinds(byKind)}`;
}

function objectText(action: OutcomeAction, changes: ReadonlyArray<Change>): string {
  if (action.object !== undefined) return action.object;
  const { primary, removed } = changedSubjects(changes);
  return subjectsText(primary.length > 0 ? primary : removed);
}

function consequences(changes: ReadonlyArray<Change>): string[] {
  const phrases: string[] = [];
  for (const change of changes) {
    if (change.kind !== "extension") continue;
    const phrase =
      change.code === CHANGE.pinned
        ? `joined with ${countedNoun(change.subjects.length, PIN_NOUN)}`
        : CHANGE_PHRASES[change.code];
    if (phrase !== undefined && !phrases.includes(phrase)) phrases.push(phrase);
  }
  return phrases;
}

function doneText(action: OutcomeAction, changes: ReadonlyArray<Change>): string {
  const only = changes.length === 1 ? changes[0] : undefined;
  if (action.done === "" && only?.kind === "extension" && only.code === CHANGE.loopClosed) {
    return action.name;
  }
  const head = joined(action.done, objectText(action, changes));
  const after = consequences(changes);
  if (action.object === undefined && !action.primaryOnly) {
    const { primary, removed } = changedSubjects(changes);
    if (primary.length > 0 && removed.length > 0) after.unshift(`removed ${subjectsText(removed)}`);
  }
  return [head, ...after].join(", ");
}

function joined(head: string, tail: string): string {
  return tail === "" ? head : `${head} ${tail}`;
}

export function actionLabel(action: OutcomeAction, outcome: Outcome): string {
  const name = action.name.charAt(0).toLowerCase() + action.name.slice(1);
  return joined(name, objectText(action, outcome.changes));
}

export function outcomeText(
  action: OutcomeAction,
  outcome: Outcome,
  location?: LocationFormatter,
): OutcomeText {
  const context = {
    ...(action.held === undefined ? {} : { held: builderName(action.held) }),
    ...(location === undefined ? {} : { location }),
  };
  const reasons = outcome.reasons.map((reason) =>
    reasonText(
      reason,
      location !== undefined && outcome.status === "refused"
        ? { ...context, showPlace: true }
        : context,
    ),
  );
  const detail = reasons.length === 0 ? null : reasons.join("; ");
  switch (outcome.status) {
    case "applied":
      return { tone: "done", headline: doneText(action, outcome.changes), detail };
    case "partly-applied":
      return {
        tone: "partial",
        headline: `${doneText(action, outcome.changes)}, ${skippedText(outcome.changes)}`,
        detail,
      };
    case "refused":
      return { tone: "refused", headline: action.refused ?? action.name, detail };
    case "no-change":
      return { tone: "unchanged", headline: action.name, detail };
    default: {
      const unhandled: never = outcome.status;
      throw new Error(`unhandled status ${String(unhandled)}`);
    }
  }
}

export function spokenText({ headline, detail }: OutcomeText): string {
  return detail === null ? headline : `${headline}: ${detail}`;
}
