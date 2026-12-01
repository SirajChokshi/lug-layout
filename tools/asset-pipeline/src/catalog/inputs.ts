import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { catalogSourceDirectory, type CatalogLock } from "../fetch-ldraw.ts";
import { normalizeReference } from "../ldraw/parse.ts";
import { readGzipCsv, readGzipCsvWhere, type CsvRecord } from "./csv.ts";
import { reachedInventories, type InventoryTables } from "./set-inventory.ts";
import { readTarGz } from "./tar.ts";
import { ALPHA_OPAQUE, type CatalogSourceUse, type CrosswalkSourcePin } from "@brr/schema/bundle";
import type {
  ApiColor,
  ApiPart,
  CrosswalkInputs,
  LdrawComponent,
  LdrawPartFacts,
} from "./crosswalk.ts";

const LDCONFIG = "LDConfig.ldr";
const LDRAW_ARCHIVE_SOURCE = "ldraw-library";
const INVENTORY_SOURCE = "rebrickable-inventories";
const INVENTORY_PARTS_FILE = "inventory_parts.csv.gz";
const ELEMENTS_FILE = "elements.csv.gz";
const INVENTORIES_FILE = "inventories.csv.gz";
const INVENTORY_MINIFIGS_FILE = "inventory_minifigs.csv.gz";
const INVENTORY_SETS_FILE = "inventory_sets.csv.gz";
const INVENTORY_ID_COLUMN = "inventory_id";
const PART_RELATIONSHIPS_FILE = "part_relationships.csv.gz";
const SET_SOURCE = "rebrickable-sets";
const SETS_FILE = "sets.csv.gz";
const THEMES_FILE = "themes.csv.gz";
const SUBFILE_REFERENCE_TOKEN = 14;
const PLACEMENT_FIRST_TOKEN = 2;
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
  return catalogSources(lock, ["crosswalk"]);
}

export function inventoryPartsPath(lock: CatalogLock, catalogRoot: string): string {
  return sourceFile(lock, catalogRoot, INVENTORY_SOURCE, INVENTORY_PARTS_FILE);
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
}

function scanPart(text: string): ScannedPart {
  let title: string | undefined;
  let category: string | undefined;
  let ldrawOrg = "";
  let license = "";
  const keywords: string[] = [];
  const references: LdrawComponent[] = [];
  for (const raw of text.split(/\r?\n/u)) {
    const line = raw.trim();
    if (line === "") continue;
    const tokens = line.split(/\s+/u);
    if (tokens[0] === "0") {
      if (title === undefined) title = tokens.slice(1).join(" ");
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
      if (id !== undefined) {
        references.push({
          id,
          color: Number(tokens[1]),
          placement: tokens.slice(PLACEMENT_FIRST_TOKEN, SUBFILE_REFERENCE_TOKEN).join(" "),
        });
      }
    }
  }
  return { title: title ?? "", category, keywords, ldrawOrg, license, references };
}

async function ldrawPartFacts(
  archive: string,
  pin: LdrawPin,
): Promise<Map<string, LdrawPartFacts>> {
  const topLevelPart = new RegExp(`^[^/]+/${pin.root}/parts/([^/]+)\\.dat$`, "u");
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
      },
    ]),
  );
}

export function ldconfigColors(
  source: string,
): Array<{ code: number; name: string; alpha: number }> {
  return source.split(/\r?\n/u).flatMap((line) => {
    const tokens = line.trim().split(/\s+/u);
    if (tokens[0] !== "0" || tokens[1] !== "!COLOUR") return [];
    const name = tokens[2];
    const code = Number(tokens[tokens.indexOf("CODE") + 1]);
    const alphaAt = tokens.indexOf("ALPHA");
    const alpha = alphaAt < 0 ? ALPHA_OPAQUE : Number(tokens[alphaAt + 1]);
    return name !== undefined && Number.isInteger(code) ? [{ code, name, alpha }] : [];
  });
}

export async function readCrosswalkInputs(
  lock: CatalogLock,
  catalogRoot: string,
  pin: LdrawPin,
  ldrawDirectory: string,
): Promise<CrosswalkInputs> {
  const archive = lock[LDRAW_ARCHIVE_SOURCE];
  if (archive?.source.repo !== pin.repo || archive.source.commit !== pin.commit) {
    throw new Error(
      `catalog ${LDRAW_ARCHIVE_SOURCE} must be the LDraw pin ${pin.repo}@${pin.commit}`,
    );
  }
  const [archiveFile] = Object.keys(archive.files);
  if (archiveFile === undefined) throw new Error(`catalog ${LDRAW_ARCHIVE_SOURCE} pins no file`);
  const apiParts = JSON.parse(
    await readFile(sourceFile(lock, catalogRoot, "rebrickable-parts-api", "partList.json"), "utf8"),
  ) as ReadonlyArray<ApiPart>;
  const apiColors = (
    JSON.parse(
      await readFile(
        sourceFile(lock, catalogRoot, "rebrickable-colors-api", "colors.json"),
        "utf8",
      ),
    ) as { readonly results: ReadonlyArray<ApiColor> }
  ).results;
  const parts = await readGzipCsv(
    sourceFile(lock, catalogRoot, "rebrickable-dump", "parts.csv.gz"),
  );
  return {
    apiParts,
    apiColors,
    rebrickableParts: new Set(parts.map((part) => part["part_num"] ?? "")),
    ldrawParts: await ldrawPartFacts(
      sourceFile(lock, catalogRoot, LDRAW_ARCHIVE_SOURCE, archiveFile),
      pin,
    ),
    ldrawColors: ldconfigColors(await readFile(join(ldrawDirectory, LDCONFIG), "utf8")),
  };
}
