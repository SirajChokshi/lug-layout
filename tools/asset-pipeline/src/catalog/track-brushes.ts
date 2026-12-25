import {
  NamedTrackSystem,
  rebrickableThemeBrushId,
  type LibraryMoves,
  type Palette,
  type PaletteTrackBrush,
  type PaletteTrackBrushColor,
  type PaletteTrackBrushSystem,
  type PieceKind,
  type ProducedColors,
  type TrackBrush,
  type TrackPiece,
} from "@brr/schema/bundle";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import * as v from "valibot";
import { ldconfigColors } from "../ldraw/ldconfig-colors.ts";
import {
  REBRICKABLE_EXPORT,
  comparableColorName,
  producedColors,
  rebrickablePartNumber,
  verifiedText,
  type ProducedColorInputs,
  type RebrickableExportFile,
} from "./produced-colors.ts";
import { SET_EXPORT, csvRecords, themePath, themeTable } from "./rebrickable-sets.ts";

const INVENTORY_EXPORT = {
  inventories: {
    file: "inventories.csv.gz",
    sha256: "7f8aa66dbc6197faed3ec5886c34431a99a99cd98b054583dd63e3d7f27e4ad1",
  },
  inventoryParts: {
    file: "inventory_parts.csv.gz",
    sha256: "0a3a96a017d0202027a0750baeb401e49b0c3ae20cb18c1137945aaf36fddb25",
  },
} as const satisfies Record<string, RebrickableExportFile>;

const BRUSH_EXPORT_FILES: ReadonlyArray<RebrickableExportFile> = [
  SET_EXPORT.themes,
  SET_EXPORT.sets,
  INVENTORY_EXPORT.inventories,
  INVENTORY_EXPORT.inventoryParts,
  REBRICKABLE_EXPORT.elements,
  REBRICKABLE_EXPORT.colors,
];

const SHORTCUT_RULE =
  "an LDraw Shortcut part Rebrickable lists no set for counts as held by the sets one of whose inventories holds a whole copy of it, its components counted by their own Rebrickable numbers and non-spare quantities after every shortcut whose components strictly include its own has claimed its copies there, and as produced in the colours those sets hold all its main-colour components in";
const CONFLICT_RULE =
  "a system the sets of more than one brush hold goes to the brush with the most sets holding it, and a tie for the most stops the derivation";

export function trackBrushSource(): string {
  const files = BRUSH_EXPORT_FILES.map(({ file, sha256 }) => `${file} sha256 ${sha256}`).join(", ");
  return `Rebrickable database export (${files}), docs/verified-facts.md S13; a brush's systems are the track catalog systems whose pieces the sets of its theme (and the theme's descendants) hold, ${CONFLICT_RULE}, and its colours are the ones its straight was produced in, a colour counting only when its Rebrickable id and name equal an LDConfig code and name; ${SHORTCUT_RULE}`;
}

export interface ShortcutColor {
  readonly ldraw: number;
  readonly sets: number;
  readonly parts: ReadonlyArray<string>;
}

export function shortcutProducedColors(
  piece: BrushPiece,
  inputs: Pick<
    TrackBrushInputs,
    "inventoriesCsv" | "inventoryPartsCsv" | "colorsCsv" | "ldrawColors" | "elementsCsv"
  >,
  others: ReadonlyArray<BrushPiece>,
): ReadonlyArray<ShortcutColor> {
  const inventories = inventorySets(inputs.inventoriesCsv);
  const pieces = [piece, ...others.filter((other) => other.id !== piece.id)];
  const { needed, holdingPiece } = pieceHoldings(pieces, inputs.inventoryPartsCsv, inventories);
  const sets = holdingPiece.get(piece.id) ?? new Set<string>();
  const colors = inventoryColors(inputs.inventoryPartsCsv, inventories, needed);
  const main = (piece.components ?? []).filter((part) => part.color === MAIN_COLOUR);
  const mainParts = [
    ...new Set(main.map((part) => rebrickablePartNumber(part.ldraw, part.datText))),
  ];
  return shortcutColors(piece, sets, colors, inputs).map(({ ldraw }) => ({
    ldraw,
    sets: [...sets].filter((set) =>
      mainParts.every((part) => colors.get(part)?.get(set)?.has(ldraw) ?? false),
    ).length,
    parts: mainParts,
  }));
}

export type MovedParts = ReadonlyMap<string, string>;

function partNumberOf(ref: string): string {
  return ref.slice(ref.indexOf(NAMESPACE_MARK) + 1);
}

export function movedParts(moves: LibraryMoves): MovedParts {
  return new Map(moves.moves.map((move) => [partNumberOf(move.part), partNumberOf(move.movedTo)]));
}

export async function readShortcut(
  ldrawRoot: string,
  ldraw: string,
  moved: MovedParts,
): Promise<BrushPiece | null> {
  const datText = await readFile(join(ldrawRoot, "parts", `${ldraw}.dat`), "utf8");
  const listed = shortcutComponents(datText, moved);
  if (listed.length === 0) return null;
  const components = await Promise.all(
    listed.map(async (part) => ({
      ...part,
      datText: await readFile(join(ldrawRoot, "parts", `${part.ldraw}.dat`), "utf8"),
    })),
  );
  return { id: `ldraw:${ldraw}`, ldraw, kind: "straight", system: "", datText, components };
}

export async function readShortcutColorInputs(rebrickableDirectory: string, ldrawRoot: string) {
  return {
    inventoriesCsv: await verifiedText(rebrickableDirectory, INVENTORY_EXPORT.inventories),
    inventoryPartsCsv: await verifiedText(rebrickableDirectory, INVENTORY_EXPORT.inventoryParts),
    elementsCsv: await verifiedText(rebrickableDirectory, REBRICKABLE_EXPORT.elements),
    colorsCsv: await verifiedText(rebrickableDirectory, REBRICKABLE_EXPORT.colors),
    ldrawColors: ldconfigColors(await readFile(join(ldrawRoot, "LDConfig.ldr"), "utf8")),
  };
}

export function shortcutColorSource(piece: string, color: ShortcutColor, name: string): string {
  const files = [INVENTORY_EXPORT.inventories, INVENTORY_EXPORT.inventoryParts]
    .map(({ file, sha256 }) => `${file} sha256 ${sha256}`)
    .join(", ");
  return `${piece}: its main-colour parts ${color.parts.join(", ")} are held in ${name} in the inventories of the ${color.sets} sets that hold a whole copy of it; Rebrickable database export (${files}); ${SHORTCUT_RULE}`;
}

interface ShortcutComponent {
  readonly ldraw: string;
  readonly color: number;
  readonly datText: string;
}

export interface BrushPiece {
  readonly id: string;
  readonly ldraw: string;
  readonly kind: PieceKind;
  readonly system: string;
  readonly datText: string;
  readonly components?: ReadonlyArray<ShortcutComponent>;
}

export interface TrackBrushInputs {
  readonly themesCsv: string;
  readonly setsCsv: string;
  readonly inventoriesCsv: string;
  readonly inventoryPartsCsv: string;
  readonly elementsCsv: string;
  readonly colorsCsv: string;
  readonly ldrawColors: ProducedColorInputs["ldrawColors"];
  readonly pieces: ReadonlyArray<BrushPiece>;
  readonly displayColors: ReadonlyMap<string, number>;
}

type AuthoredBrush = Pick<PaletteTrackBrush, "name" | "theme" | "aliases">;

const LINE_FEED = "\n";
const COMMA = ",";
const MAIN_COLOUR = 16;
const SPARE = "True";
const SHORTCUT_PARTS = " + ";
const SHORTCUT = /^0\s+!LDRAW_ORG\s+Shortcut\b/mu;
const SUBFILE_LINE = /^1\s+(\d+)\s+(?:\S+\s+){12}(\S+)\s*$/u;
const PART_EXTENSION = /\.dat$/iu;
const NAMESPACE_MARK = ":";

export function shortcutComponents(
  datText: string,
  moved: MovedParts,
): ReadonlyArray<{ ldraw: string; color: number }> {
  if (!SHORTCUT.test(datText)) return [];
  return datText.split(LINE_FEED).flatMap((line) => {
    const match = SUBFILE_LINE.exec(line.trim());
    if (!match?.[1] || !match[2]) return [];
    const listed = match[2].replace(PART_EXTENSION, "").toLowerCase();
    return [{ ldraw: moved.get(listed) ?? listed, color: Number(match[1]) }];
  });
}

function componentParts(piece: BrushPiece): ReadonlyArray<string> {
  return [
    ...new Set(
      (piece.components ?? []).map((part) => rebrickablePartNumber(part.ldraw, part.datText)),
    ),
  ];
}

function rebrickableParts(
  piece: BrushPiece,
  holding: ReadonlyMap<string, ReadonlySet<string>>,
): ReadonlyArray<string> {
  const own = rebrickablePartNumber(piece.ldraw, piece.datText);
  const components = componentParts(piece);
  return (holding.get(own)?.size ?? 0) > 0 || components.length === 0 ? [own] : components;
}

function intersect(sets: ReadonlyArray<ReadonlySet<string> | undefined>): ReadonlySet<string> {
  const [first, ...rest] = sets;
  if (first === undefined) return new Set();
  return new Set([...first].filter((item) => rest.every((other) => other?.has(item) ?? false)));
}

function inventoryColors(
  inventoryPartsCsv: string,
  inventories: ReadonlyMap<string, string>,
  parts: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<number>>> {
  const colors = new Map<string, Map<string, Set<number>>>();
  let start = inventoryPartsCsv.indexOf(LINE_FEED) + 1;
  while (start > 0 && start < inventoryPartsCsv.length) {
    const end = inventoryPartsCsv.indexOf(LINE_FEED, start);
    const line = inventoryPartsCsv.slice(start, end < 0 ? undefined : end);
    start = end < 0 ? inventoryPartsCsv.length : end + 1;
    const [inventory = "", part = "", color = ""] = line.split(COMMA, 3);
    if (!parts.has(part)) continue;
    const set = inventories.get(inventory);
    if (set === undefined) continue;
    const bySet = colors.get(part) ?? new Map<string, Set<number>>();
    bySet.set(set, (bySet.get(set) ?? new Set<number>()).add(Number(color)));
    colors.set(part, bySet);
  }
  return colors;
}

function shortcutColors(
  piece: BrushPiece,
  holdingSets: ReadonlySet<string>,
  colors: ReadonlyMap<string, ReadonlyMap<string, ReadonlySet<number>>>,
  inputs: Pick<TrackBrushInputs, "colorsCsv" | "ldrawColors" | "elementsCsv">,
): ProducedColors["colors"] {
  const main = (piece.components ?? []).filter((part) => part.color === MAIN_COLOUR);
  const numbers = [...new Set(main.map((part) => rebrickablePartNumber(part.ldraw, part.datText)))];
  const common = intersect(
    numbers.map(
      (number) =>
        new Set(
          [...holdingSets].flatMap((set) => [...(colors.get(number)?.get(set) ?? [])].map(String)),
        ),
    ),
  );
  const names = new Map(
    csvRecords(inputs.colorsCsv).map((row) => [Number(row["id"]), row["name"] ?? ""]),
  );
  const ldraw = new Map(inputs.ldrawColors.map((color) => [color.code, color]));
  const elements = csvRecords(inputs.elementsCsv);
  return [...common]
    .map(Number)
    .toSorted((a, b) => a - b)
    .flatMap((code) => {
      const named = ldraw.get(code);
      if (
        !named ||
        comparableColorName(named.name) !== comparableColorName(names.get(code) ?? "")
      ) {
        return [];
      }
      const ids = elements
        .filter(
          (row) => numbers.includes(row["part_num"] ?? "") && Number(row["color_id"]) === code,
        )
        .map((row) => row["element_id"] ?? "");
      return [{ ldraw: code, elements: ids.toSorted() }];
    });
}

function themeDescendants(themesCsv: string, root: number): ReadonlySet<string> {
  const themes = themeTable(themesCsv);
  if (!themes.has(String(root))) {
    throw new Error(`Rebrickable theme ${root} isn't in ${SET_EXPORT.themes.file}`);
  }
  const within = new Set<string>();
  for (const id of themes.keys()) {
    for (let at = id; at !== "";) {
      if (at === String(root)) {
        within.add(id);
        break;
      }
      at = themes.get(at)?.parent ?? "";
    }
  }
  return within;
}

function setsInThemes(setsCsv: string, themes: ReadonlySet<string>): ReadonlySet<string> {
  return new Set(
    csvRecords(setsCsv).flatMap((row) =>
      themes.has(row["theme_id"] ?? "") ? [row["set_num"] ?? ""] : [],
    ),
  );
}

function inventorySets(inventoriesCsv: string): ReadonlyMap<string, string> {
  return new Map(csvRecords(inventoriesCsv).map((row) => [row["id"] ?? "", row["set_num"] ?? ""]));
}

function setsHoldingParts(
  inventoryPartsCsv: string,
  inventories: ReadonlyMap<string, string>,
  parts: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const holding = new Map<string, Set<string>>();
  let start = inventoryPartsCsv.indexOf(LINE_FEED) + 1;
  while (start > 0 && start < inventoryPartsCsv.length) {
    const end = inventoryPartsCsv.indexOf(LINE_FEED, start);
    const line = inventoryPartsCsv.slice(start, end < 0 ? undefined : end);
    start = end < 0 ? inventoryPartsCsv.length : end + 1;
    const [inventory = "", part = "", , , spare = ""] = line.split(COMMA, 5);
    if (!parts.has(part) || spare === SPARE) continue;
    const set = inventories.get(inventory);
    if (set === undefined) continue;
    const sets = holding.get(part) ?? new Set<string>();
    sets.add(set);
    holding.set(part, sets);
  }
  return holding;
}

function inventoryQuantities(
  inventoryPartsCsv: string,
  parts: ReadonlySet<string>,
): ReadonlyMap<string, ReadonlyMap<string, number>> {
  const quantities = new Map<string, Map<string, number>>();
  let start = inventoryPartsCsv.indexOf(LINE_FEED) + 1;
  while (start > 0 && start < inventoryPartsCsv.length) {
    const end = inventoryPartsCsv.indexOf(LINE_FEED, start);
    const line = inventoryPartsCsv.slice(start, end < 0 ? undefined : end);
    start = end < 0 ? inventoryPartsCsv.length : end + 1;
    const [inventory = "", part = "", , quantity = "", spare = ""] = line.split(COMMA, 5);
    if (!parts.has(part) || spare === SPARE) continue;
    const held = quantities.get(inventory) ?? new Map<string, number>();
    held.set(part, (held.get(part) ?? 0) + Number(quantity));
    quantities.set(inventory, held);
  }
  return quantities;
}

function componentNeeds(piece: BrushPiece): ReadonlyMap<string, number> {
  const needs = new Map<string, number>();
  for (const part of piece.components ?? []) {
    const number = rebrickablePartNumber(part.ldraw, part.datText);
    needs.set(number, (needs.get(number) ?? 0) + 1);
  }
  return needs;
}

function strictlyIncludes(
  outer: ReadonlyMap<string, number>,
  inner: ReadonlyMap<string, number>,
): boolean {
  for (const [part, count] of inner) if ((outer.get(part) ?? 0) < count) return false;
  for (const [part, count] of outer) if (count > (inner.get(part) ?? 0)) return true;
  return false;
}

function claimedCopies(
  needs: ReadonlyMap<string, ReadonlyMap<string, number>>,
  held: ReadonlyMap<string, number>,
): ReadonlyMap<string, number> {
  const copies = new Map<string, number>();
  const copiesOf = (piece: string, need: ReadonlyMap<string, number>): number => {
    const known = copies.get(piece);
    if (known !== undefined) return known;
    const left = new Map(held);
    for (const [other, outer] of needs) {
      if (!strictlyIncludes(outer, need)) continue;
      const claimed = copiesOf(other, outer);
      for (const [part, count] of outer) {
        left.set(part, Math.max(0, (left.get(part) ?? 0) - claimed * count));
      }
    }
    const whole = Math.min(
      ...[...need].map(([part, count]) => Math.floor((left.get(part) ?? 0) / count)),
    );
    copies.set(piece, whole);
    return whole;
  };
  for (const [piece, need] of needs) copiesOf(piece, need);
  return copies;
}

function shortcutHoldings(
  shortcuts: ReadonlyArray<BrushPiece>,
  inventoryPartsCsv: string,
  inventories: ReadonlyMap<string, string>,
): ReadonlyMap<string, ReadonlySet<string>> {
  const needs = new Map(shortcuts.map((piece) => [piece.id, componentNeeds(piece)]));
  const parts = new Set([...needs.values()].flatMap((need) => [...need.keys()]));
  const holding = new Map(shortcuts.map((piece) => [piece.id, new Set<string>()]));
  for (const [inventory, held] of inventoryQuantities(inventoryPartsCsv, parts)) {
    const set = inventories.get(inventory);
    if (set === undefined) continue;
    for (const [piece, whole] of claimedCopies(needs, held)) {
      if (whole > 0) holding.get(piece)?.add(set);
    }
  }
  return holding;
}

function pieceHoldings(
  pieces: ReadonlyArray<BrushPiece>,
  inventoryPartsCsv: string,
  inventories: ReadonlyMap<string, string>,
) {
  const needed = new Set(
    pieces.flatMap((piece) => [
      rebrickablePartNumber(piece.ldraw, piece.datText),
      ...componentParts(piece),
    ]),
  );
  const holding = setsHoldingParts(inventoryPartsCsv, inventories, needed);
  const rebrickable = new Map(pieces.map((piece) => [piece.id, rebrickableParts(piece, holding)]));
  const byComponents = pieces.filter(
    (piece) =>
      !(rebrickable.get(piece.id) ?? []).includes(
        rebrickablePartNumber(piece.ldraw, piece.datText),
      ),
  );
  const claimed = shortcutHoldings(byComponents, inventoryPartsCsv, inventories);
  const holdingPiece = new Map(
    pieces.map((piece) => [
      piece.id,
      claimed.get(piece.id) ??
        intersect((rebrickable.get(piece.id) ?? []).map((part) => holding.get(part))),
    ]),
  );
  return { needed, rebrickable, holdingPiece };
}

function systemOwner(
  system: string,
  counts: ReadonlyArray<number>,
  names: ReadonlyArray<string>,
): number {
  const most = Math.max(0, ...counts);
  const leaders = counts.flatMap((count, brush) => (count === most && count > 0 ? [brush] : []));
  const [only] = leaders;
  if (only === undefined) {
    throw new Error(`track system ${system}: no brush theme's sets hold any of its pieces`);
  }
  if (leaders.length > 1) {
    const named = leaders.map((brush) => names[brush]).join(" and ");
    throw new Error(
      `track system ${system}: the sets of ${named} hold its pieces most often, ${most} sets each; give it one brush`,
    );
  }
  return only;
}

function countIn(sets: ReadonlySet<string> | undefined, within: ReadonlySet<string>): number {
  let count = 0;
  for (const set of sets ?? []) if (within.has(set)) count++;
  return count;
}

function brushColors(
  pieces: ReadonlyArray<BrushPiece>,
  produced: ReadonlyMap<string, ProducedColors["colors"]>,
  displayColors: ReadonlyMap<string, number>,
): Array<PaletteTrackBrushColor> {
  const straights = pieces.filter((piece) => piece.kind === "straight");
  const defining = straights.length > 0 ? straights : pieces;
  const codes = new Set(
    defining.flatMap((piece) => (produced.get(piece.ldraw) ?? []).map(({ ldraw }) => ldraw)),
  );
  const shown = defining.flatMap((piece) => displayColors.get(piece.ldraw) ?? [])[0];
  const ordered = [...codes].toSorted((a, b) => Number(b === shown) - Number(a === shown) || a - b);
  return ordered.map((ldraw) => ({
    ldraw,
    pieces: pieces.flatMap((piece) => {
      const color = (produced.get(piece.ldraw) ?? []).find((entry) => entry.ldraw === ldraw);
      return color ? [{ piece: piece.id, elements: [...color.elements] }] : [];
    }),
  }));
}

export function deriveTrackBrushes(
  authored: ReadonlyArray<AuthoredBrush>,
  inputs: TrackBrushInputs,
): ReadonlyArray<PaletteTrackBrush> {
  const themes = themeTable(inputs.themesCsv);
  const inventories = inventorySets(inputs.inventoriesCsv);
  const { needed, rebrickable, holdingPiece } = pieceHoldings(
    inputs.pieces,
    inputs.inventoryPartsCsv,
    inventories,
  );
  const colors = inventoryColors(inputs.inventoryPartsCsv, inventories, needed);
  const brushSets = authored.map((brush) =>
    setsInThemes(inputs.setsCsv, themeDescendants(inputs.themesCsv, brush.theme)),
  );
  const systems = [...new Set(inputs.pieces.map((piece) => piece.system))];
  const owner = new Map<string, number>();
  const names = authored.map((brush) => brush.name);
  for (const system of systems) {
    const members = inputs.pieces.filter((piece) => piece.system === system);
    const holdingSystem = new Set(
      members.flatMap((piece) => [...(holdingPiece.get(piece.id) ?? [])]),
    );
    const counts = brushSets.map((sets) => countIn(holdingSystem, sets));
    owner.set(system, systemOwner(system, counts, names));
  }
  const produced = new Map(
    [
      ...producedColors({
        elementsCsv: inputs.elementsCsv,
        colorsCsv: inputs.colorsCsv,
        ldrawColors: inputs.ldrawColors,
        parts: inputs.pieces.map((piece) => ({ id: piece.ldraw, datText: piece.datText })),
      }).parts,
    ].map(([id, entry]) => [id, entry.colors]),
  );
  for (const piece of inputs.pieces) {
    const own = rebrickablePartNumber(piece.ldraw, piece.datText);
    if ((rebrickable.get(piece.id) ?? [own]).includes(own)) continue;
    produced.set(
      piece.ldraw,
      shortcutColors(piece, holdingPiece.get(piece.id) ?? new Set(), colors, inputs),
    );
  }
  return authored.map((brush, index): PaletteTrackBrush => {
    const sets = brushSets[index] ?? new Set<string>();
    const mine = systems.filter((system) => owner.get(system) === index);
    const pieces = inputs.pieces.filter((piece) => mine.includes(piece.system));
    const evidence = (system: string): PaletteTrackBrushSystem["evidence"] =>
      pieces.flatMap((piece) => {
        if (piece.system !== system) return [];
        const part = (rebrickable.get(piece.id) ?? [piece.ldraw]).join(SHORTCUT_PARTS);
        const count = countIn(holdingPiece.get(piece.id), sets);
        return count > 0 ? [{ piece: piece.id, rebrickable: part, sets: count }] : [];
      });
    return {
      name: brush.name,
      theme: brush.theme,
      ...(brush.aliases === undefined ? {} : { aliases: [...brush.aliases] }),
      themePath: [...themePath(themes, String(brush.theme))],
      sets: sets.size,
      systems: mine.map((system) => ({ system: systemId(system), evidence: evidence(system) })),
      colors: brushColors(pieces, produced, inputs.displayColors),
    };
  });
}

function systemId(system: string): PaletteTrackBrushSystem["system"] {
  if (!v.is(NamedTrackSystem, system)) throw new Error(`${system} is not an LDraw track system`);
  return system;
}

type CatalogPiece = Pick<TrackPiece, "id" | "part" | "system" | "thirdParty">;
type BundledBrush = v.InferInput<typeof TrackBrush>;

function derived(brush: PaletteTrackBrush) {
  const { systems, colors, themePath: path, sets } = brush;
  if (systems === undefined || colors === undefined || path === undefined || sets === undefined) {
    throw new Error(
      `palette.json track brush ${brush.name} has no derived systems or colours: run cli.ts track-brushes <S13 export directory>`,
    );
  }
  return { systems, colors, path, sets };
}

function thirdPartyBrushes(
  pieces: ReadonlyArray<CatalogPiece>,
  displayColorOf: (part: string) => number | undefined,
): ReadonlyArray<BundledBrush> {
  const sources = new Map<string, CatalogPiece[]>();
  for (const piece of pieces) {
    if (!piece.thirdParty) continue;
    sources.set(piece.thirdParty.source, [...(sources.get(piece.thirdParty.source) ?? []), piece]);
  }
  return [...sources.values()].flatMap((members) => {
    const [first] = members;
    if (!first?.thirdParty) return [];
    const { source, vendor } = first.thirdParty;
    const colors = new Map<number, string[]>();
    for (const piece of members) {
      const color = displayColorOf(piece.part);
      if (color === undefined) throw new Error(`${piece.id}: its part has no display colour`);
      colors.set(color, [...(colors.get(color) ?? []), piece.id]);
    }
    return [
      {
        id: source,
        name: vendor,
        aliases: [],
        systems: [...new Set(members.map((piece) => piece.system))],
        colors: [...colors].map(([ldraw, ids]) => ({ ldraw, pieces: ids })),
        thirdParty: { source, vendor },
        source: `third-party source ${source} (${vendor}, third-party-track.json): its pieces, in the colour most of each part's faces are drawn in`,
      },
    ];
  });
}

export function bundleTrackBrushes(
  palette: Pick<Palette, "trackBrushes" | "trackBrushSource">,
  pieces: ReadonlyArray<CatalogPiece>,
  displayColorOf: (part: string) => number | undefined,
): ReadonlyArray<BundledBrush> {
  const authored = palette.trackBrushes ?? [];
  const systemOf = new Map(pieces.map((piece) => [piece.id, piece.system]));
  const unclaimed = new Set<string>(
    pieces.flatMap((piece) => (piece.thirdParty ? [] : [piece.system])),
  );
  const brushes = authored.map((brush): BundledBrush => {
    const { systems, colors, path, sets } = derived(brush);
    const mine: ReadonlySet<string> = new Set(systems.map(({ system }) => system));
    for (const system of mine) {
      if (!unclaimed.delete(system)) {
        throw new Error(
          `track brush ${brush.name} names ${system}, which is no unclaimed track catalog system`,
        );
      }
    }
    for (const piece of pieces) {
      if (!mine.has(piece.system)) continue;
      if (!colors.some((color) => color.pieces.some((entry) => entry.piece === piece.id))) {
        throw new Error(`track brush ${brush.name}: ${piece.id} is made in none of its colours`);
      }
    }
    for (const { pieces: entries } of colors) {
      for (const { piece } of entries) {
        const system = systemOf.get(piece);
        if (system === undefined || !mine.has(system)) {
          throw new Error(`track brush ${brush.name} lists ${piece}, not a piece of its systems`);
        }
      }
    }
    return {
      id: rebrickableThemeBrushId(brush.theme),
      name: brush.name,
      aliases: [...(brush.aliases ?? [])],
      systems: systems.map(({ system }) => system),
      colors: colors.map(({ ldraw, pieces: entries }) => ({
        ldraw,
        pieces: entries.map(({ piece }) => piece),
      })),
      source: `Rebrickable theme ${brush.theme} (${path.join(" > ")}, ${sets} sets); ${palette.trackBrushSource ?? trackBrushSource()}`,
    };
  });
  if (unclaimed.size > 0) {
    throw new Error(
      `track catalog systems in no brush: ${[...unclaimed].join(", ")}; run cli.ts track-brushes <S13 export directory>`,
    );
  }
  return [...brushes, ...thirdPartyBrushes(pieces, displayColorOf)];
}

export async function readTrackBrushInputs(
  rebrickableDirectory: string,
  ldrawRoot: string,
  pieces: ReadonlyArray<Omit<BrushPiece, "datText">>,
  displayColors: ReadonlyMap<string, number>,
  moved: MovedParts,
): Promise<TrackBrushInputs> {
  return {
    themesCsv: await verifiedText(rebrickableDirectory, SET_EXPORT.themes),
    setsCsv: await verifiedText(rebrickableDirectory, SET_EXPORT.sets),
    inventoriesCsv: await verifiedText(rebrickableDirectory, INVENTORY_EXPORT.inventories),
    inventoryPartsCsv: await verifiedText(rebrickableDirectory, INVENTORY_EXPORT.inventoryParts),
    elementsCsv: await verifiedText(rebrickableDirectory, REBRICKABLE_EXPORT.elements),
    colorsCsv: await verifiedText(rebrickableDirectory, REBRICKABLE_EXPORT.colors),
    ldrawColors: ldconfigColors(await readFile(join(ldrawRoot, "LDConfig.ldr"), "utf8")),
    pieces: await Promise.all(
      pieces.map(async (piece) => {
        const datText = await readFile(join(ldrawRoot, "parts", `${piece.ldraw}.dat`), "utf8");
        const components = await Promise.all(
          shortcutComponents(datText, moved).map(async (part) => ({
            ...part,
            datText: await readFile(join(ldrawRoot, "parts", `${part.ldraw}.dat`), "utf8"),
          })),
        );
        return components.length === 0 ? { ...piece, datText } : { ...piece, datText, components };
      }),
    ),
    displayColors,
  };
}
