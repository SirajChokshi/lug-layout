import type { ChosenFile, IEditor, ImportedFiles } from "@brr/client";

export { LAYOUT_FILE_ACCEPT, MODEL_FILE_ACCEPT } from "@brr/client";

export const BLUEBRICK_FILE_ACCEPT = ".bbm";
const BLUEBRICK_FILE = /\.bbm$/iu;

function chosenFiles(files: Iterable<File>): ChosenFile[] {
  return [...files].map((file) => ({
    name: file.name,
    read: async () => new Uint8Array(await file.arrayBuffer()),
  }));
}

export function importModelFiles(
  editor: IEditor,
  files: Iterable<File>,
  fromKeyboard = editor.keyboardPickNow(),
): Promise<ImportedFiles> {
  return editor.importModelFiles(chosenFiles(files), fromKeyboard);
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
