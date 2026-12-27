import { LABEL_AT, placementLabel, type PlacementKey } from "@brr/domain";
import { rankedRows, type CatalogRow, type RankedSources } from "../catalog/catalog-results.ts";
import {
  catalogItemOf,
  catalogKind,
  catalogView,
  type CatalogKind,
} from "../catalog/catalog-listing.ts";
import type { CatalogSearchView } from "../catalog/catalog-search.ts";
import { ENOUGH_MATCHES } from "../catalog/closest-matches.ts";
import type { LibraryPartHit, LibraryPartIndex } from "../catalog/library-part-index.ts";
import { libraryPartItem } from "../catalog/library-part-placer.ts";
import type { LibrarySearchView } from "../catalog/library-part-search.ts";
import { LibraryQuery } from "../catalog/library-query.ts";
import type { OmrSetHit } from "../catalog/omr-set-index.ts";
import type { OmrSetSearchView } from "../catalog/omr-set-search.ts";
import type { PaletteHit, PaletteIndex } from "../catalog/palette-index.ts";
import { excludesPaletteItem, paletteHits, workerHitsFor } from "../catalog/palette-results.ts";
import type { CatalogItemView } from "../catalog/placeable-catalog.ts";
import {
  phraseScore,
  qualityRank,
  searchWords,
  spaced,
  stem,
  textScore,
  withSizeForms,
  withStems,
  type MatchQuality,
  type MatchScores,
} from "../catalog/search-text.ts";
import type { AssemblyIndex, SetAssemblyView } from "../catalog/set-assemblies.ts";
import type { NamedGroup, PlacedCopy } from "../edit/editor.ts";
import { COMMANDS, isHotbarCommand, type CommandId, type CommandSpec } from "./editor-commands.ts";

interface PaletteCommandSpec extends CommandSpec {
  readonly id: Exclude<CommandId, "pick-slot">;
}

interface FindResult {
  readonly closest?: boolean;
}

export interface CommandResult extends FindResult {
  readonly kind: "command";
  readonly spec: PaletteCommandSpec;
  readonly enabled: boolean;
}

export interface ItemResult extends FindResult {
  readonly kind: "item";
  readonly item: CatalogItemView;
  readonly catalogKind: CatalogKind;
  readonly recent: boolean;
}

interface PartResult extends FindResult {
  readonly kind: "part";
  readonly hit: LibraryPartHit;
  readonly recent: boolean;
}

interface AssemblyResult extends FindResult {
  readonly kind: "assembly";
  readonly assembly: SetAssemblyView;
}

interface SetResult extends FindResult {
  readonly kind: "set";
  readonly set: OmrSetHit;
}

export interface PlacedResult extends FindResult {
  readonly kind: "placed";
  readonly named: boolean;
  readonly item: CatalogItemView;
  readonly catalogKind: CatalogKind;
  readonly key: PlacementKey;
  readonly label: string;
}

export interface GroupResult extends FindResult {
  readonly kind: "group";
  readonly id: number;
  readonly name: string;
  readonly pieces: number;
  readonly key: PlacementKey;
}

export type PaletteResult =
  | CommandResult
  | ItemResult
  | PartResult
  | AssemblyResult
  | SetResult
  | PlacedResult
  | GroupResult;

export interface PaletteSources {
  readonly understood: (query: LibraryQuery) => LibraryQuery;
  readonly closest: (
    query: LibraryQuery,
    listed: ReadonlyArray<CatalogRow>,
  ) => ReadonlyArray<CatalogRow>;
  readonly catalog: ReadonlyArray<CatalogItemView>;
  readonly index: PaletteIndex;
  readonly recent: ReadonlyArray<string>;
  readonly remote: CatalogSearchView;
  readonly rowOfPart: ReadonlyMap<string, string>;
  readonly library: Pick<LibrarySearchView, "query" | "hits" | "offered">;
  readonly libraryParts?: LibraryPartIndex | null;
  readonly assemblies: Pick<AssemblyIndex, "search">;
  readonly sets: Pick<OmrSetSearchView, "query" | "hits">;
  readonly enabled: (id: CommandId) => boolean;
  readonly placed: (
    items: ReadonlySet<string>,
    named: (name: string) => boolean,
  ) => ReadonlyArray<PlacedCopy>;
  readonly groups: (named: (name: string) => boolean) => ReadonlyArray<NamedGroup>;
}

const TITLE_START_SCORE = 110;
const TITLE_WORD_SCORE = 100;
const WORD_SCORE = 80;
const INSIDE_SCORE = 50;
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

type CommandMatch = "title" | "word" | "title-start" | "start" | "inside";

interface MatchedCommand {
  readonly kind: "command";
  readonly result: CommandResult;
  readonly match: CommandMatch;
  readonly score: number;
  readonly direct: boolean;
}

interface NamedCopy {
  readonly kind: "copy";
  readonly quality: MatchQuality;
  readonly result: PlacedResult;
}

interface MatchedGroup {
  readonly kind: "group";
  readonly quality: MatchQuality;
  readonly result: GroupResult;
}

type FindRow = CatalogRow | NamedCopy | MatchedGroup | MatchedCommand;
type RankedRow = Exclude<FindRow, MatchedCommand>;

interface ListedItem {
  readonly result: ItemResult;
  readonly copies: ReadonlyArray<PlacedResult>;
}

const COMMAND_ORDER: ReadonlyArray<CommandMatch> = [
  "title",
  "word",
  "title-start",
  "start",
  "inside",
];
const LISTED_ABOVE_COMMAND: Readonly<
  Record<CommandMatch, { readonly items: MatchQuality; readonly others: MatchQuality }>
> = {
  title: { items: "filed", others: "filed" },
  word: { items: "exact", others: "filed" },
  "title-start": { items: "exact", others: "exact" },
  start: { items: "prefix", others: "exact" },
  inside: { items: "prefix", others: "prefix" },
};
const NAME_WORD: MatchScores = { exact: 2, prefix: 1, longerNumber: 0 };

function commandMatch(
  words: ReadonlyArray<string>,
  spec: CommandSpec,
  enabled: boolean,
): CommandMatch {
  const typed = words.map(stem);
  const title = withStems(searchWords(spec.title));
  if (enabled && typed.every((word) => title.includes(word))) return "title";
  const all = [...title, ...withStems(searchWords(commandExtra(spec)))];
  if (typed.every((word) => all.includes(word))) return "word";
  const starts = (text: string) => {
    const searched = normalized(text);
    return words.every((word) => wordScore(word, "", searched) === WORD_SCORE);
  };
  if (enabled && starts(spec.title)) return "title-start";
  return starts(`${spec.title} ${commandExtra(spec)}`) ? "start" : "inside";
}

function matchedCommands(
  words: ReadonlyArray<string>,
  enabled: (id: CommandId) => boolean,
): ReadonlyArray<MatchedCommand> {
  return LISTED.flatMap((spec): MatchedCommand[] => {
    const score = matchScore(words, spec.title, commandExtra(spec));
    if (score === 0) return [];
    const result = { kind: "command", spec, enabled: enabled(spec.id) } as const;
    const match = commandMatch(words, spec, result.enabled);
    const direct = matchScore(words, spec.title, spec.keywords ?? "") > 0;
    return [{ kind: "command", result, match, score, direct }];
  }).toSorted(
    (a, b) =>
      COMMAND_ORDER.indexOf(a.match) - COMMAND_ORDER.indexOf(b.match) ||
      Number(b.result.enabled) - Number(a.result.enabled) ||
      b.score - a.score ||
      Number(b.direct) - Number(a.direct) ||
      a.result.spec.title.length - b.result.spec.title.length,
  );
}

function insertedAfter(
  rows: ReadonlyArray<FindRow>,
  added: FindRow,
  comesFirst: (row: RankedRow) => boolean,
): ReadonlyArray<FindRow> {
  const at = rows.findIndex((row) => row.kind !== "command" && !comesFirst(row));
  return at < 0 ? [...rows, added] : rows.toSpliced(at, 0, added);
}

function withCommand(
  rows: ReadonlyArray<FindRow>,
  command: MatchedCommand,
): ReadonlyArray<FindRow> {
  const { items, others } = LISTED_ABOVE_COMMAND[command.match];
  return insertedAfter(
    rows,
    command,
    (row) => qualityRank(row.quality) >= qualityRank(row.kind === "item" ? items : others),
  );
}

function nameQuality(query: LibraryQuery, name: string): MatchQuality | null {
  if (!query.includesAnything) return null;
  const words = searchWords(name);
  const typed = spaced(words);
  const stemmed = spaced(withStems(withSizeForms(words)));
  let quality: MatchQuality = "filed";
  for (const term of query.terms) {
    const score =
      term.kind === "phrase"
        ? phraseScore(typed, term.words, NAME_WORD) / term.words.length
        : textScore(stemmed, term.kind === "word" ? term.word : term.number, NAME_WORD);
    if (term.negated ? score > 0 : score === 0) return null;
    if (!term.negated && score < NAME_WORD.exact) quality = "named-prefix";
  }
  return quality;
}

function matchedGroups(
  query: LibraryQuery,
  { groups }: PaletteSources,
): ReadonlyArray<MatchedGroup> {
  return groups((name) => nameQuality(query, name) !== null).flatMap((group): MatchedGroup[] => {
    const quality = nameQuality(query, group.name);
    return quality === null
      ? []
      : [{ kind: "group", quality, result: { kind: "group", ...group } }];
  });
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
    named: copy.name !== null,
    item,
    catalogKind: catalogKind(item),
    key: copy.key,
    label: placementLabel(LABEL_AT, copy.name ?? item.label, copy.x, copy.z),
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

function listedItems(results: ReadonlyArray<PaletteResult>): ReadonlySet<string> {
  return new Set(results.flatMap((result) => (result.kind === "item" ? [result.item.id] : [])));
}

function serverItems(
  query: LibraryQuery,
  { remote, catalog, index, recent, libraryParts }: PaletteSources,
  listed: ReadonlyArray<PaletteResult>,
): ReadonlyArray<ItemResult> {
  const workerHits = workerHitsFor(query, remote);
  if (workerHits === null || workerHits.length === 0) return [];
  const shown = listedItems(listed);
  const byId = new Map(catalog.map((item) => [item.id, item]));
  return workerHits.flatMap((hit): ItemResult[] => {
    const item = byId.get(hit.id);
    if (
      item === undefined ||
      shown.has(item.id) ||
      !index.admits(item.id, query) ||
      excludesPaletteItem(item, query, libraryParts)
    )
      return [];
    return [itemResult(item, recent.includes(catalogItemOf(item)))];
  });
}

function partHits(query: LibraryQuery, { library }: PaletteSources): ReadonlyArray<LibraryPartHit> {
  return library.query === query.text ? library.hits.slice(0, PART_RESULT_LIMIT) : [];
}

function partItems(parts: ReadonlyArray<LibraryPartHit>): ReadonlyMap<string, string> {
  return new Map(
    parts.flatMap(({ part, colors }) =>
      colors.map((color) => [libraryPartItem(part.id, color.code), part.id] as const),
    ),
  );
}

interface PlacedMatches {
  readonly named: ReadonlyArray<NamedCopy>;
  readonly ofItem: ReadonlyMap<string, ReadonlyArray<PlacedResult>>;
}

function placedMatches(
  typed: LibraryQuery,
  { catalog, placed }: PaletteSources,
  hits: ReadonlyArray<PaletteHit>,
): PlacedMatches {
  const matched = new Map(
    hits.flatMap((hit) => hit.items.map((item) => [catalogItemOf(item), item] as const)),
  );
  const views = new Map(catalog.map((view) => [view.id, view]));
  const matching = catalog.filter((view) => matched.has(catalogItemOf(view)));
  const named: NamedCopy[] = [];
  const ofItem = new Map<string, PlacedResult[]>();
  const copies = placed(
    new Set(matching.map((view) => view.id)),
    (name) => nameQuality(typed, name) !== null,
  );
  for (const copy of copies) {
    const view = views.get(copy.item);
    if (view === undefined) continue;
    const item = catalogItemOf(view);
    const result = placedResult(matched.get(item) ?? catalogView(catalog, item) ?? view, copy);
    const quality = copy.name === null ? null : nameQuality(typed, copy.name);
    if (quality !== null) named.push({ kind: "copy", quality, result });
    else ofItem.set(item, [...(ofItem.get(item) ?? []), result]);
  }
  return { named, ofItem };
}

const NOTHING_PLACED: PlacedMatches = { named: [], ofItem: new Map() };

function itemResults(
  rows: ReadonlyArray<CatalogRow & { readonly kind: "item" }>,
  { index, recent }: PaletteSources,
  { ofItem }: PlacedMatches,
): ReadonlyArray<PaletteResult> {
  const variants = rows.map(({ row }) => {
    const narrowed = row.items.length < row.entry.items.length;
    return itemsInHitOrder(index, row.items, narrowed);
  });
  const items = [
    ...variants.flatMap(([first]) => first ?? []),
    ...variants.flatMap(([, ...others]) => others),
  ];
  const listed = items.map((item): ListedItem => ({
    result: itemResult(item, recent.includes(catalogItemOf(item))),
    copies: ofItem.get(catalogItemOf(item)) ?? [],
  }));
  return listed
    .toSorted((a, b) => Number(b.result.recent) - Number(a.result.recent))
    .flatMap(({ result, copies }) => [result, ...copies]);
}

function partResult(
  hit: LibraryPartHit,
  { recent }: PaletteSources,
  { ofItem }: PlacedMatches,
): ReadonlyArray<PaletteResult> {
  const items = hit.colors.map((color) => libraryPartItem(hit.part.id, color.code));
  return [
    { kind: "part", hit, recent: items.some((item) => recent.includes(item)) },
    ...items.flatMap((item) => ofItem.get(item) ?? []),
  ];
}

function sameQualityItems(
  rows: ReadonlyArray<FindRow>,
  from: number,
): ReadonlyArray<CatalogRow & { readonly kind: "item" }> {
  const run: Array<CatalogRow & { readonly kind: "item" }> = [];
  for (const row of rows.slice(from)) {
    if (row.kind !== "item" || row.quality !== (run[0]?.quality ?? row.quality)) break;
    run.push(row);
  }
  return run;
}

function resultsOf(
  rows: ReadonlyArray<FindRow>,
  sources: PaletteSources,
  placed: PlacedMatches,
): ReadonlyArray<PaletteResult> {
  const results: PaletteResult[] = [];
  for (let at = 0; at < rows.length; at++) {
    const row = rows[at];
    if (row === undefined) break;
    switch (row.kind) {
      case "item": {
        const run = sameQualityItems(rows, at);
        results.push(...itemResults(run, sources, placed));
        at += run.length - 1;
        break;
      }
      case "part":
        results.push(...partResult(row.hit, sources, placed));
        break;
      case "assembly":
        results.push({ kind: "assembly", assembly: row.assembly });
        break;
      case "set":
        results.push({ kind: "set", set: row.set });
        break;
      case "copy":
      case "group":
      case "command":
        results.push(row.result);
        break;
      case "unplaceable":
        break;
      default: {
        const unhandled: never = row;
        throw new Error(`unhandled find row ${String(unhandled)}`);
      }
    }
  }
  return results;
}

export function itemsNotListedAsParts(
  index: PaletteIndex,
  hits: ReadonlyArray<PaletteHit>,
  parts: ReadonlyArray<LibraryPartHit>,
): RankedSources["items"] {
  const listedAsParts = partItems(parts);
  return hits.flatMap(({ entry, items: matched, quality }) => {
    const items = matched.filter((item) => !listedAsParts.has(catalogItemOf(item)));
    if (items.length === 0) return [];
    const chosen = index.defaultItem(items, null);
    return [{ row: { entry, items, chosen, preview: chosen, trackBrush: null }, quality }];
  });
}

function libraryRows(
  query: LibraryQuery,
  { index, assemblies, sets }: PaletteSources,
  hits: ReadonlyArray<PaletteHit>,
  parts: ReadonlyArray<LibraryPartHit>,
): ReadonlyArray<CatalogRow> {
  return rankedRows({
    items: itemsNotListedAsParts(index, hits, parts),
    parts,
    assemblies: assemblies.search(query),
    sets: sets.query === query.text ? sets.hits : [],
    unplaceable: [],
  });
}

function commandWords(query: string): ReadonlyArray<string> {
  return normalized(query)
    .split(/\s+/u)
    .filter((word) => word !== "");
}

export function namesCommand(query: string): boolean {
  const words = commandWords(query);
  return (
    words.length > 0 && matchedCommands(words, () => true).some(({ match }) => match !== "inside")
  );
}

function closestResults(
  query: LibraryQuery,
  sources: PaletteSources,
  rows: ReadonlyArray<CatalogRow>,
  listed: ReadonlyArray<PaletteResult>,
): ReadonlyArray<PaletteResult> {
  if (rows.length >= ENOUGH_MATCHES) return [];
  const shown = listedItems(listed);
  const closest = sources.closest(query, rows);
  return resultsOf(closest, sources, NOTHING_PLACED)
    .filter((result) => result.kind !== "item" || !shown.has(result.item.id))
    .map((result) => ({ ...result, closest: true }));
}

export function searchPalette(
  query: string,
  sources: PaletteSources,
): ReadonlyArray<PaletteResult> {
  const words = commandWords(query);
  if (words.length === 0) return browse(sources);
  const typed = LibraryQuery.parse(query);
  const parsed = sources.understood(typed);
  const { library, rowOfPart, index } = sources;
  const hits = paletteHits(index, parsed, {
    entryOfPart: rowOfPart,
    hits: library.query === parsed.text ? library.offered : [],
    parts: sources.libraryParts ?? null,
  });
  const placed = placedMatches(typed, sources, hits);
  const listed = libraryRows(parsed, sources, hits, partHits(parsed, sources));
  let rows: ReadonlyArray<FindRow> = listed;
  for (const copy of placed.named) {
    rows = insertedAfter(rows, copy, (row) =>
      row.kind === "copy"
        ? qualityRank(row.quality) >= qualityRank(copy.quality)
        : qualityRank(row.quality) > qualityRank(copy.quality),
    );
  }
  for (const group of matchedGroups(typed, sources)) {
    rows = insertedAfter(rows, group, (row) =>
      row.kind === "copy" || row.kind === "group"
        ? qualityRank(row.quality) >= qualityRank(group.quality)
        : qualityRank(row.quality) > qualityRank(group.quality),
    );
  }
  for (const command of matchedCommands(words, sources.enabled)) rows = withCommand(rows, command);
  const matched = resultsOf(rows, sources, placed);
  const results = [...matched, ...serverItems(parsed, sources, matched)];
  return [...results, ...closestResults(parsed, sources, listed, results)].slice(0, RESULT_LIMIT);
}
