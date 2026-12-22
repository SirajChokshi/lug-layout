import type { ChosenFile, ClubFolderFile, IClubLibrary, IEditor, ImportedFiles } from "@brr/client";

export { LAYOUT_FILE_ACCEPT, MODEL_FILE_ACCEPT } from "@brr/client";

export const BLUEBRICK_FILE_ACCEPT = ".bbm";
const BLUEBRICK_FILE = /\.bbm$/iu;

function chosenFiles(files: Iterable<File>): ChosenFile[] {
  return [...files].map((file) => ({
    name: file.name,
    read: async () => new Uint8Array(await file.arrayBuffer()),
  }));
}

export function importModelFiles(editor: IEditor, files: Iterable<File>): Promise<ImportedFiles> {
  return editor.importModelFiles(chosenFiles(files));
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

const NO_FOLDER_PICKING =
  "This browser can't open a folder; drop the folder on the canvas, or choose the model files with Import a model file…";

function clubFile(path: string, file: () => Promise<File>): ClubFolderFile {
  return {
    path,
    read: async () => new Uint8Array(await (await file()).arrayBuffer()),
  };
}

export function openClubFiles(club: IClubLibrary, files: Iterable<File>): Promise<void> {
  const given = [...files];
  const chosen = given.filter((file) => file.webkitRelativePath !== "");
  if (chosen.length === 0) {
    if (given.length > 0) club.refuse(NO_FOLDER_PICKING);
    return Promise.resolve();
  }
  const folder = chosen[0]?.webkitRelativePath.split("/")[0] ?? "";
  return club.open(
    folder,
    chosen.map((file) =>
      clubFile(file.webkitRelativePath.slice(folder.length + 1), () => Promise.resolve(file)),
    ),
  );
}

function children(directory: FileSystemDirectoryEntry): Promise<FileSystemEntry[]> {
  const reader = directory.createReader();
  const all: FileSystemEntry[] = [];
  return new Promise((resolve, reject) => {
    const next = (): void => {
      reader.readEntries((batch) => {
        if (batch.length === 0) {
          resolve(all);
          return;
        }
        all.push(...batch);
        next();
      }, reject);
    };
    next();
  });
}

function entryFile(entry: FileSystemFileEntry): Promise<File> {
  return new Promise((resolve, reject) => entry.file(resolve, reject));
}

function isDirectory(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
  return "createReader" in entry;
}

function isFile(entry: FileSystemEntry): entry is FileSystemFileEntry {
  return "file" in entry;
}

async function walked(
  directory: FileSystemDirectoryEntry,
  prefix: string,
): Promise<ClubFolderFile[]> {
  const found: ClubFolderFile[] = [];
  for (const entry of await children(directory)) {
    const path = `${prefix}${entry.name}`;
    if (isDirectory(entry)) found.push(...(await walked(entry, `${path}/`)));
    else if (isFile(entry)) found.push(clubFile(path, () => entryFile(entry)));
  }
  return found;
}

export function droppedFolder(event: globalThis.DragEvent): FileSystemDirectoryEntry | null {
  for (const item of event.dataTransfer?.items ?? []) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry();
    if (entry !== null && isDirectory(entry)) return entry;
  }
  return null;
}

export async function openDroppedFolder(
  club: IClubLibrary,
  directory: FileSystemDirectoryEntry,
): Promise<void> {
  await club.open(directory.name, await walked(directory, ""));
}

export function carriesFiles(event: globalThis.DragEvent): boolean {
  return event.dataTransfer?.types.includes("Files") ?? false;
}
