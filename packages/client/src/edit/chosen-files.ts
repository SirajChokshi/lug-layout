import { folderModelsInTurns, type FolderFile } from "../catalog/folder-models.ts";

export interface ChosenFile {
  readonly name: string;
  readonly folder?: boolean;
  readonly assembled?: boolean;
  read(): Promise<Uint8Array>;
}

const LDRAW_MODEL = /\.(?:ldr|mpd)$/iu;
const LINKABLE_FILE = /\.(?:ldr|mpd|dat)$/iu;

export async function withFolderModels(
  files: ReadonlyArray<ChosenFile>,
): Promise<ReadonlyArray<ChosenFile>> {
  const ldraw = files.filter((file) => LINKABLE_FILE.test(file.name));
  if (ldraw.length < 2 || !ldraw.some((file) => LDRAW_MODEL.test(file.name))) return files;
  const read = await Promise.allSettled(ldraw.map((file) => file.read()));
  const folder: FolderFile[] = [];
  const byFile = new Map<ChosenFile, string>();
  ldraw.forEach((file, at) => {
    const bytes = read[at];
    if (bytes?.status !== "fulfilled") return;
    const path = file.name;
    if (folder.some((known) => known.path.toLowerCase() === path.toLowerCase())) return;
    folder.push({ path, bytes: bytes.value });
    byFile.set(file, path);
  });
  const models = await folderModelsInTurns(
    folder,
    () => new Promise((resolve) => setTimeout(resolve, 0)),
    true,
  );
  return files.map((file) => {
    const model = models.get(byFile.get(file) ?? "");
    return model === undefined || model.linked.length === 0
      ? file
      : { name: file.name, read: () => Promise.resolve(model.bytes) };
  });
}

export type ChosenFileKind = "model" | "plan" | "world" | "zip" | "map" | "other";

export interface ImportedFiles {
  readonly held: string | null;
  readonly offered: number;
  readonly reported: Promise<void>;
}

export const MODEL_FILE_ACCEPT = ".io,.ldr,.mpd,.dat";
export const LAYOUT_FILE_ACCEPT = ".ldr,.mpd";

const MODEL_FILE = /\.(?:dat|io|ldr|mpd)$/iu;
const PLAN_FILE = /\.brrplan[^.]*\.zip$/iu;
const WORLD_FILE = /\.brr[^.]*\.zip$/iu;
const ZIP_FILE = /\.zip$/iu;
export const BLUEBRICK_MAP_FILE = /\.bbm$/iu;

export function chosenFileKind(name: string): ChosenFileKind {
  if (MODEL_FILE.test(name)) return "model";
  if (PLAN_FILE.test(name)) return "plan";
  if (WORLD_FILE.test(name)) return "world";
  if (ZIP_FILE.test(name)) return "zip";
  return BLUEBRICK_MAP_FILE.test(name) ? "map" : "other";
}
