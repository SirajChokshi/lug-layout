import { LABEL_AT, placementLabel, type PlacementKey } from "@brr/domain";
import {
  catalogItemOf,
  catalogKind,
  catalogView,
  type CatalogKind,
} from "../catalog/catalog-listing.ts";
import type { CatalogSearchView } from "../catalog/catalog-search.ts";
import type { LibraryPartHit } from "../catalog/library-part-index.ts";
import { libraryPartItem } from "../catalog/library-part-placer.ts";
import type { LibrarySearchView } from "../catalog/library-part-search.ts";
import { LibraryQuery } from "../catalog/library-query.ts";
import type { PaletteIndex } from "../catalog/palette-index.ts";
import { workerHitsFor } from "../catalog/palette-results.ts";
import type { CatalogItemView } from "../catalog/placeable-catalog.ts";
import type { PlacedCopy } from "../edit/editor.ts";
import { COMMANDS, isHotbarCommand, type CommandId, type CommandSpec } from "./editor-commands.ts";

export interface PaletteCommandSpec extends CommandSpec {
  readonly id: Exclude<CommandId, "pick-slot">;
}

export interface CommandResult {
  readonly kind: "command";
  readonly spec: PaletteCommandSpec;
  readonly enabled: boolean;
}

export interface ItemResult {
  readonly kind: "item";
  readonly item: CatalogItemView;
  readonly catalogKind: CatalogKind;
  readonly recent: boolean;
}

export interface PartResult {
  readonly kind: "part";
  readonly hit: LibraryPartHit;
  readonly recent: boolean;
}

export interface PlacedResult {
  readonly kind: "placed";
  readonly item: CatalogItemView;
  readonly catalogKind: CatalogKind;
  readonly key: PlacementKey;
  readonly label: string;
}

export type PaletteResult = CommandResult | ItemResult | PartResult | PlacedResult;

export interface PaletteSources {
  readonly catalog: ReadonlyArray<CatalogItemView>;
  readonly index: PaletteIndex;
  readonly recent: ReadonlyArray<string>;
  readonly remote: CatalogSearchView;
  readonly library: Pick<LibrarySearchView, "query" | "hits">;
  readonly enabled: (id: CommandId) => boolean;
  readonly placed: (items: ReadonlySet<string>) => ReadonlyArray<PlacedCopy>;
}

const TITLE_START_SCORE = 110;
const TITLE_WORD_SCORE = 100;
const WORD_SCORE = 80;
const INSIDE_SCORE = 50;
const RECENT_BONUS = 20;
const DISABLED_PENALTY = 30;
const OTHER_COLOR_PENALTY = 5;
const RESULT_LIMIT = 60;
const PART_RESULT_LIMIT = 30;
const LISTED = COMMANDS.filter((spec): spec is PaletteCommandSpec => !isHotbarCommand(spec.id));
const DIMENSION = /(\d)\s*[x×]\s*(\d)/gu;
const ALPHANUMERIC = /[\p{L}\p{N}]/u;

function normalized(text: string): string {
  return text.toLowerCase().replaceAll("_", " ").replace(DIMENSION, "$1x$2");
}

function startsWord(text: string, at: number): boolean {
  return at === 0 || !ALPHANUMERIC.test(text.charAt(at - 1));
}

function wordScore(word: string, title: string, haystack: string): number {
  if (title.startsWith(word)) return TITLE_START_SCORE;
  let best = 0;
  for (let at = haystack.indexOf(word); at >= 0; at = haystack.indexOf(word, at + 1)) {
    const inTitle = at < title.length;
    const score = startsWord(haystack, at)
      ? inTitle
        ? TITLE_WORD_SCORE
        : WORD_SCORE
      : INSIDE_SCORE;
    best = Math.max(best, score);
  }
  return best;
}

function matchScore(words: ReadonlyArray<string>, title: string, extra: string): number {
  const normalTitle = normalized(title);
  const haystack = `${normalTitle} ${normalized(extra)}`;
  let total = 0;
  for (const word of words) {
    const score = wordScore(word, normalTitle, haystack);
    if (score === 0) return 0;
    total += score;
  }
  return total;
}

function commandExtra(spec: CommandSpec): string {
  return `${spec.group} ${spec.keywords ?? ""}`;
}

interface Matched {
  readonly item: CatalogItemView;
  readonly score: number;
  readonly fuzzy: boolean;
}

interface Scored {
  readonly result: PaletteResult;
  readonly score: number;
  readonly order: number;
  readonly fuzzy: boolean;
}

function titleLength(scored: Scored): number {
  return scored.result.kind === "command"
    ? scored.result.spec.title.length
    : Number.MAX_SAFE_INTEGER;
}

function byScore(a: Scored, b: Scored): number {
  return b.score - a.score || titleLength(a) - titleLength(b) || a.order - b.order;
}

function itemsInHitOrder(
  index: PaletteIndex,
  items: ReadonlyArray<CatalogItemView>,
  narrowed: boolean,
): ReadonlyArray<CatalogItemView> {
  const preferred = narrowed ? items[0] : index.defaultItem(items, null);
  return preferred ? [preferred, ...items.filter((item) => item !== preferred)] : items;
}

function itemResult(item: CatalogItemView, recent: boolean): ItemResult {
  return { kind: "item", item, catalogKind: catalogKind(item), recent };
}

function placedResult(item: CatalogItemView, copy: PlacedCopy): PlacedResult {
  return {
    kind: "placed",
    item,
    catalogKind: catalogKind(item),
    key: copy.key,
    label: placementLabel(LABEL_AT, item.label, copy.x, copy.z),
  };
}

function browse(sources: PaletteSources): ReadonlyArray<PaletteResult> {
  const recent = sources.recent.flatMap((id): ItemResult[] => {
    const item = catalogView(sources.catalog, id);
    return item ? [itemResult(item, true)] : [];
  });
  const commands = LISTED.map((spec): CommandResult => ({
    kind: "command",
    spec,
    enabled: sources.enabled(spec.id),
  }));
  return [
    ...recent,
    ...commands.filter((command) => command.enabled),
    ...commands.filter((command) => !command.enabled),
  ];
}

function serverItems(
  query: LibraryQuery,
  { remote, catalog, index, recent }: PaletteSources,
  listed: ReadonlyArray<PaletteResult>,
): ReadonlyArray<ItemResult> {
  const workerHits = workerHitsFor(query, remote);
  if (workerHits === null || workerHits.length === 0) return [];
  const shown = new Set(
    listed.flatMap((result) => (result.kind === "item" ? [result.item.id] : [])),
  );
  const byId = new Map(catalog.map((item) => [item.id, item]));
  return workerHits.flatMap((hit): ItemResult[] => {
    const item = byId.get(hit.id);
    if (item === undefined || shown.has(item.id) || !index.admits(item.id, query)) return [];
    return [itemResult(item, recent.includes(catalogItemOf(item)))];
  });
}

export function searchPalette(
  query: string,
  sources: PaletteSources,
): ReadonlyArray<PaletteResult> {
  const words = normalized(query)
    .split(/\s+/u)
    .filter((word) => word !== "");
  if (words.length === 0) return browse(sources);
  const scored: Scored[] = [];
  for (const spec of LISTED) {
    const score = matchScore(words, spec.title, commandExtra(spec));
    if (score === 0) continue;
    const enabled = sources.enabled(spec.id);
    scored.push({
      result: { kind: "command", spec, enabled },
      score: enabled ? score : score - DISABLED_PENALTY,
      order: scored.length,
      fuzzy: false,
    });
  }
  const parsed = LibraryQuery.parse(query);
  const parts = partResults(parsed, sources);
  const partOf = new Map(
    parts.flatMap(({ hit }) =>
      hit.colors.map((color) => [libraryPartItem(hit.part.id, color.code), hit.part.id] as const),
    ),
  );
  const matched = new Map<string, Matched>();
  for (const hit of sources.index.search(parsed, "all")) {
    const narrowed = hit.items.length < hit.entry.items.length;
    itemsInHitOrder(sources.index, hit.items, narrowed).forEach((item, variant) => {
      const recent = sources.recent.includes(catalogItemOf(item));
      const score = variant === 0 ? hit.score : hit.score - OTHER_COLOR_PENALTY;
      const fuzzy = hit.quality === "fuzzy";
      matched.set(catalogItemOf(item), { item, score, fuzzy });
      if (partOf.has(catalogItemOf(item))) return;
      scored.push({
        result: itemResult(item, recent),
        score: recent ? score + RECENT_BONUS : score,
        order: scored.length,
        fuzzy,
      });
    });
  }
  const standingFor = new Map(
    sources.catalog.flatMap((view) => {
      const item = catalogItemOf(view);
      return matched.has(item) ? [[view.id, item] as const] : [];
    }),
  );
  const copiesOfPart = new Map<string, PlacedResult[]>();
  for (const copy of sources.placed(new Set(standingFor.keys()))) {
    const item = standingFor.get(copy.item) ?? "";
    const match = matched.get(item);
    if (!match) continue;
    const part = partOf.get(item);
    const placed = placedResult(match.item, copy);
    if (part !== undefined) {
      copiesOfPart.set(part, [...(copiesOfPart.get(part) ?? []), placed]);
      continue;
    }
    scored.push({ result: placed, score: match.score, order: scored.length, fuzzy: match.fuzzy });
  }
  const sorted = scored.toSorted(byScore);
  const strong = sorted.filter((entry) => !entry.fuzzy).map((entry) => entry.result);
  const fuzzy = sorted.filter((entry) => entry.fuzzy).map((entry) => entry.result);
  const partRows = parts.flatMap((row) => [row, ...(copiesOfPart.get(row.hit.part.id) ?? [])]);
  const ranked = [...strong, ...partRows, ...fuzzy];
  return [...ranked, ...serverItems(parsed, sources, ranked)].slice(0, RESULT_LIMIT);
}

function partResults(
  query: LibraryQuery,
  { library, recent }: PaletteSources,
): ReadonlyArray<PartResult> {
  if (library.query !== query.text) return [];
  return library.hits.slice(0, PART_RESULT_LIMIT).map((hit) => ({
    kind: "part",
    hit,
    recent: hit.colors.some((color) => recent.includes(libraryPartItem(hit.part.id, color.code))),
  }));
}
