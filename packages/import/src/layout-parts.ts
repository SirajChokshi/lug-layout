import type { BrickCompiler } from "./brick-compiler.ts";
import { lineReference, sectionList, subfileName, type MpdSection } from "./custom-parts.ts";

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
}

const DRAWING_LINE = /^\s*[1-5](?:\s|$)/u;
const EXCHANGE_LINE = /^\s*0\s+BUFEXCHG\s/iu;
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

function reachedSections(
  lines: ReadonlyArray<string>,
  named: ReadonlyMap<string, MpdSection>,
): ReadonlySet<string> {
  const reached = new Set<string>();
  const pending: Array<ReadonlyArray<string>> = [lines];
  for (let from = pending.pop(); from !== undefined; from = pending.pop()) {
    for (const line of from) {
      const reference = lineReference(line);
      const section = reference === null ? undefined : named.get(reference);
      if (reference === null || section === undefined || reached.has(reference)) continue;
      reached.add(reference);
      pending.push(section.lines);
    }
  }
  return reached;
}

export function layoutParts(
  compiler: Pick<BrickCompiler, "readModel">,
  fileName: string,
  text: string,
): ReadonlyArray<LayoutPart> {
  const inlineParts = new Set(compiler.readModel(text).inlineParts.map((part) => part.inline));
  const sections = sectionList(text);
  const main = sections.find((s) => s.name !== null || s.lines.some((l) => DRAWING_LINE.test(l)));
  if (main === undefined) return [];
  const named = new Map(sections.flatMap((s) => (s.name === null ? [] : [[s.name, s] as const])));
  const isSubmodel = (line: string): boolean => {
    const reference = lineReference(line);
    return reference !== null && named.has(reference) && !inlineParts.has(reference);
  };
  const piece = (
    name: string,
    keep: (line: string, at: number) => boolean,
    placedAt: AuthoredPlacement | null,
  ): LayoutPart => {
    const kept = main.lines.filter((line, at) =>
      DRAWING_LINE.test(line) ? keep(line, at) : !EXCHANGE_LINE.test(line),
    );
    const reached = reachedSections(kept, named);
    const closure = sections.filter(
      (section) =>
        section !== main &&
        section.name !== null &&
        reached.has(section.name) &&
        named.get(section.name) === section,
    );
    return {
      name,
      text: [...kept, ...closure.flatMap((section) => section.lines)].join("\n"),
      placedAt,
    };
  };
  const submodels = main.lines.flatMap((line, index) => {
    const name = subfileName(line);
    return name !== null && isSubmodel(line)
      ? [piece(name, (_, at) => at === index, authoredPlacement(line))]
      : [];
  });
  const loose = main.lines.some((line) => DRAWING_LINE.test(line) && !isSubmodel(line));
  return loose ? [piece(fileName, (line) => !isSubmodel(line), null), ...submodels] : submodels;
}
