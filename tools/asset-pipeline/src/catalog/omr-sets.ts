import { createHash } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import {
  OMR_SETS_FORMAT,
  type BundleSource,
  type CrosswalkSourcePin,
  type ModelErratum,
  type OmrErratum,
  type OmrLibraryPin,
  type OmrSetsFile,
  type PaletteModel,
} from "@brr/schema/bundle";
import * as v from "valibot";
import { byCodePoints } from "../code-point-order.ts";
import { download, downloadUrl } from "../fetch-ldraw.ts";
import { fetchWithRetry, NETWORK, type RetryingFetch } from "../fetch-retry.ts";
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
  readonly errata?: ReadonlyArray<OmrErratum>;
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
  { pin, palette, setsCsv, themesCsv, errata = [] }: OmrSetsInputs,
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
        ...(errata.some((erratum) => offered.some((model) => model.sha256 === erratum.sha256))
          ? {
              errata: offered.map((model): ModelErratum[] =>
                errata
                  .filter(
                    (erratum) => erratum.sha256 === model.sha256 && erratum.file === model.file,
                  )
                  .map(({ line, from, to, evidence }) => ({
                    line,
                    from,
                    to,
                    summary: evidence.summary,
                  })),
              ),
            }
          : {}),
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
