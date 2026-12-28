import type { BrickCompiler } from "./brick-compiler.ts";

export type AuthoredTurn = readonly [
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
  number,
];

export interface AuthoredPlacement {
  readonly position: readonly [number, number, number];
  readonly turn: AuthoredTurn;
}

export interface LayoutPart {
  readonly name: string;
  readonly text: string;
  readonly placedAt: AuthoredPlacement | null;
  readonly moved: readonly [number, number, number];
}

const POSITION_TOKEN = 2;
const TURN_TOKEN = 5;

function authoredPlacement(line: string): AuthoredPlacement {
  const tokens = line.trim().split(/\s+/u).map(Number);
  const at = (index: number): number => tokens[index] ?? Number.NaN;
  const [p, t] = [POSITION_TOKEN, TURN_TOKEN];
  return {
    position: [at(p), at(p + 1), at(p + 2)],
    turn: [
      at(t),
      at(t + 1),
      at(t + 2),
      at(t + 3),
      at(t + 4),
      at(t + 5),
      at(t + 6),
      at(t + 7),
      at(t + 8),
    ],
  };
}

export function layoutParts(
  compiler: Pick<BrickCompiler, "layoutParts">,
  fileName: string,
  text: string,
): ReadonlyArray<LayoutPart> {
  const { texts, parts } = compiler.layoutParts(fileName, text);
  return parts.map(({ name, text: at, line, moved }) => {
    const own = texts[at];
    if (own === undefined) throw new Error(`layout part ${name} has no text ${at}`);
    return {
      name,
      text: own,
      placedAt: line === null ? null : authoredPlacement(line),
      moved,
    };
  });
}
