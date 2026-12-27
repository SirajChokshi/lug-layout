import {
  BLUEBRICK_MAP_FILE,
  type ChosenFile,
  type ClubFolderFile,
  type IClubLibrary,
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

export function openBlueBrickFile(
  editor: IEditor,
  file: File,
  beside: ReadonlyArray<string> = [],
): Promise<boolean> {
  return openChosenFile(editor, file, (map) => editor.openBlueBrickFile(map, beside));
}

export function openDroppedMap(editor: IEditor, files: ReadonlyArray<File>): boolean {
  const map = blueBrickFile(files);
  if (map === null) return false;
  const beside = files.filter((file) => file !== map).map((file) => file.name);
  void openBlueBrickFile(editor, map, beside);
  return true;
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

function isDirectoryEntry(entry: FileSystemEntry): entry is FileSystemDirectoryEntry {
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
    if (isDirectoryEntry(entry)) found.push(...(await walked(entry, `${path}/`)));
    else if (isFile(entry)) found.push(clubFile(path, () => entryFile(entry)));
  }
  return found;
}

export interface DroppedFolder {
  readonly folder: FileSystemDirectoryEntry;
  readonly others: ReadonlyArray<string>;
  readonly loose: ReadonlyArray<File>;
}

export function droppedFolder(event: globalThis.DragEvent): DroppedFolder | null {
  const folders: FileSystemDirectoryEntry[] = [];
  const loose: File[] = [];
  for (const item of event.dataTransfer?.items ?? []) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry();
    if (entry !== null && isDirectoryEntry(entry)) folders.push(entry);
    else {
      const file = item.getAsFile();
      if (file !== null) loose.push(file);
    }
  }
  const [folder, ...rest] = folders;
  return folder === undefined ? null : { folder, others: rest.map((other) => other.name), loose };
}

export async function openDroppedFolder(
  club: IClubLibrary,
  { folder, others }: DroppedFolder,
): Promise<void> {
  let files: ClubFolderFile[];
  try {
    files = await walked(folder, "");
  } catch (error) {
    club.refuse(
      `${folder.name} couldn't be read: ${error instanceof Error ? error.message : String(error)}`,
    );
    return;
  }
  await club.open(folder.name, files);
  if (others.length > 0) {
    club.refuse(
      `Only one club folder opens at a time; ${others.join(", ")} ${others.length === 1 ? "was" : "were"} left out`,
    );
  }
}

export function carriesFiles(event: globalThis.DragEvent): boolean {
  return event.dataTransfer?.types.includes("Files") ?? false;
}
