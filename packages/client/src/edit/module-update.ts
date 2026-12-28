import type { PartAsset } from "@brr/catalog";
import { SIXTEENTHS_PER_LDU } from "@brr/math";
import { INSTANCE_MATRIX_FLOATS } from "@brr/render";
import { ownPartFile } from "../bom/part-labels.ts";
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
const DATE_STAMP = /^\d{8}$/u;
const YEAR = /^(19|20)\d{2}$/u;
const MONTH_OR_DAY = /^\d{1,2}$/u;
const PARENTHESIZED_NUMBER = /\(\s*\d+\s*\)/gu;
const LEADING_COPY = /^(copy of|copia de|copie de)\s+/u;
const GENERIC_TITLES: ReadonlySet<string> = new Set([
  "untitled",
  "unnamed",
  "model",
  "ldraw model",
  "untitled model",
  "main model",
  "exported from leo cad",
  "exported from leocad",
  "exported from studio",
]);
const GENERIC_NAMES: ReadonlySet<string> = new Set([
  "untitled",
  "unnamed",
  "model",
  "main",
  "new",
  "ldraw",
  "export",
  "exported",
  "mainsave",
]);
const WRAPPER_SECTION = /^brr-frame-(?<tag>[0-9a-f]+)-.+\.ldr$/u;
const WRAPPER_TITLE = /^(?<source>.+), (?<x>\S+) (?<y>\S+) (?<z>\S+) LDU from its own origin$/u;
const MIN_SHARED_PARTS = 3;
const MATRIX_X = 3;
const MATRIX_Y = 7;
const MATRIX_Z = 11;

interface ModuleIdentity {
  readonly name: string;
  readonly title: string;
  readonly author: string;
  readonly shift: readonly [number, number, number];
}

const NO_SHIFT: readonly [number, number, number] = [0, 0, 0];

function wrapperOf(section: ModelCredit["sections"][number] | undefined) {
  return section !== undefined && WRAPPER_SECTION.test(section.name)
    ? WRAPPER_TITLE.exec(section.title.trim())?.groups
    : undefined;
}

function moduleIdentity(credit: ModelCredit): ModuleIdentity {
  let depth = 0;
  let source = credit.name;
  const shift: [number, number, number] = [0, 0, 0];
  for (let wrapped = wrapperOf(credit.sections[depth]); wrapped !== undefined;) {
    source = wrapped["source"] ?? source;
    shift[0] += Number(wrapped["x"]);
    shift[1] += Number(wrapped["y"]);
    shift[2] += Number(wrapped["z"]);
    depth++;
    wrapped = wrapperOf(credit.sections[depth]);
  }
  if (depth > 0) {
    const inner = credit.sections[depth];
    return {
      name: source,
      title: inner?.title.trim() ?? "",
      author: inner?.author.trim() ?? "",
      shift,
    };
  }
  const main =
    credit.sections.find((section) => section.name === credit.name) ?? credit.sections[0];
  return {
    name: credit.name,
    title: main?.title.trim() ?? "",
    author: main?.author.trim() ?? "",
    shift: NO_SHIFT,
  };
}

export function frameSourceTag(credit: ModelCredit | null): string | null {
  let tag: string | null = null;
  for (const section of credit?.sections ?? []) {
    if (wrapperOf(section) === undefined) break;
    tag = WRAPPER_SECTION.exec(section.name)?.groups?.["tag"] ?? tag;
  }
  return tag;
}

export function frameOffsetSixteenths(credit: ModelCredit | null): Int32Array | null {
  if (credit === null) return null;
  const { shift } = moduleIdentity(credit);
  if (shift === NO_SHIFT) return null;
  const sixteenths = shift.map((axis) => axis * SIXTEENTHS_PER_LDU);
  return sixteenths.every(Number.isInteger) ? Int32Array.from(sixteenths) : null;
}

function generic(name: string): boolean {
  return GENERIC_NAMES.has(moduleName(name));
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
    if (DATE_STAMP.test(last)) {
      end--;
      continue;
    }
    if (MONTH_OR_DAY.test(last)) {
      const day = MONTH_OR_DAY.test(listed[end - 2] ?? "") ? 2 : 1;
      if (end - day > 1 && YEAR.test(listed[end - day - 1] ?? "")) {
        end -= day + 1;
        continue;
      }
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

function moduleTitle(title: string): string | null {
  const listed = words(fileStem(title));
  const named = withoutVersionMarks(listed);
  if (GENERIC_TITLES.has(named) || listed.join(" ").length < 3) return null;
  return named;
}

function authoredParts(
  model: Placeable,
  colored = false,
  ownParts: ReadonlyArray<PartAsset> = [],
): Map<string, number> {
  const { count, partIndex, matrices } = model.partTransforms;
  const { colorIndex } = model.parts;
  const [vx, vy, vz] = model.credit === null ? NO_SHIFT : moduleIdentity(model.credit).shift;
  const [sx, sy, sz] = [
    model.frameShift[0] + vx,
    model.frameShift[1] + vy,
    model.frameShift[2] + vz,
  ];
  const parts = new Map<string, number>();
  for (let i = 0; i < count; i++) {
    const o = i * INSTANCE_MATRIX_FLOATS;
    const color = colored ? `:${colorIndex[i] ?? 0}` : "";
    const index = partIndex[i] ?? 0;
    const part = ownPartFile(ownParts[index]?.id ?? "") ?? index;
    const key = `${part}${color}@${Math.round((matrices[o + MATRIX_X] ?? 0) - sx)},${Math.round(
      (matrices[o + MATRIX_Y] ?? 0) - sy,
    )},${Math.round((matrices[o + MATRIX_Z] ?? 0) - sz)}`;
    parts.set(key, (parts.get(key) ?? 0) + 1);
  }
  return parts;
}

function keepsEveryPart(earlier: Placeable, fresh: Placeable): boolean {
  const colored = authoredParts(earlier, true);
  return sharedParts(colored, authoredParts(fresh, true)) === earlier.partTransforms.count;
}

function mayBeOneAuthor(earlier: ModuleIdentity, fresh: ModuleIdentity): boolean {
  return earlier.author === "" || fresh.author === "" || earlier.author === fresh.author;
}

function sharedParts(a: ReadonlyMap<string, number>, b: ReadonlyMap<string, number>): number {
  let shared = 0;
  for (const [key, n] of a) shared += Math.min(n, b.get(key) ?? 0);
  return shared;
}

function buildMatch(
  earlier: Placeable,
  fresh: Placeable,
  from: ModuleIdentity,
  to: ModuleIdentity,
): ModuleMatch | null {
  return mayBeOneAuthor(from, to) && keepsEveryPart(earlier, fresh) ? "same-build" : null;
}

function sameBuild(shared: number, earlier: Placeable, fresh: Placeable): boolean {
  const larger = Math.max(earlier.partTransforms.count, fresh.partTransforms.count);
  return shared >= MIN_SHARED_PARTS && shared * 2 >= larger;
}

function fileMatch(earlier: ModuleIdentity, fresh: ModuleIdentity): ModuleMatch | null {
  const sameFile = earlier.name.trim().toLowerCase() === fresh.name.trim().toLowerCase();
  const sameAuthor = earlier.author === fresh.author;
  if (sameFile && sameAuthor) return "same-file";
  if (generic(fresh.name)) return null;
  if (sameFile) return "same-name";
  if (moduleName(earlier.name) === moduleName(fresh.name)) {
    return sameAuthor ? "renamed" : "other-author";
  }
  return null;
}

function titleMatch(earlier: ModuleIdentity, fresh: ModuleIdentity): ModuleMatch | null {
  const title = moduleTitle(fresh.title);
  return title !== null && moduleTitle(earlier.title) === title ? "same-title" : null;
}

export function ownTitle(credit: ModelCredit): string | null {
  const { title } = moduleIdentity(credit);
  return moduleTitle(title) === null ? null : title;
}

export function sameEarlierModule(a: ModelCredit, b: ModelCredit): boolean {
  const one = moduleIdentity(a);
  const two = moduleIdentity(b);
  if (one.author !== two.author) return false;
  if (one.name.trim().toLowerCase() === two.name.trim().toLowerCase()) return true;
  return !generic(one.name) && moduleName(one.name) === moduleName(two.name);
}

export function sameAsFile(earlier: ModelCredit, fresh: ModelCredit): boolean {
  return fileMatch(moduleIdentity(earlier), moduleIdentity(fresh)) === "same-file";
}

function namedAs(earlier: ModuleIdentity, fresh: ModuleIdentity): ModuleMatch | null {
  return fileMatch(earlier, fresh) ?? titleMatch(earlier, fresh);
}

export function sameBuildAs(
  earlier: Placeable,
  fresh: Placeable,
  parts: ReadonlyArray<PartAsset>,
): boolean {
  const named =
    earlier.credit !== null &&
    fresh.credit !== null &&
    namedAs(moduleIdentity(earlier.credit), moduleIdentity(fresh.credit)) !== null;
  const ownParts = named ? parts : [];
  const shared = sharedParts(
    authoredParts(earlier, false, ownParts),
    authoredParts(fresh, false, ownParts),
  );
  return sameBuild(shared, earlier, fresh);
}

export interface ModuleUpdate {
  readonly earlier: ReadonlyArray<string>;
  readonly declined: ReadonlyArray<string>;
  readonly earlierCredit: ModelCredit;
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
  parts: ReadonlyArray<PartAsset>,
): ModuleUpdate | null {
  const credit = fresh.credit;
  if (credit === null) return null;
  const freshIdentity = moduleIdentity(credit);
  let freshParts: Map<string, number> | null = null;
  let freshFiles: Map<string, number> | null = null;
  const candidates: Candidate[] = [];
  const seen = new Set<string>();
  for (const model of placedEarlier) {
    if (model.id === fresh.id || model.credit === null || seen.has(model.id)) continue;
    seen.add(model.id);
    const identity = moduleIdentity(model.credit);
    const named = namedAs(identity, freshIdentity);
    const shared =
      named === null
        ? sharedParts(authoredParts(model), (freshParts ??= authoredParts(fresh)))
        : sharedParts(
            authoredParts(model, false, parts),
            (freshFiles ??= authoredParts(fresh, false, parts)),
          );
    const match =
      named === "same-file"
        ? named
        : sameBuild(shared, model, fresh)
          ? (named ?? buildMatch(model, fresh, identity, freshIdentity))
          : null;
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
      (candidate) => candidate === chosen || sameEarlierModule(candidate.credit, chosen.credit),
    )
    .map((candidate) => candidate.model.id);
  const identity = moduleIdentity(chosen.credit);
  return {
    earlier,
    declined: [...seen].filter((id) => !earlier.includes(id)),
    earlierCredit: chosen.credit,
    earlierName: identity.name,
    match: chosen.match,
    earlierAuthor: identity.author,
  };
}
