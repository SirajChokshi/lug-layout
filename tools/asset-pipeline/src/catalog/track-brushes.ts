import {
  NamedTrackSystem,
  rebrickableThemeBrushId,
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
  producedColors,
  rebrickablePartNumber,
  verifiedText,
  type ProducedColorInputs,
  type RebrickableExportFile,
} from "./produced-colors.ts";
import { SET_EXPORT, csvRecords, themePath, themeTable } from "./rebrickable-sets.ts";

export const INVENTORY_EXPORT = {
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

export function trackBrushSource(): string {
  const files = BRUSH_EXPORT_FILES.map(({ file, sha256 }) => `${file} sha256 ${sha256}`).join(", ");
  return `Rebrickable database export (${files}), docs/verified-facts.md S13; a brush's systems are the track catalog systems whose pieces the sets of its theme (and the theme's descendants) hold, and its colours are the ones its straight was produced in, a colour counting only when its Rebrickable id and name equal an LDConfig code and name`;
}

export interface BrushPiece {
  readonly id: string;
  readonly ldraw: string;
  readonly kind: PieceKind;
  readonly system: string;
  readonly datText: string;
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
    const [inventory = "", part = ""] = line.split(COMMA, 2);
    if (!parts.has(part)) continue;
    const set = inventories.get(inventory);
    if (set === undefined) continue;
    const sets = holding.get(part) ?? new Set<string>();
    sets.add(set);
    holding.set(part, sets);
  }
  return holding;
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
  const rebrickable = new Map(
    inputs.pieces.map((piece) => [piece.id, rebrickablePartNumber(piece.ldraw, piece.datText)]),
  );
  const holding = setsHoldingParts(
    inputs.inventoryPartsCsv,
    inventories,
    new Set(rebrickable.values()),
  );
  const brushSets = authored.map((brush) =>
    setsInThemes(inputs.setsCsv, themeDescendants(inputs.themesCsv, brush.theme)),
  );
  const systems = [...new Set(inputs.pieces.map((piece) => piece.system))];
  const owner = new Map<string, number>();
  for (const system of systems) {
    const members = inputs.pieces.filter((piece) => piece.system === system);
    const owners = brushSets.flatMap((sets, brush) =>
      members.some((piece) => countIn(holding.get(rebrickable.get(piece.id) ?? ""), sets) > 0)
        ? [brush]
        : [],
    );
    const [only] = owners;
    if (only === undefined || owners.length > 1) {
      const named = owners.map((brush) => authored[brush]?.name).join(" and ");
      throw new Error(
        owners.length === 0
          ? `track system ${system}: no brush theme's sets hold any of its pieces`
          : `track system ${system}: the sets of ${named} all hold its pieces; give it one brush`,
      );
    }
    owner.set(system, only);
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
  return authored.map((brush, index): PaletteTrackBrush => {
    const sets = brushSets[index] ?? new Set<string>();
    const mine = systems.filter((system) => owner.get(system) === index);
    const pieces = inputs.pieces.filter((piece) => mine.includes(piece.system));
    const evidence = (system: string): PaletteTrackBrushSystem["evidence"] =>
      pieces.flatMap((piece) => {
        if (piece.system !== system) return [];
        const part = rebrickable.get(piece.id) ?? piece.ldraw;
        const count = countIn(holding.get(part), sets);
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
      pieces.map(async (piece) => ({
        ...piece,
        datText: await readFile(join(ldrawRoot, "parts", `${piece.ldraw}.dat`), "utf8"),
      })),
    ),
    displayColors,
  };
}
