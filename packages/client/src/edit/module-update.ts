import { INSTANCE_MATRIX_FLOATS } from "@brr/render";
import type { ModelCredit } from "../scene/viewer-scene.ts";
import type { Placeable } from "./placeable.ts";

export type ModuleMatch =
  | "same-file"
  | "renamed"
  | "same-name"
  | "other-author"
  | "same-title"
  | "same-build";

const MATCH_RANK: Readonly<Record<ModuleMatch, number>> = {
  "same-file": 6,
  renamed: 5,
  "same-name": 4,
  "other-author": 3,
  "same-title": 2,
  "same-build": 1,
};

const EXTENSION = /\.(ldr|mpd|io|dat)$/iu;
const VERSION_WORD =
  /^(v|ver|vers|version|rev|r)\d+[a-z]?$|^(ver|vers|version|rev|revision|final|latest|updated|update|new|draft|fixed|old|copy|wip|edit|edited)$/u;
const DATE_WORD = /^(\d{8}|\d{4})$/u;
const PARENTHESIZED_NUMBER = /\(\s*\d+\s*\)/gu;
const LEADING_COPY = /^(copy of|copia de|copie de)\s+/u;
const GENERIC_TITLES: ReadonlySet<string> = new Set([
  "",
  "untitled",
  "unnamed",
  "model",
  "ldraw model",
  "untitled model",
  "untitled.ldr",
  "main model",
  "exported from leo cad",
  "exported from leocad",
  "exported from studio",
]);
const MIN_SHARED_PARTS = 3;
const MATRIX_X = 3;
const MATRIX_Y = 7;
const MATRIX_Z = 11;

export function mainAuthor(credit: ModelCredit): string {
  const main = credit.sections.find((section) => section.name === credit.name);
  return (main ?? credit.sections[0])?.author.trim() ?? "";
}

function mainTitle(credit: ModelCredit): string {
  const main = credit.sections.find((section) => section.name === credit.name);
  return (main ?? credit.sections[0])?.title.trim() ?? "";
}

function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(LEADING_COPY, "")
    .replace(PARENTHESIZED_NUMBER, " ")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word !== "");
}

function withoutVersionMarks(listed: ReadonlyArray<string>): string {
  let end = listed.length;
  while (end > 1) {
    const last = listed[end - 1] ?? "";
    const before = listed[end - 2] ?? "";
    if (VERSION_WORD.test(last)) {
      end--;
      continue;
    }
    if (/^\d{1,2}$/u.test(last) && /^(v|ver|vers|version|rev|revision)$/u.test(before)) {
      end -= 2;
      continue;
    }
    if (DATE_WORD.test(last)) {
      end--;
      continue;
    }
    break;
  }
  return listed.slice(0, Math.max(1, end)).join(" ");
}

function fileStem(name: string): string {
  return name.trim().toLowerCase().replace(EXTENSION, "");
}

export function moduleName(name: string): string {
  const stem = fileStem(name);
  const listed = words(stem);
  return listed.length === 0 ? stem : withoutVersionMarks(listed);
}

function moduleTitle(credit: ModelCredit): string | null {
  const listed = words(mainTitle(credit));
  const title = withoutVersionMarks(listed);
  if (GENERIC_TITLES.has(title) || listed.join(" ").length < 3) return null;
  return title;
}

function authoredParts(model: Placeable): Map<string, number> {
  const { count, partIndex, matrices } = model.partTransforms;
  const [sx, sy, sz] = model.frameShift;
  const parts = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const o = i * INSTANCE_MATRIX_FLOATS;
    const key = `${partIndex[i] ?? 0}@${Math.round((matrices[o + MATRIX_X] ?? 0) - sx)},${Math.round(
      (matrices[o + MATRIX_Y] ?? 0) - sy,
    )},${Math.round((matrices[o + MATRIX_Z] ?? 0) - sz)}`;
    parts.set(key, (parts.get(key) ?? 0) + 1);
  }
  return parts;
}

function sharedParts(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number {
  let shared = 0;
  for (const [key, n] of a) shared += Math.min(n, b.get(key) ?? 0);
  return shared;
}

function sameBuild(shared: number, earlier: Placeable, fresh: Placeable): boolean {
  const smaller = Math.min(earlier.partTransforms.count, fresh.partTransforms.count);
  return shared >= MIN_SHARED_PARTS && shared * 2 >= smaller;
}

export function nameMatch(earlier: ModelCredit, fresh: ModelCredit): ModuleMatch | null {
  if (earlier.name.trim().toLowerCase() === fresh.name.trim().toLowerCase()) {
    return mainAuthor(earlier) === mainAuthor(fresh) ? "same-file" : "same-name";
  }
  if (moduleName(earlier.name) === moduleName(fresh.name)) {
    return mainAuthor(earlier) === mainAuthor(fresh) ? "renamed" : "other-author";
  }
  const title = moduleTitle(fresh);
  return title !== null && moduleTitle(earlier) === title ? "same-title" : null;
}

function sameModule(a: ModelCredit, b: ModelCredit): boolean {
  return nameMatch(a, b) !== null;
}

export interface ModuleUpdate {
  readonly earlier: ReadonlyArray<string>;
  readonly earlierName: string;
  readonly match: ModuleMatch;
  readonly earlierAuthor: string;
}

interface Candidate {
  readonly model: Placeable;
  readonly credit: ModelCredit;
  readonly match: ModuleMatch;
  readonly shared: number;
  readonly order: number;
}

function better(a: Candidate, b: Candidate): boolean {
  const rank = MATCH_RANK[a.match] - MATCH_RANK[b.match];
  if (rank !== 0) return rank > 0;
  if (a.shared !== b.shared) return a.shared > b.shared;
  return a.order > b.order;
}

export function moduleUpdatedBy(
  fresh: Placeable,
  placedEarlier: ReadonlyArray<Placeable>,
  catalogOrder: (id: string) => number,
): ModuleUpdate | null {
  const credit = fresh.credit;
  if (credit === null) return null;
  const freshParts = authoredParts(fresh);
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  for (const model of placedEarlier) {
    if (model.id === fresh.id || model.credit === null || seen.has(model.id)) continue;
    seen.add(model.id);
    const shared = sharedParts(authoredParts(model), freshParts);
    const match =
      nameMatch(model.credit, credit) ?? (sameBuild(shared, model, fresh) ? "same-build" : null);
    if (match === null) continue;
    candidates.push({ model, credit: model.credit, match, shared, order: catalogOrder(model.id) });
  }
  let best: Candidate | null = null;
  for (const candidate of candidates) {
    if (best === null || better(candidate, best)) best = candidate;
  }
  if (best === null) return null;
  const chosen = best;
  const earlier = candidates
    .filter(
      (candidate) =>
        candidate === chosen ||
        (MATCH_RANK[candidate.match] >= MATCH_RANK["same-title"] &&
          mainAuthor(candidate.credit) === mainAuthor(chosen.credit) &&
          sameModule(candidate.credit, chosen.credit)),
    )
    .map((candidate) => candidate.model.id);
  return {
    earlier,
    earlierName: chosen.credit.name,
    match: chosen.match,
    earlierAuthor: mainAuthor(chosen.credit),
  };
}
