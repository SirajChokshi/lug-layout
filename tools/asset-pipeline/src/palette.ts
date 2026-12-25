import { FixtureModels, OmrErrata, Palette, PrimitiveConnectorTable } from "@brr/schema/bundle";
import { readFile } from "node:fs/promises";
import type { InputLock } from "./fetch-ldraw.ts";
import { readDecoded } from "./pin-file.ts";

const PRIMITIVE_FOLDER = "p/";

export async function readLock(path: string): Promise<InputLock> {
  return JSON.parse(await readFile(path, "utf8")) as InputLock;
}

export function readPalette(path: string): Promise<Palette> {
  return readDecoded(Palette, path);
}

export function readFixtureModels(path: string): Promise<FixtureModels> {
  return readDecoded(FixtureModels, path);
}

export function readOmrErrata(path: string): Promise<OmrErrata> {
  return readDecoded(OmrErrata, path);
}

export function readPrimitiveTable(path: string): Promise<PrimitiveConnectorTable> {
  return readDecoded(PrimitiveConnectorTable, path);
}

export function studPrimitives(table: PrimitiveConnectorTable): ReadonlyArray<string> {
  return table.primitives
    .filter((entry) => entry.stud === true)
    .map(({ file }) => {
      if (!file.startsWith(PRIMITIVE_FOLDER)) {
        throw new Error(`${file}: a stud primitive lives in ${PRIMITIVE_FOLDER}`);
      }
      return file.slice(PRIMITIVE_FOLDER.length);
    });
}
