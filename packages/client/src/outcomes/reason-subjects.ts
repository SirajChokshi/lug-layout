import type { PlacementHandle } from "@brr/domain";
import {
  PART_SUBJECT,
  type Place,
  type Reason,
  type Remedy,
  type Subject,
} from "@brr/schema/outcome";
import { placementSubject } from "./edit-outcome.ts";
import { SUBJECT } from "./outcome-codes.ts";

export const HELD_ID = "held";

export interface SubjectModel {
  readonly handle?: PlacementHandle;
  readonly placeable: { readonly label: string };
}

export function heldSubject(name: string): Subject {
  return { kind: SUBJECT.held, id: HELD_ID, name };
}

export function modelSubject({ handle, placeable }: SubjectModel): Subject {
  return handle ? placementSubject(handle, placeable.label) : heldSubject(placeable.label);
}

export function trackPieceSubject(index: number, name: string | null): Subject {
  const subject = { kind: SUBJECT.trackPiece, id: String(index) };
  return name === null ? subject : { ...subject, name };
}

export function trainSubject(label: string): Subject {
  return { kind: SUBJECT.train, id: label, name: label };
}

export function layerSubject(id: number, name: string): Subject {
  return { kind: SUBJECT.layer, id: String(id), name };
}

export function hiddenLayerSubject(id: number, name: string): Subject {
  return { kind: SUBJECT.hiddenLayer, id: String(id), name };
}

export function namesHiddenLayer({ subjects }: Reason): boolean {
  return subjects.some((subject) => subject.kind === SUBJECT.hiddenLayer);
}

export function partSubject(id: string, name: string): Subject {
  return { kind: PART_SUBJECT, id, name };
}

export function planSubject(id: string, name: string): Subject {
  return { kind: SUBJECT.plan, id, name };
}

export function oldPartSubject(id: string, name: string): Subject {
  return { kind: SUBJECT.oldPart, id, name };
}

export function colourSubject(code: number, name: string): Subject {
  return { kind: SUBJECT.colour, id: String(code), name };
}

export function sameSubject(a: Subject | undefined, b: Subject | undefined): boolean {
  if (!a || !b) return a === b;
  return a.kind === b.kind && a.id === b.id && a.name === b.name;
}

export function memberSubject(label: string): Subject {
  return { kind: SUBJECT.member, id: label, name: label };
}

export function layoutPieceSubject(name: string): Subject {
  return { kind: SUBJECT.layoutPiece, id: name, name };
}

export function ledBy(reason: Reason, lead: Subject): Reason {
  return { ...reason, subjects: [lead, ...reason.subjects] };
}

function samePlace(a: Place | undefined, b: Place | undefined): boolean {
  if (!a || !b) return a === b;
  return a.x === b.x && a.y === b.y && a.z === b.z;
}

function samePlacedSubjects(a: ReadonlyArray<Subject>, b: ReadonlyArray<Subject>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (!sameSubject(a[i], b[i]) || !samePlace(a[i]?.at, b[i]?.at)) return false;
  }
  return true;
}

function sameRemedies(
  a: ReadonlyArray<Remedy> | undefined,
  b: ReadonlyArray<Remedy> | undefined,
): boolean {
  if (!a || !b) return a === b;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    const x = a[i];
    const y = b[i];
    if (!x || !y || x.code !== y.code || x.turn !== y.turn) return false;
    if (!samePlacedSubjects(x.subjects, y.subjects)) return false;
  }
  return true;
}

export function sameReason(a: Reason, b: Reason): boolean {
  if (a === b) return true;
  return (
    a.code === b.code &&
    a.count === b.count &&
    a.detail === b.detail &&
    samePlace(a.at, b.at) &&
    samePlacedSubjects(a.subjects, b.subjects) &&
    sameRemedies(a.remedies, b.remedies)
  );
}
