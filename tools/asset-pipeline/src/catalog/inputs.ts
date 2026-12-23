import { mkdirSync, writeFileSync } from "node:fs";
import { readFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { catalogSourceDirectory, type CatalogLock } from "../fetch-ldraw.ts";
import { ldconfigColors } from "../ldraw/ldconfig-colors.ts";
import { normalizeReference } from "../ldraw/parse.ts";
import { readGzipCsv, readGzipCsvWhere, type CsvRecord } from "./csv.ts";
import { reachedInventories, type InventoryTables } from "./set-inventory.ts";
import type { CompositionPins } from "./assembly-compositions.ts";
import { readTarGz } from "./tar.ts";
import { readInventoryColorCounts } from "./library-parts.ts";
import { PART_CATEGORY_SOURCE, ldrawCategoryOf, readLdrawCategories } from "./part-categories.ts";
import type { CatalogSourceUse, CrosswalkSourcePin } from "@brr/schema/bundle";
import type {
  ApiColor,
  ApiPart,
  CrosswalkInputs,
  LdrawComponent,
  LdrawPartFacts,
} from "./crosswalk.ts";

const LDCONFIG = "LDConfig.ldr";
const LDRAW_STICKER_CATEGORY = "Sticker";
const LDRAW_ARCHIVE_SOURCE = "ldraw-library";
const REBRICKABLE_COLORS_SOURCE = "rebrickable-colors-api";
const COLORS_FILE = "colors.json";
const LDRAW_PART_FOLDER = "parts";
const LDRAW_PART_EXTENSION = ".dat";
const INVENTORY_SOURCE = "rebrickable-inventories";
const INVENTORY_PARTS_FILE = "inventory_parts.csv.gz";
const ELEMENTS_FILE = "elements.csv.gz";
const INVENTORIES_FILE = "inventories.csv.gz";
const INVENTORY_MINIFIGS_FILE = "inventory_minifigs.csv.gz";
const INVENTORY_SETS_FILE = "inventory_sets.csv.gz";
const INVENTORY_ID_COLUMN = "inventory_id";
const PART_RELATIONSHIPS_FILE = "part_relationships.csv.gz";
const PART_CATEGORIES_FILE = "part_categories.csv.gz";
const PART_DUMP_SOURCE = "rebrickable-dump";
const PARTS_FILE = "parts.csv.gz";
const SET_SOURCE = "rebrickable-sets";
const SETS_FILE = "sets.csv.gz";
const THEMES_FILE = "themes.csv.gz";
const SUBFILE_REFERENCE_TOKEN = 14;
const PART_REFERENCE = /^([^/]+)\.dat$/u;

export interface LdrawPin {
  readonly repo: string;
  readonly commit: string;
  readonly root: string;
}

function sourceFile(lock: CatalogLock, catalogRoot: string, name: string, file: string): string {
  const entry = lock[name];
  if (!entry || !(file in entry.files)) {
    throw new Error(`ldraw.lock.json catalog has no ${name}/${file}; run fetch-ldraw`);
  }
  return join(catalogSourceDirectory(catalogRoot, name), file);
}

export function catalogSources(
  lock: CatalogLock,
  uses: ReadonlyArray<CatalogSourceUse>,
): Record<string, CrosswalkSourcePin> {
  return Object.fromEntries(
    Object.entries(lock)
      .filter(([, entry]) => uses.includes(entry.use))
      .map(([name, { source, files }]) => [
        name,
        { repo: source.repo, commit: source.commit, root: source.root, files },
      ]),
  );
}

export function crosswalkSources(lock: CatalogLock): Record<string, CrosswalkSourcePin> {
  return catalogSources(lock, ["crosswalk", "categories", "inventory-check"]);
}

function inventoryPartsPath(lock: CatalogLock, catalogRoot: string): string {
  return sourceFile(lock, catalogRoot, INVENTORY_SOURCE, INVENTORY_PARTS_FILE);
}

export async function readRebrickableParts(
  lock: CatalogLock,
  catalogRoot: string,
): Promise<ReadonlyArray<CsvRecord>> {
  return readGzipCsv(sourceFile(lock, catalogRoot, PART_DUMP_SOURCE, PARTS_FILE));
}

function pinnedFile(lock: CatalogLock, name: string, file: string): string {
  const sha256 = lock[name]?.files[file];
  if (sha256 === undefined) throw new Error(`ldraw.lock.json catalog has no ${name}/${file}`);
  return sha256;
}

export function compositionPins(lock: CatalogLock): CompositionPins {
  const archive = lock[LDRAW_ARCHIVE_SOURCE];
  const [archiveFile] = Object.keys(archive?.files ?? {});
  if (archive === undefined || archiveFile === undefined) {
    throw new Error(`catalog ${LDRAW_ARCHIVE_SOURCE} pins no file`);
  }
  return {
    parts: pinnedFile(lock, PART_DUMP_SOURCE, PARTS_FILE),
    colors: pinnedFile(lock, REBRICKABLE_COLORS_SOURCE, COLORS_FILE),
    ldraw: {
      commit: archive.source.commit,
      archive: pinnedFile(lock, LDRAW_ARCHIVE_SOURCE, archiveFile),
    },
  };
}

export async function readPartCategories(
  lock: CatalogLock,
  catalogRoot: string,
): Promise<ReadonlyMap<string, string>> {
  const parts = await readGzipCsv(sourceFile(lock, catalogRoot, PART_DUMP_SOURCE, PARTS_FILE));
  return new Map((parts ?? []).map((part) => [part["part_num"] ?? "", part["part_cat_id"] ?? ""]));
}

export async function readInventoryTables(
  lock: CatalogLock,
  catalogRoot: string,
  sets: Iterable<string>,
): Promise<InventoryTables> {
  const path = (file: string): string => sourceFile(lock, catalogRoot, INVENTORY_SOURCE, file);
  const [inventories, inventoryMinifigs, inventorySets] = await Promise.all(
    [INVENTORIES_FILE, INVENTORY_MINIFIGS_FILE, INVENTORY_SETS_FILE].map((file) =>
      readGzipCsv(path(file)),
    ),
  );
  const small = {
    inventories: inventories ?? [],
    inventoryMinifigs: inventoryMinifigs ?? [],
    inventorySets: inventorySets ?? [],
  };
  const reached = reachedInventories(sets, small);
  const inventoryParts = await readGzipCsvWhere(
    path(INVENTORY_PARTS_FILE),
    INVENTORY_ID_COLUMN,
    (id) => reached.has(id),
  );
  return { ...small, inventoryParts };
}

export async function readElementsAndRelationships(
  lock: CatalogLock,
  catalogRoot: string,
): Promise<{
  readonly elements: ReadonlyArray<CsvRecord>;
  readonly relationships: ReadonlyArray<CsvRecord>;
}> {
  const [elements, relationships] = await Promise.all(
    [ELEMENTS_FILE, PART_RELATIONSHIPS_FILE].map((file) =>
      readGzipCsv(sourceFile(lock, catalogRoot, INVENTORY_SOURCE, file)),
    ),
  );
  return { elements: elements ?? [], relationships: relationships ?? [] };
}

export async function readPartGroups(
  lock: CatalogLock,
  catalogRoot: string,
): Promise<ReadonlyMap<string, string>> {
  const [parts, categories] = await Promise.all([
    readGzipCsv(sourceFile(lock, catalogRoot, PART_DUMP_SOURCE, PARTS_FILE)),
    readGzipCsv(sourceFile(lock, catalogRoot, INVENTORY_SOURCE, PART_CATEGORIES_FILE)),
  ]);
  const names = new Map(categories.map((row) => [row["id"] ?? "", row["name"] ?? ""]));
  const groups = new Map<string, string>();
  for (const row of parts) {
    const name = names.get(row["part_cat_id"] ?? "");
    if (name !== undefined && name !== "") groups.set(row["part_num"] ?? "", name);
  }
  return groups;
}

export async function readSetCatalog(
  lock: CatalogLock,
  catalogRoot: string,
): Promise<{ readonly setsCsv: string; readonly themesCsv: string }> {
  const text = async (file: string): Promise<string> =>
    gunzipSync(await readFile(sourceFile(lock, catalogRoot, SET_SOURCE, file))).toString("utf8");
  return { setsCsv: await text(SETS_FILE), themesCsv: await text(THEMES_FILE) };
}

interface ScannedPart {
  readonly title: string;
  readonly category: string | undefined;
  readonly keywords: ReadonlyArray<string>;
  readonly ldrawOrg: string;
  readonly license: string;
  readonly references: ReadonlyArray<LdrawComponent>;
  readonly history: ReadonlyArray<string>;
  readonly aliasOf: string | undefined;
}

const IDENTITY_REFERENCE = "1 16 0 0 0 1 0 0 0 1 0 0 0 1";

function scanPart(text: string): ScannedPart {
  let title: string | undefined;
  let category: string | undefined;
  let ldrawOrg = "";
  let license = "";
  const keywords: string[] = [];
  const references: LdrawComponent[] = [];
  const history: string[] = [];
  const geometry: string[] = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === "") continue;
    const tokens = line.split(/\s+/u);
    if (tokens[0] !== "0") geometry.push(tokens.join(" "));
    if (tokens[0] === "0") {
      if (title === undefined) title = tokens.slice(1).join(" ");
      else if (tokens[1] === "!HISTORY") history.push(tokens.slice(2).join(" "));
      else if (tokens[1] === "!LDRAW_ORG") ldrawOrg = tokens.slice(2).join(" ");
      else if (tokens[1] === "!LICENSE") license = tokens.slice(2).join(" ");
      else if (tokens[1] === "!CATEGORY") category = tokens.slice(2).join(" ");
      else if (tokens[1] === "!KEYWORDS") {
        keywords.push(
          ...tokens
            .slice(2)
            .join(" ")
            .split(",")
            .map((keyword) => keyword.trim())
            .filter((keyword) => keyword !== ""),
        );
      }
    } else if (tokens[0] === "1" && tokens.length > SUBFILE_REFERENCE_TOKEN) {
      const reference = normalizeReference(tokens.slice(SUBFILE_REFERENCE_TOKEN).join(" "));
      const id = PART_REFERENCE.exec(reference)?.[1];
      if (id !== undefined) references.push({ id, color: Number(tokens[1]) });
    }
  }
  const [only] = geometry;
  const aliased =
    geometry.length === 1 && only?.startsWith(`${IDENTITY_REFERENCE} `)
      ? PART_REFERENCE.exec(normalizeReference(only.slice(IDENTITY_REFERENCE.length + 1)))?.[1]
      : undefined;
  return {
    title: title ?? "",
    category,
    keywords,
    ldrawOrg,
    license,
    references,
    history,
    aliasOf: aliased?.toLowerCase(),
  };
}

function topLevelPartPattern(pin: LdrawPin): RegExp {
  return new RegExp(`^[^/]+/${pin.root}/parts/([^/]+)\\.dat$`, "u");
}

async function ldrawPartFacts(
  archive: string,
  pin: LdrawPin,
): Promise<Map<string, LdrawPartFacts>> {
  const topLevelPart = topLevelPartPattern(pin);
  const scanned = new Map<string, ScannedPart>();
  await readTarGz(
    archive,
    (path) => topLevelPart.test(path),
    (path, bytes) => {
      const id = topLevelPart.exec(path)?.[1];
      if (id !== undefined) scanned.set(id.toLowerCase(), scanPart(bytes.toString("utf8")));
    },
  );
  return new Map(
    [...scanned].map(([id, part]) => [
      id,
      {
        title: part.title,
        ...(part.category === undefined ? {} : { category: part.category }),
        keywords: part.keywords,
        ldrawOrg: part.ldrawOrg,
        license: part.license,
        components: part.references.filter((reference) => scanned.has(reference.id)),
        history: part.history,
        ...(part.aliasOf === undefined ? {} : { aliasOf: part.aliasOf }),
      },
    ]),
  );
}

export function ldrawArchivePath(lock: CatalogLock, catalogRoot: string, pin: LdrawPin): string {
  const archive = lock[LDRAW_ARCHIVE_SOURCE];
  if (archive?.source.repo !== pin.repo || archive.source.commit !== pin.commit) {
    throw new Error(
      `catalog ${LDRAW_ARCHIVE_SOURCE} must be the LDraw pin ${pin.repo}@${pin.commit}`,
    );
  }
  const [archiveFile] = Object.keys(archive.files);
  if (archiveFile === undefined) throw new Error(`catalog ${LDRAW_ARCHIVE_SOURCE} pins no file`);
  return sourceFile(lock, catalogRoot, LDRAW_ARCHIVE_SOURCE, archiveFile);
}

export async function extractTopLevelParts(
  lock: CatalogLock,
  catalogRoot: string,
  pin: LdrawPin,
  directory: string,
): Promise<string> {
  const topLevelPart = topLevelPartPattern(pin);
  const parts = join(directory, LDRAW_PART_FOLDER);
  await rm(directory, { recursive: true, force: true });
  mkdirSync(parts, { recursive: true });
  await readTarGz(
    ldrawArchivePath(lock, catalogRoot, pin),
    (path) => topLevelPart.test(path),
    (path, bytes) => {
      const id = topLevelPart.exec(path)?.[1];
      if (id !== undefined) {
        writeFileSync(join(parts, `${id.toLowerCase()}${LDRAW_PART_EXTENSION}`), bytes);
      }
    },
  );
  return directory;
}

const REBRICKABLE_STICKER_SHEET_CATEGORY = "58";

function stickerSheetElements(
  elements: ReadonlyArray<CsvRecord>,
  parts: ReadonlyArray<CsvRecord>,
): Map<string, string> {
  const sheets = new Set(
    parts
      .filter((part) => part["part_cat_id"] === REBRICKABLE_STICKER_SHEET_CATEGORY)
      .map((part) => part["part_num"] ?? ""),
  );
  const named = new Map<string, Set<string>>();
  for (const element of elements) {
    const id = element["element_id"] ?? "";
    const part = element["part_num"] ?? "";
    if (id === "" || part === "") continue;
    named.set(id, (named.get(id) ?? new Set<string>()).add(part));
  }
  return new Map(
    [...named].flatMap(([id, namedParts]) => {
      const [part] = namedParts;
      return namedParts.size === 1 && part !== undefined && sheets.has(part)
        ? [[id, part] as const]
        : [];
    }),
  );
}

export async function readCrosswalkInputs(
  lock: CatalogLock,
  catalogRoot: string,
  pin: LdrawPin,
  ldrawDirectory: string,
): Promise<CrosswalkInputs> {
  const archivePath = ldrawArchivePath(lock, catalogRoot, pin);
  const apiParts = JSON.parse(
    await readFile(sourceFile(lock, catalogRoot, "rebrickable-parts-api", "partList.json"), "utf8"),
  ) as ReadonlyArray<ApiPart>;
  const apiColors = (
    JSON.parse(
      await readFile(sourceFile(lock, catalogRoot, REBRICKABLE_COLORS_SOURCE, COLORS_FILE), "utf8"),
    ) as { readonly results: ReadonlyArray<ApiColor> }
  ).results;
  const parts = await readGzipCsv(sourceFile(lock, catalogRoot, PART_DUMP_SOURCE, PARTS_FILE));
  const ldrawParts = await ldrawPartFacts(archivePath, pin);
  const elements = await readGzipCsv(
    sourceFile(lock, catalogRoot, INVENTORY_SOURCE, ELEMENTS_FILE),
  );
  const categories = await readLdrawCategories(
    catalogSourceDirectory(catalogRoot, PART_CATEGORY_SOURCE),
  );
  return {
    apiParts,
    apiColors,
    rebrickableParts: new Set(parts.map((part) => part["part_num"] ?? "")),
    ldrawParts,
    stickers: new Set(
      [...ldrawParts]
        .filter(([, facts]) => ldrawCategoryOf(facts, categories) === LDRAW_STICKER_CATEGORY)
        .map(([id]) => id),
    ),
    stickerSheetElements: stickerSheetElements(elements, parts),
    inventoryColors: await readInventoryColorCounts(inventoryPartsPath(lock, catalogRoot)),
    ldrawColors: ldconfigColors(await readFile(join(ldrawDirectory, LDCONFIG), "utf8")),
  };
}
