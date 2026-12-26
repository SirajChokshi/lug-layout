import type { TrackPiece } from "@brr/schema/bundle";
import { conjugateZeta16, pose16, pose16Equals, type Pose16 } from "@brr/math";

export type Lever = "straight" | "branching";

const LIBRARY_PREFIX = /^[a-z]+:/u;
const NAME_PART = "-";
const TITLE_WORD = " ";

export interface PieceElement {
  readonly element: string;
  readonly title: string;
}

interface Entry {
  readonly index: number;
  readonly piece: TrackPiece;
  readonly element: string;
  readonly lever: Lever | null;
  readonly title: string;
  readonly positions: ReadonlyArray<number>;
}

function mirrorPose(pose: Pose16): Pose16 {
  return pose16(conjugateZeta16(pose.position), -pose.heading);
}

function mirrors(a: TrackPiece, b: TrackPiece): boolean {
  if (a.connectors.length !== b.connectors.length) return false;
  return a.connectors.every((end) => {
    const image = mirrorPose(end.pose);
    return b.connectors.some((other) => pose16Equals(image, other.pose));
  });
}

function setRouteEnds(piece: TrackPiece): ReadonlyArray<Pose16> {
  const route = piece.routes[piece.form?.setRoute ?? -1];
  if (!route) return [];
  return [route.from, route.to].flatMap((end) => piece.connectors[end]?.pose ?? []);
}

function setsTheMirroredRoute(a: TrackPiece, b: TrackPiece): boolean {
  const [from, to] = setRouteEnds(a).map(mirrorPose);
  const [otherFrom, otherTo] = setRouteEnds(b);
  if (!from || !to || !otherFrom || !otherTo) return a.form === undefined && b.form === undefined;
  return (
    (pose16Equals(from, otherFrom) && pose16Equals(to, otherTo)) ||
    (pose16Equals(from, otherTo) && pose16Equals(to, otherFrom))
  );
}

function sharedStart(texts: ReadonlyArray<string>, separator: string): string {
  const words = texts.map((text) => text.split(separator));
  const [first = []] = words;
  let count = 0;
  while (count < first.length && words.every((other) => other[count] === first[count])) count++;
  return first.slice(0, count).join(separator);
}

function leverOf(piece: TrackPiece): Lever {
  const set = piece.routes[piece.form?.setRoute ?? -1];
  return set?.segments.every((segment) => segment.kind === "straight") ? "straight" : "branching";
}

const NO_MIRROR = -1;

export class TrackPieceSet {
  private readonly entries = new Map<number, Entry>();
  private readonly mirrors: Int32Array;

  constructor(pieces: ReadonlyArray<readonly [number, TrackPiece]>) {
    const byId = new Map(pieces.map(([index, piece]) => [piece.id, { index, piece }]));
    for (const [index, piece] of pieces) {
      const group = [piece.id, ...(piece.form?.others ?? [])]
        .flatMap((id) => byId.get(id) ?? [])
        .toSorted(
          (a, b) =>
            (a.piece.form?.setRoute ?? 0) - (b.piece.form?.setRoute ?? 0) || a.index - b.index,
        );
      const formed = group.length > 1;
      const named = (texts: ReadonlyArray<string>, own: string, separator: string): string =>
        (formed ? sharedStart(texts, separator) : "") || own;
      this.entries.set(index, {
        index,
        piece,
        element: named(
          group.map((position) => position.piece.part),
          piece.part,
          NAME_PART,
        ),
        lever: formed ? leverOf(piece) : null,
        title: named(
          group.map((position) => position.piece.title),
          piece.title,
          TITLE_WORD,
        ),
        positions: formed ? group.map((position) => position.index) : [],
      });
    }
    let last = -1;
    for (const index of this.entries.keys()) last = Math.max(last, index);
    this.mirrors = new Int32Array(last + 1).fill(NO_MIRROR);
    for (const index of this.entries.keys()) {
      this.mirrors[index] = this.mirrorOf(index) ?? NO_MIRROR;
    }
  }

  private entry(index: number): Entry {
    const entry = this.entries.get(index);
    if (!entry) throw new RangeError(`catalog piece ${index} is not a placeable track piece`);
    return entry;
  }

  palette(): ReadonlyArray<number> {
    return [...this.entries.values()]
      .filter((entry) => entry.positions.length === 0 || entry.positions[0] === entry.index)
      .map((entry) => entry.index);
  }

  lever(index: number): Lever | null {
    return this.entry(index).lever;
  }

  element(index: number): PieceElement {
    const { element, title } = this.entry(index);
    return { element, title };
  }

  label(index: number): string {
    return `${this.partNumber(index)} ${this.entry(index).title}`;
  }

  partNumber(index: number): string {
    return this.entry(index).element.replace(LIBRARY_PREFIX, "");
  }

  thrown(index: number): number | null {
    const { positions } = this.entry(index);
    return positions[(positions.indexOf(index) + 1) % positions.length] ?? null;
  }

  mirrored(index: number): number | null {
    this.entry(index);
    const mirror = this.mirrors[index] ?? NO_MIRROR;
    return mirror === NO_MIRROR ? null : mirror;
  }

  private mirrorOf(index: number): number | null {
    const entry = this.entry(index);
    if (entry.piece.kind !== "switch") return null;
    for (const other of this.entries.values()) {
      if (other === entry || entry.positions.includes(other.index)) continue;
      if (mirrors(entry.piece, other.piece) && setsTheMirroredRoute(entry.piece, other.piece)) {
        return other.index;
      }
    }
    return null;
  }
}
