export interface ChosenFile {
  readonly name: string;
  readonly folder?: boolean;
  readonly assembled?: boolean;
  read(): Promise<Uint8Array>;
}

export type ChosenFileKind = "model" | "world" | "other";

export interface ImportedFiles {
  readonly held: string | null;
  readonly offered: number;
  readonly reported: Promise<void>;
}

export const MODEL_FILE_ACCEPT = ".io,.ldr,.mpd,.dat";
export const LAYOUT_FILE_ACCEPT = ".ldr,.mpd";

const MODEL_FILE = /\.(?:dat|io|ldr|mpd)$/iu;
const WORLD_FILE = /\.zip$/iu;
export const BLUEBRICK_MAP_FILE = /\.bbm$/iu;

export function chosenFileKind(name: string): ChosenFileKind {
  if (MODEL_FILE.test(name)) return "model";
  return WORLD_FILE.test(name) ? "world" : "other";
}
