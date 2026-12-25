export interface ChosenFile {
  readonly name: string;
  readonly folder?: boolean;
  read(): Promise<Uint8Array>;
}

export type NotModelFileKind = "plan" | "world" | "other";
export type ChosenFileKind = "model" | NotModelFileKind;

export interface ImportedFiles {
  readonly held: string | null;
  readonly offered: number;
  readonly reported: Promise<void>;
}

export const MODEL_FILE_ACCEPT = ".io,.ldr,.mpd";
export const LAYOUT_FILE_ACCEPT = ".ldr,.mpd";

const MODEL_FILE = /\.(?:io|ldr|mpd)$/iu;
const PLAN_FILE = /\.brrplan[^.]*\.zip$/iu;
const WORLD_FILE = /\.zip$/iu;
export const BLUEBRICK_MAP_FILE = /\.bbm$/iu;

export function chosenFileKind(name: string): ChosenFileKind {
  if (MODEL_FILE.test(name)) return "model";
  if (PLAN_FILE.test(name)) return "plan";
  return WORLD_FILE.test(name) ? "world" : "other";
}
