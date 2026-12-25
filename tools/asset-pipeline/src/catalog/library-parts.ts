import { lowestLdrawCodeOfRebrickableColor } from "@brr/catalog/crosswalk";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import {
  LIBRARY_PARTS_FORMAT,
  LibrarySeats,
  type CrosswalkFile,
  type CrosswalkSourcePin,
  type LibraryPartsFile,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { parseCsv } from "./csv.ts";
import { LDRAW_NAMESPACE, type LdrawPartFacts } from "./crosswalk.ts";
import { listedCategory, type LdrawCategories } from "./part-categories.ts";

const UNOFFICIAL_PREFIX = "Unofficial_";
const PART_COLUMN = "part_num";
const COLOR_COLUMN = "color_id";

export type InventoryColorCounts = ReadonlyMap<string, ReadonlyMap<number, number>>;

export interface LibraryPartsInputs {
  readonly ldrawParts: ReadonlyMap<string, LdrawPartFacts>;
  readonly categories: LdrawCategories;
  readonly crosswalk: CrosswalkFile;
  readonly inventoryColors: InventoryColorCounts;
  readonly ldrawColors: ReadonlySet<number>;
  readonly partGroups: ReadonlyMap<string, string>;
  readonly partNames: ReadonlyMap<string, string>;
  readonly unseated: ReadonlySet<string>;
}

interface LibraryPartsReport {
  readonly scanned: number;
  readonly listed: number;
  readonly unlisted: number;
  readonly unofficial: number;
  readonly withoutRebrickable: number;
  readonly withoutProducedColor: number;
  readonly withoutGroup: number;
}

export interface DerivedLibraryParts {
  readonly file: LibraryPartsFile;
  readonly report: LibraryPartsReport;
}

export async function readLibrarySeats(path: string): Promise<ReadonlySet<string>> {
  const seats = decodedOrThrow(
    decode(LibrarySeats, JSON.parse(await readFile(path, "utf8"))),
    path,
  );
  return new Set(seats.unplaceable);
}

interface ListedPart {
  readonly id: string;
  readonly facts: LdrawPartFacts;
  readonly category: string;
  readonly rebrickable: string;
  readonly group: string | null;
  readonly uses: number;
  readonly colors: ReadonlyArray<number>;
  readonly inventoryCount: number;
}

export function inventoryColorCounts(csvText: string): InventoryColorCounts {
  const lines = csvText.split("\n");
  const header = parseCsv(lines[0] ?? "")[0] ?? [];
  const partColumn = header.indexOf(PART_COLUMN);
  const colorColumn = header.indexOf(COLOR_COLUMN);
  if (partColumn < 0 || colorColumn < 0) {
    throw new Error(`inventory parts have no ${PART_COLUMN} or ${COLOR_COLUMN} column`);
  }
  const counts = new Map<string, Map<number, number>>();
  for (let line = 1; line < lines.length; line++) {
    const text = lines[line]?.replace(/\r$/u, "") ?? "";
    if (text === "") continue;
    const cells = text.includes('"') ? (parseCsv(text)[0] ?? []) : text.split(",");
    if (cells.length !== header.length) {
      throw new Error(
        `inventory parts line ${line + 1} has ${cells.length} cells, not ${header.length}`,
      );
    }
    const part = cells[partColumn] ?? "";
    const color = Number(cells[colorColumn]);
    const byColor = counts.get(part) ?? new Map<number, number>();
    byColor.set(color, (byColor.get(color) ?? 0) + 1);
    counts.set(part, byColor);
  }
  return counts;
}

export async function readInventoryColorCounts(path: string): Promise<InventoryColorCounts> {
  return inventoryColorCounts(gunzipSync(await readFile(path)).toString("utf8"));
}

interface Produced {
  readonly colors: ReadonlyArray<number>;
  readonly inventoryCount: number;
}

function produced(
  counts: ReadonlyMap<number, number> | undefined,
  ldrawOf: ReadonlyMap<number, number>,
): Produced {
  const byLdraw = new Map<number, number>();
  for (const [rebrickable, count] of counts ?? []) {
    const code = ldrawOf.get(rebrickable);
    if (code !== undefined) byLdraw.set(code, (byLdraw.get(code) ?? 0) + count);
  }
  const ordered = [...byLdraw].toSorted(
    ([codeA, countA], [codeB, countB]) => countB - countA || codeA - codeB,
  );
  return {
    colors: ordered.map(([code]) => code),
    inventoryCount: ordered.reduce((sum, [, count]) => sum + count, 0),
  };
}

function inventoryUses(counts: ReadonlyMap<number, number> | undefined): number {
  let uses = 0;
  for (const count of counts?.values() ?? []) uses += count;
  return uses;
}

const WORD_BREAK = /[^\p{L}\p{N}./'’]+/u;

function words(text: string): ReadonlyArray<string> {
  return text
    .toLowerCase()
    .split(WORD_BREAK)
    .filter((word) => /[\p{L}\p{N}]/u.test(word));
}

function wordsBeyond(name: string, { title, keywords }: LdrawPartFacts): string {
  const known = new Set([title, ...keywords].flatMap(words));
  return [...new Set(words(name))].filter((word) => !known.has(word)).join(" ");
}

function byId(a: ListedPart, b: ListedPart): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function deriveLibraryParts(
  inputs: LibraryPartsInputs,
  sources: Readonly<Record<string, CrosswalkSourcePin>>,
): DerivedLibraryParts {
  const ldrawOf = lowestLdrawCodeOfRebrickableColor(
    Object.entries(inputs.crosswalk.colors).map(([code, color]) => [
      Number(code),
      color.rebrickable,
    ]),
    inputs.ldrawColors,
  );
  const listed: ListedPart[] = [];
  let unlisted = 0;
  let unofficial = 0;
  let withoutRebrickable = 0;
  let withoutProducedColor = 0;
  for (const [id, facts] of inputs.ldrawParts) {
    const category = listedCategory(facts, inputs.categories);
    if (category === null) {
      unlisted++;
      continue;
    }
    if (facts.ldrawOrg.startsWith(UNOFFICIAL_PREFIX)) {
      unofficial++;
      continue;
    }
    const rebrickable = inputs.crosswalk.parts[LDRAW_NAMESPACE + id]?.rebrickable ?? null;
    if (rebrickable === null) {
      withoutRebrickable++;
      continue;
    }
    const inventory = inputs.inventoryColors.get(rebrickable);
    const { colors, inventoryCount } = produced(inventory, ldrawOf);
    if (colors.length === 0) {
      withoutProducedColor++;
      continue;
    }
    const group = inputs.partGroups.get(rebrickable) ?? null;
    listed.push({
      id,
      facts,
      category,
      rebrickable,
      group,
      uses: inventoryUses(inventory),
      colors,
      inventoryCount,
    });
  }
  listed.sort(byId);
  const categories = [...new Set(listed.map((part) => part.category))].toSorted();
  const categoryIndex = new Map(categories.map((category, index) => [category, index]));
  const groups = [...new Set(listed.flatMap((part) => part.group ?? []))].toSorted();
  const groupIndex = new Map(groups.map((group, index) => [group, index]));
  return {
    file: {
      format: LIBRARY_PARTS_FORMAT,
      sources,
      categories,
      groups,
      parts: {
        id: listed.map((part) => part.id),
        title: listed.map((part) => part.facts.title),
        otherWords: listed.map((part) =>
          wordsBeyond(inputs.partNames.get(part.rebrickable) ?? "", part.facts),
        ),
        category: listed.map((part) => categoryIndex.get(part.category) ?? 0),
        keywords: listed.map((part) => [...part.facts.keywords]),
        rebrickable: listed.map((part) => part.rebrickable),
        group: listed.map((part) =>
          part.group === null ? null : (groupIndex.get(part.group) ?? null),
        ),
        uses: listed.map((part) => part.uses),
        colorCount: listed.map((part) => part.colors.length),
        colors: listed.flatMap((part) => part.colors),
        inventoryCount: listed.map((part) => part.inventoryCount),
      },
      unplaceable: listed.flatMap((part) => (inputs.unseated.has(part.id) ? [part.id] : [])),
    },
    report: {
      scanned: inputs.ldrawParts.size,
      listed: listed.length,
      unlisted,
      unofficial,
      withoutRebrickable,
      withoutProducedColor,
      withoutGroup: listed.filter((part) => part.group === null).length,
    },
  };
}
