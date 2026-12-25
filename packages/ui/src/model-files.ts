import {
  BLUEBRICK_MAP_FILE,
  type ChosenFile,
  type IEditor,
  type ImportedFiles,
  type ModelFileInput,
} from "@brr/client";

export { LAYOUT_FILE_ACCEPT, MODEL_FILE_ACCEPT } from "@brr/client";

export const BLUEBRICK_FILE_ACCEPT = ".bbm";

function chosenFile(file: File, folder: boolean): ChosenFile {
  return {
    name: file.name,
    read: async () => new Uint8Array(await file.arrayBuffer()),
    ...(folder ? { folder } : {}),
  };
}

export function chosenFiles(files: Iterable<File>): ReadonlyArray<ChosenFile> {
  return [...files].map((file) => chosenFile(file, false));
}

export function importModelFiles(
  editor: IEditor,
  files: Iterable<File>,
  fromKeyboard = editor.keyboardPickNow(),
): Promise<ImportedFiles> {
  return editor.importModelFiles(chosenFiles(files), fromKeyboard);
}

function isDirectory(item: DataTransferItem | undefined): boolean {
  return item?.kind === "file" && item.webkitGetAsEntry()?.isDirectory === true;
}

export function droppedFiles(
  transfer: DataTransfer,
): ReadonlyArray<{ readonly file: File; readonly chosen: ChosenFile }> {
  const items = [...transfer.items].filter((item) => item.kind === "file");
  return [...transfer.files].map((file, at) => ({
    file,
    chosen: chosenFile(file, isDirectory(items[at])),
  }));
}

export function blueBrickFile(files: Iterable<File>): File | null {
  return [...files].find((file) => BLUEBRICK_MAP_FILE.test(file.name)) ?? null;
}

export async function openChosenFile(
  editor: IEditor,
  file: File,
  open: (chosen: ModelFileInput) => Promise<boolean>,
): Promise<boolean> {
  let buffer: ArrayBuffer;
  try {
    buffer = await file.arrayBuffer();
  } catch (error) {
    editor.reportUnreadFile(file.name, error);
    return false;
  }
  return open({ name: file.name, bytes: new Uint8Array(buffer) });
}

export function openBlueBrickFile(editor: IEditor, file: File): Promise<boolean> {
  return openChosenFile(editor, file, (map) => editor.openBlueBrickFile(map));
}

export function carriesFiles(event: globalThis.DragEvent): boolean {
  return event.dataTransfer?.types.includes("Files") ?? false;
}
