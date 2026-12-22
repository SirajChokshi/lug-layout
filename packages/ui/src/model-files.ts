import type { ChosenFile, IEditor, ImportedFiles } from "@brr/client";

export { LAYOUT_FILE_ACCEPT, MODEL_FILE_ACCEPT } from "@brr/client";

export const BLUEBRICK_FILE_ACCEPT = ".bbm";
const BLUEBRICK_FILE = /\.bbm$/iu;

function chosenFile(file: File, folder: boolean): ChosenFile {
  return {
    name: file.name,
    read: async () => new Uint8Array(await file.arrayBuffer()),
    ...(folder ? { folder } : {}),
  };
}

export function importModelFiles(editor: IEditor, files: Iterable<File>): Promise<ImportedFiles> {
  return editor.importModelFiles([...files].map((file) => chosenFile(file, false)));
}

function isDirectory(item: DataTransferItem | undefined): boolean {
  return item?.kind === "file" && item.webkitGetAsEntry()?.isDirectory === true;
}

export function importDroppedFiles(
  editor: IEditor,
  transfer: DataTransfer,
): Promise<ImportedFiles> {
  const items = [...transfer.items].filter((item) => item.kind === "file");
  return editor.importModelFiles(
    [...transfer.files].map((file, at) => chosenFile(file, isDirectory(items[at]))),
  );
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
