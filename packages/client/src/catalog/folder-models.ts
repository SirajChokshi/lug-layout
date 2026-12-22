export interface FolderFile {
  readonly path: string;
  readonly bytes: Uint8Array;
}

export interface FolderModel {
  readonly bytes: Uint8Array;
  readonly linked: ReadonlyArray<string>;
}

export interface FolderIndex {
  lookup(from: string, reference: string): FolderFile | null;
}

interface Section {
  readonly name: string | null;
  readonly lines: ReadonlyArray<string>;
}

interface DiskFile {
  readonly path: string;
  readonly text: string;
  readonly sections: ReadonlyArray<Section>;
}

interface Binding {
  readonly file: DiskFile;
  readonly section: number;
  readonly name: string;
}

interface Reference {
  readonly prefix: string;
  readonly name: string;
}

const LINKABLE = /\.(?:ldr|mpd|dat)$/iu;
const MODEL_TEXT = /\.(?:ldr|mpd)$/iu;
const LINE_BREAK = /(?<=\n)/u;
const FILE_META = /^\s*0\s+FILE\s+(.+?)\s*$/iu;
const NOFILE_META = /^\s*0\s+NOFILE\s*$/iu;
const SUBFILE = /^(\s*1\s+(?:\S+\s+){13})(\S.*?)\s*$/u;
const CLUB_NAMESPACE = "brr-club/";
const CHUNK = 8192;

function latin1(bytes: Uint8Array): string {
  let text = "";
  for (let at = 0; at < bytes.length; at += CHUNK) {
    text += String.fromCharCode(...bytes.subarray(at, at + CHUNK));
  }
  return text;
}

function latin1Bytes(text: string): Uint8Array {
  return Uint8Array.from(text, (char) => char.charCodeAt(0));
}

function normalized(reference: string): string {
  return reference.trim().replaceAll("\\", "/").toLowerCase();
}

function body(line: string): string {
  return line.replace(/\r?\n$/u, "");
}

function lineEnding(line: string): string {
  const ending = line.slice(body(line).length);
  return ending === "" ? "\n" : ending;
}

function referenceOf(line: string): Reference | null {
  const match = SUBFILE.exec(body(line));
  return match?.[1] === undefined || match[2] === undefined
    ? null
    : { prefix: match[1], name: match[2] };
}

function sectionsOf(text: string): ReadonlyArray<Section> {
  const sections: Array<{ name: string | null; lines: string[] }> = [];
  for (const line of text.split(LINE_BREAK)) {
    if (line === "") continue;
    const name = FILE_META.exec(body(line))?.[1] ?? null;
    const current = sections.at(-1);
    if (name !== null || current === undefined) sections.push({ name, lines: [line] });
    else current.lines.push(line);
  }
  return sections;
}

function directoryOf(path: string): string {
  const at = path.lastIndexOf("/");
  return at < 0 ? "" : path.slice(0, at);
}

function basenameOf(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

function resolvedPath(directory: string, reference: string): string | null {
  const parts = directory === "" ? [] : directory.toLowerCase().split("/");
  for (const part of normalized(reference).split("/")) {
    if (part === "" || part === ".") continue;
    if (part !== "..") parts.push(part);
    else if (parts.length === 0) return null;
    else parts.pop();
  }
  return parts.join("/");
}

export function folderIndex(files: ReadonlyArray<FolderFile>, flat: boolean): FolderIndex {
  const byPath = new Map<string, FolderFile>();
  const byName = new Map<string, FolderFile | null>();
  for (const file of files) {
    if (!LINKABLE.test(file.path)) continue;
    byPath.set(file.path.toLowerCase(), file);
    const name = basenameOf(file.path).toLowerCase();
    byName.set(name, byName.has(name) ? null : file);
  }
  return {
    lookup(from, reference) {
      const path = resolvedPath(directoryOf(from), reference);
      const exact = path === null ? undefined : byPath.get(path);
      if (exact !== undefined || !flat) return exact ?? null;
      return byName.get(basenameOf(normalized(reference))) ?? null;
    },
  };
}

function ownSection(file: DiskFile, reference: string): number | null {
  const wanted = normalized(reference);
  const at = file.sections.findIndex(
    (section) => section.name !== null && normalized(section.name) === wanted,
  );
  return at < 0 ? null : at;
}

function bindingKey(file: DiskFile, section: number): string {
  return `${file.path}\u0000${String(section)}`;
}

class Assembly {
  readonly order: Binding[] = [];
  readonly linked = new Set<string>();
  private readonly byName = new Map<string, Binding>();
  private readonly bySection = new Map<string, Binding>();
  private readonly renames = new Map<string, Map<number, string>>();
  private serial = 0;

  constructor(
    readonly root: DiskFile,
    private readonly index: FolderIndex,
    private readonly read: (file: FolderFile) => DiskFile,
  ) {
    root.sections.forEach((section, at) => {
      const binding = { file: root, section: at, name: section.name ?? basenameOf(root.path) };
      if (section.name !== null) this.byName.set(normalized(section.name), binding);
      this.bySection.set(bindingKey(root, at), binding);
      this.order.push(binding);
    });
  }

  walk(): void {
    for (let at = 0; at < this.order.length; at += 1) {
      const binding = this.order[at];
      if (binding !== undefined) this.follow(binding);
    }
  }

  private follow(binding: Binding): void {
    const lines = binding.file.sections[binding.section]?.lines ?? [];
    lines.forEach((line, lineAt) => {
      const reference = referenceOf(line);
      if (reference === null) return;
      const target = this.targetOf(binding.file, reference.name);
      if (target === null || normalized(target.name) === normalized(reference.name)) return;
      const id = bindingKey(binding.file, binding.section);
      const edits = this.renames.get(id) ?? new Map<number, string>();
      edits.set(lineAt, target.name);
      this.renames.set(id, edits);
    });
  }

  private targetOf(file: DiskFile, reference: string): Binding | null {
    const own = ownSection(file, reference);
    if (own !== null) return this.bySection.get(bindingKey(file, own)) ?? null;
    const found = this.index.lookup(file.path, reference);
    if (found === null || found.path === file.path) return null;
    const sibling = this.read(found);
    if (sibling !== this.root) this.linked.add(sibling.path);
    return this.embed(sibling, ownSection(sibling, reference) ?? 0, reference);
  }

  private claim(file: DiskFile, section: number, wanted: string): void {
    if (this.bySection.has(bindingKey(file, section))) return;
    const name =
      this.byName.get(normalized(wanted)) === undefined
        ? wanted
        : `${CLUB_NAMESPACE}${String((this.serial += 1))}/${basenameOf(wanted)}`;
    const binding = { file, section, name };
    this.byName.set(normalized(name), binding);
    this.bySection.set(bindingKey(file, section), binding);
    this.order.push(binding);
  }

  private embed(file: DiskFile, section: number, wanted: string): Binding | null {
    this.claim(file, section, wanted);
    file.sections.forEach((other, at) => {
      if (other.name !== null) this.claim(file, at, other.name);
    });
    return this.bySection.get(bindingKey(file, section)) ?? null;
  }

  private linesOf(binding: Binding): string[] {
    const section = binding.file.sections[binding.section];
    if (section === undefined) return [];
    const edits = this.renames.get(bindingKey(binding.file, binding.section));
    const lines = section.lines.map((line, at) => {
      const renamed = edits?.get(at);
      const reference = referenceOf(line);
      if (renamed === undefined || reference === null) return `${body(line)}${lineEnding(line)}`;
      return `${reference.prefix}${renamed}${lineEnding(line)}`;
    });
    if (binding.file !== this.root) {
      if (section.name === null) lines.unshift(`0 FILE ${binding.name}\n`);
      else lines[0] = `0 FILE ${binding.name}\n`;
    }
    return lines;
  }

  model(): FolderModel {
    const embedded = this.order.filter((binding) => binding.file !== this.root);
    if (embedded.length === 0) return { bytes: latin1Bytes(this.root.text), linked: [] };
    const edited = this.root.sections.some((_, at) => this.renames.has(bindingKey(this.root, at)));
    const head = edited
      ? this.order
          .filter((binding) => binding.file === this.root)
          .flatMap((binding) => this.linesOf(binding))
          .join("")
      : this.root.text;
    const joined = head === "" || head.endsWith("\n") ? head : `${head}\n`;
    const closing = NOFILE_META.test(body(joined.trimEnd().split("\n").at(-1) ?? ""))
      ? ""
      : "0 NOFILE\n";
    const tail = embedded
      .map((binding) => {
        const lines = this.linesOf(binding);
        const last = lines.at(-1);
        return last !== undefined && NOFILE_META.test(body(last))
          ? lines.join("")
          : `${lines.join("")}0 NOFILE\n`;
      })
      .join("");
    return { bytes: latin1Bytes(`${joined}${closing}${tail}`), linked: [...this.linked] };
  }
}

export function folderModels(
  files: ReadonlyArray<FolderFile>,
  flat = false,
): ReadonlyMap<string, FolderModel> {
  const index = folderIndex(files, flat);
  const cache = new Map<string, DiskFile>();
  const read = (file: FolderFile): DiskFile => {
    const known = cache.get(file.path);
    if (known !== undefined) return known;
    const text = latin1(file.bytes);
    const parsed = { path: file.path, text, sections: sectionsOf(text) };
    cache.set(file.path, parsed);
    return parsed;
  };
  const models = new Map<string, FolderModel>();
  for (const file of files) {
    if (!MODEL_TEXT.test(file.path)) continue;
    const assembly = new Assembly(read(file), index, read);
    assembly.walk();
    models.set(file.path, assembly.model());
  }
  return models;
}
