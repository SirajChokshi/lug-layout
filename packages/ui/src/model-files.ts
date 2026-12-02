import type { IEditor } from "@brr/client";

export const MODEL_FILE_ACCEPT = ".io,.ldr,.mpd";
export const LAYOUT_FILE_ACCEPT = ".ldr,.mpd";
export const BLUEBRICK_FILE_ACCEPT = ".bbm";
const MODEL_FILE = /\.(?:io|ldr|mpd)$/iu;
const BLUEBRICK_FILE = /\.bbm$/iu;

export function modelFiles(files: Iterable<File>): File[] {
  return [...files].filter((file) => MODEL_FILE.test(file.name));
}

export async function importModelFiles(editor: IEditor, files: Iterable<File>): Promise<boolean> {
  let imported = false;
  for (const file of modelFiles(files)) {
    imported = await editor.importModelFile({
      name: file.name,
      bytes: new Uint8Array(await file.arrayBuffer()),
    });
  }
  return imported;
}

export function blueBrickFile(files: Iterable<File>): File | null {
  return [...files].find((file) => BLUEBRICK_FILE.test(file.name)) ?? null;
}

export async function openBlueBrickFile(editor: IEditor, file: File): Promise<boolean> {
  return editor.openBlueBrickFile({
    name: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
  });
}

export function carriesFiles(event: globalThis.DragEvent): boolean {
  return event.dataTransfer?.types.includes("Files") ?? false;
}
