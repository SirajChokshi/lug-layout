import { ldrawFileText } from "@brr/catalog/ldraw-file-text";
import type { AssembledFileText, ChosenFileText } from "@brr/schema/bundle";
import type { ChosenFile } from "./chosen-files.ts";

const PART_FILE = /\.dat$/iu;
const LDRAW_MODEL_FILE = /\.(?:ldr|mpd)$/iu;

interface IPartFileAssembler {
  assemblePartFiles(
    files: ReadonlyArray<ChosenFileText>,
  ): Promise<ReadonlyArray<AssembledFileText>>;
}

interface ReadFile {
  readonly file: ChosenFile;
  readonly read: ChosenFileText;
}

function isPartFile(file: ChosenFile): boolean {
  return file.folder !== true && file.assembled !== true && PART_FILE.test(file.name);
}

async function readFile(file: ChosenFile): Promise<ReadFile | null> {
  const part = isPartFile(file);
  if (!part && (file.folder === true || !LDRAW_MODEL_FILE.test(file.name))) return null;
  const bytes = await file.read().catch(() => null);
  if (bytes === null) return null;
  return { file, read: { name: file.name, text: ldrawFileText(bytes), part } };
}

function assembled(file: ChosenFile, text: string): ChosenFile {
  const bytes = new TextEncoder().encode(text);
  return { name: file.name, assembled: true, read: () => Promise.resolve(bytes) };
}

export async function withPartFiles(
  files: ReadonlyArray<ChosenFile>,
  assembler: IPartFileAssembler,
): Promise<ReadonlyArray<ChosenFile>> {
  if (!files.some(isPartFile)) return files;
  const readable = (await Promise.all(files.map(readFile))).flatMap((entry) => entry ?? []);
  const answered = await assembler
    .assemblePartFiles(readable.map(({ read }) => read))
    .catch(() => null);
  if (answered === null) return files;
  const texts = new Map(answered.map(({ from, text }) => [readable[from]?.file, text]));
  const sent = new Set(readable.map(({ file }) => file));
  return files.flatMap((file) => {
    if (!sent.has(file)) return file;
    const text = texts.get(file);
    if (text === undefined) return [];
    return text === null ? file : assembled(file, text);
  });
}
