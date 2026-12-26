import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  OMR_SETS_FORMAT,
  type BundleSource,
  type CrosswalkSourcePin,
  type OmrLibraryPin,
  type OmrSetsFile,
  type OmrShapesFile,
  type PaletteModel,
} from "@brr/schema/bundle";
import * as v from "valibot";
import { byCodePoints } from "../code-point-order.ts";
import { download, downloadUrl } from "../fetch-ldraw.ts";
import { fetchWithRetry, NETWORK, type RetryingFetch } from "../fetch-retry.ts";
import { pinnedDownloader, type PinnedDownloader } from "../github-archive-fallback.ts";
import { csvRecords, themePath, themeTable } from "./rebrickable-sets.ts";

const MODEL_FILE = /^(?<set>\d+-\d+)(?!\d)(?<variant>[^/]*)\.mpd$/u;
const VARIANT_SEPARATORS = /[\s_.-]+/gu;

export function omrModelSet(file: string): string | null {
  return MODEL_FILE.exec(file)?.groups?.["set"] ?? null;
}
const FETCH_CONCURRENCY = 16;

const MirrorTree = v.object({
  truncated: v.boolean(),
  tree: v.array(v.object({ path: v.string(), type: v.string(), sha: v.string() })),
});

export interface OmrSetsInputs {
  readonly pin: OmrLibraryPin;
  readonly palette: ReadonlyArray<PaletteModel>;
  readonly setsCsv: string;
  readonly themesCsv: string;
  readonly shapes: OmrShapesFile;
}

function shapeOf(shapes: OmrShapesFile, file: string, hash: string): string | null {
  const known = shapes.models[file];
  if (known === undefined || known.sha256 !== hash) {
    throw new Error(`omr-shapes.json has no shape for ${file} as omr-library.json pins it`);
  }
  return known.shape;
}

export interface DerivedOmrSets {
  readonly file: OmrSetsFile;
  readonly report: {
    readonly sets: number;
    readonly modelledSets: number;
    readonly models: number;
    readonly inPalette: number;
  };
}

interface ModelFileName {
  readonly set: string;
  readonly variant: string;
}

function modelFileName(file: string): ModelFileName | null {
  const groups = MODEL_FILE.exec(file)?.groups;
  if (groups?.["set"] === undefined) return null;
  return {
    set: groups["set"],
    variant: (groups["variant"] ?? "").replace(VARIANT_SEPARATORS, " ").trim(),
  };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function gitBlobSha1(bytes: Uint8Array): string {
  return createHash("sha1").update(`blob ${bytes.length}\0`).update(bytes).digest("hex");
}

function sameMirror(a: BundleSource, b: BundleSource): boolean {
  return a.repo === b.repo && a.commit === b.commit && a.root === b.root;
}

function byName<T>([a]: readonly [string, T], [b]: readonly [string, T]): number {
  return byCodePoints(a, b);
}

export async function fetchOmrLibrary(
  source: BundleSource,
  directory: string,
  network: RetryingFetch = NETWORK,
): Promise<OmrLibraryPin> {
  const treeUrl = `https://api.github.com/repos/${source.repo}/git/trees/${source.commit}?recursive=1`;
  const listed = await fetchWithRetry(treeUrl, network);
  if (listed.bytes === null) throw new Error(`GET ${treeUrl} failed with ${listed.status}`);
  const tree = v.parse(MirrorTree, JSON.parse(new TextDecoder().decode(listed.bytes)));
  if (tree.truncated) throw new Error(`${treeUrl} lists a truncated tree`);
  const prefix = `${source.root}/`;
  const pending = tree.tree.filter(
    ({ path, type }) =>
      type === "blob" &&
      path.startsWith(prefix) &&
      modelFileName(path.slice(prefix.length)) !== null,
  );
  const files: Array<[string, OmrLibraryPin["files"][string]]> = [];
  await mkdir(directory, { recursive: true });
  const worker = async (): Promise<void> => {
    for (let entry = pending.shift(); entry !== undefined; entry = pending.shift()) {
      const file = entry.path.slice(prefix.length);
      const bytes = await download(source, file, network);
      if (bytes === undefined || gitBlobSha1(bytes) !== entry.sha) {
        throw new Error(
          `${downloadUrl(source, file)} isn't the blob ${entry.sha} that ${source.commit} names`,
        );
      }
      await writeFile(join(directory, file), bytes);
      files.push([file, { sha256: sha256(bytes), bytes: bytes.length }]);
    }
  };
  await Promise.all(Array.from({ length: FETCH_CONCURRENCY }, worker));
  return { source, files: Object.fromEntries(files.toSorted(byName)) };
}

async function pinnedBytes(
  pin: OmrLibraryPin,
  directory: string,
  file: string,
  downloadPinned: PinnedDownloader["read"],
): Promise<void> {
  const pinned = pin.files[file];
  if (pinned === undefined) return;
  const path = join(directory, file);
  const present = await readFile(path).catch(() => null);
  if (present !== null && sha256(present) === pinned.sha256) return;
  const bytes = await downloadPinned(file, pinned.sha256);
  if (bytes === undefined || sha256(bytes) !== pinned.sha256) {
    throw new Error(`${downloadUrl(pin.source, file)} isn't the file omr-library.json pins`);
  }
  await writeFile(path, bytes);
}

export async function restoreOmrLibrary(
  pin: OmrLibraryPin,
  directory: string,
  network: RetryingFetch = NETWORK,
): Promise<void> {
  await mkdir(directory, { recursive: true });
  const pending = Object.keys(pin.files);
  const remaining = new Set(pending);
  const downloadPinned = pinnedDownloader(
    pin.source,
    () => [...remaining],
    network,
    (path) => download(pin.source, path, network),
  );
  const worker = async (): Promise<void> => {
    for (let file = pending.shift(); file !== undefined; file = pending.shift()) {
      await pinnedBytes(pin, directory, file, downloadPinned.read);
      remaining.delete(file);
    }
  };
  const workers = Array.from({ length: FETCH_CONCURRENCY }, worker);
  try {
    await Promise.all(workers);
  } catch (error) {
    pending.length = 0;
    throw error;
  } finally {
    await Promise.allSettled(workers);
    await downloadPinned.close();
  }
}

export function omrLibraryProblems(
  pin: OmrLibraryPin,
  omrSource: BundleSource,
  models: ReadonlyArray<PaletteModel>,
): string[] {
  const problems: string[] = [];
  if (!sameMirror(pin.source, omrSource)) {
    problems.push(
      `omr-library.json pins ${pin.source.repo}@${pin.source.commit}/${pin.source.root}, not the palette's OMR source ${omrSource.repo}@${omrSource.commit}/${omrSource.root}`,
    );
  }
  for (const file of Object.keys(pin.files)) {
    if (modelFileName(file) === null) {
      problems.push(`omr-library.json lists ${file}, which names no set`);
    }
  }
  for (const model of models) {
    if (model.origin !== "omr") continue;
    const pinned = pin.files[model.file];
    if (pinned === undefined) problems.push(`omr-library.json doesn't list ${model.file}`);
    else if (pinned.sha256 !== model.sha256) {
      problems.push(`omr-library.json pins ${model.file} at ${pinned.sha256}, not ${model.sha256}`);
    }
  }
  return problems;
}

export function deriveOmrSets(
  { pin, palette, setsCsv, themesCsv, shapes }: OmrSetsInputs,
  sources: Readonly<Record<string, CrosswalkSourcePin>>,
): DerivedOmrSets {
  const themes = themeTable(themesCsv);
  const inPalette = new Set(
    palette.flatMap((model) => (model.origin === "omr" ? [model.sha256] : [])),
  );
  const pinned = Object.entries(pin.files)
    .toSorted(byName)
    .map(([file, { sha256: hash, bytes }]) => {
      const name = modelFileName(file);
      if (name === null) throw new Error(`omr-library.json lists ${file}, which names no set`);
      return { file, sha256: hash, bytes, ...name };
    });
  const offered = pinned.filter((model) => !inPalette.has(model.sha256));
  const pinnedSets = new Set(pinned.map((model) => model.set));
  const offeredSets = new Set(offered.map((model) => model.set));
  const listed = csvRecords(setsCsv).filter((row) => {
    const number = row["set_num"] ?? "";
    return offeredSets.has(number) || (!pinnedSets.has(number) && Number(row["num_parts"]) > 0);
  });
  const setIndex = new Map(listed.map((row, index) => [row["set_num"] ?? "", index]));
  const themeIndex = new Map<string, number>();
  const themePaths: string[][] = [];
  const themeOf = (id: string): number => {
    const known = themeIndex.get(id);
    if (known !== undefined) return known;
    themeIndex.set(id, themePaths.length);
    themePaths.push([...themePath(themes, id)]);
    return themePaths.length - 1;
  };
  const setOf = ({ file, set }: { readonly file: string; readonly set: string }): number => {
    const index = setIndex.get(set);
    if (index === undefined) throw new Error(`${file} names set ${set}, which sets.csv.gz lacks`);
    return index;
  };
  const rows = new Map(csvRecords(setsCsv).map((row) => [row["set_num"] ?? "", row]));
  const carried = pinned
    .filter((model) => inPalette.has(model.sha256))
    .map((model) => {
      const row = rows.get(model.set);
      if (row === undefined) {
        throw new Error(`${model.file} names set ${model.set}, which sets.csv.gz lacks`);
      }
      return { ...model, row };
    });
  return {
    file: {
      format: OMR_SETS_FORMAT,
      source: pin.source,
      baseUrl: `${downloadUrl(pin.source, "")}/`,
      sources: { ...sources },
      themes: themePaths,
      sets: {
        number: listed.map((row) => row["set_num"] ?? ""),
        name: listed.map((row) => row["name"] ?? ""),
        year: listed.map((row) => Number(row["year"])),
        theme: listed.map((row) => themeOf(row["theme_id"] ?? "")),
        parts: listed.map((row) => Number(row["num_parts"])),
      },
      models: {
        file: offered.map((model) => model.file),
        variant: offered.map((model) => model.variant),
        sha256: offered.map((model) => model.sha256),
        bytes: offered.map((model) => model.bytes),
        set: offered.map(setOf),
        shape: offered.map((model) => shapeOf(shapes, model.file, model.sha256)),
      },
      palette: {
        file: carried.map((model) => model.file),
        variant: carried.map((model) => model.variant),
        set: carried.map((model) => model.set),
        sha256: carried.map((model) => model.sha256),
        shape: carried.map((model) => shapeOf(shapes, model.file, model.sha256)),
        name: carried.map((model) => model.row["name"] ?? ""),
        year: carried.map((model) => Number(model.row["year"])),
        theme: carried.map((model) => themeOf(model.row["theme_id"] ?? "")),
      },
    },
    report: {
      sets: listed.length,
      modelledSets: offeredSets.size,
      models: offered.length,
      inPalette: pinned.length - offered.length,
    },
  };
}
