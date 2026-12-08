import type { ChosenFile, IEditor, ImportedFiles } from "@brr/client";

export { LAYOUT_FILE_ACCEPT, MODEL_FILE_ACCEPT } from "@brr/client";

export const BLUEBRICK_FILE_ACCEPT = ".bbm";

function chosenFiles(files: Iterable<File>): ChosenFile[] {
  return [...files].map((file) => ({
    name: file.name,
    read: async () => new Uint8Array(await file.arrayBuffer()),
  }));
}

export function importModelFiles(editor: IEditor, files: Iterable<File>): Promise<ImportedFiles> {
  return editor.importModelFiles(chosenFiles(files));
}

export function carriesFiles(event: globalThis.DragEvent): boolean {
  return event.dataTransfer?.types.includes("Files") ?? false;
}
