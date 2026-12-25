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
  readonly bytes: Uint8Array;
  readonly text: string;
  readonly sections: ReadonlyArray<Section>;
  readonly named: ReadonlyMap<string, number>;
  readonly references: ReadonlyArray<ReadonlyArray<string | null>>;
}

interface Binding {
  readonly file: DiskFile;
  readonly section: number;
  name: string;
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
const utf8Strict = new TextDecoder("utf-8", { fatal: true });
const CHUNK = 8192;

function latin1(bytes: Uint8Array): string {
  const chunks: string[] = [];
  for (let at = 0; at < bytes.length; at += CHUNK) {
    chunks.push(String.fromCharCode(...bytes.subarray(at, at + CHUNK)));
  }
  return chunks.join("");
}

function latin1Bytes(text: string): Uint8Array {
  const bytes = new Uint8Array(text.length);
  for (let at = 0; at < text.length; at += 1) bytes[at] = text.charCodeAt(at);
  return bytes;
}

function normalized(reference: string): string {
  return reference.trim().replaceAll("\\", "/").toLowerCase();
}

const utf8 = new TextEncoder();
const BOM = "\u00ef\u00bb\u00bf";

function folderKey(path: string, form: "NFC" | "NFD" = "NFC"): string {
  return latin1(utf8.encode(path.toLowerCase().normalize(form)));
}

function referenceKey(reference: string): string {
  const raw = reference.trim().replaceAll("\\", "/");
  try {
    return latin1(utf8.encode(utf8Strict.decode(latin1Bytes(raw)).toLowerCase().normalize("NFC")));
  } catch {
    return raw.toLowerCase();
  }
}

function body(line: string): string {
  return line.replace(/\r?\n$/u, "");
}

function lineEnding(line: string): string {
  const ending = line.slice(body(line).length);
  return ending === "" ? "\n" : ending;
}

function referenceOf(line: string): Reference | null {
  const text = withoutBom(body(line));
  if (text.trimStart().charCodeAt(0) !== 49) return null;
  const match = SUBFILE.exec(text);
  return match?.[1] === undefined || match[2] === undefined
    ? null
    : { prefix: `${line.startsWith(BOM) ? BOM : ""}${match[1]}`, name: match[2] };
}

function withoutBom(line: string): string {
  return line.startsWith(BOM) ? line.slice(BOM.length) : line;
}

function metaCandidate(line: string): boolean {
  line = withoutBom(line);
  return line.slice(0, 16).toUpperCase().includes("FILE");
}

function sectionsOf(text: string): ReadonlyArray<Section> {
  const sections: Array<{ name: string | null; lines: string[] }> = [];
  for (const line of text.split(LINE_BREAK)) {
    if (line === "") continue;
    const name = metaCandidate(line) ? (FILE_META.exec(body(withoutBom(line)))?.[1] ?? null) : null;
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
  const parts = directory === "" ? [] : folderKey(directory).split("/");
  for (const part of referenceKey(reference).split("/")) {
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
  const memo = new Map<string, Map<string, FolderFile | null>>();
  for (const file of files) {
    if (!LINKABLE.test(file.path)) continue;
    byPath.set(folderKey(file.path), file);
    const decomposed = folderKey(file.path, "NFD");
    if (decomposed !== folderKey(file.path)) byPath.set(decomposed, file);
    if ([...file.path].every((char) => char.charCodeAt(0) <= 0xff)) {
      const legacy = file.path.toLowerCase();
      if (!byPath.has(legacy)) byPath.set(legacy, file);
    }
    const name = folderKey(basenameOf(file.path));
    byName.set(name, byName.has(name) ? null : file);
  }
  const find = (directory: string, reference: string): FolderFile | null => {
    const path = resolvedPath(directory, reference);
    const exact = path === null ? undefined : byPath.get(path);
    if (exact !== undefined || !flat) return exact ?? null;
    return byName.get(basenameOf(referenceKey(reference))) ?? null;
  };
  return {
    lookup(from, reference) {
      const directory = directoryOf(from);
      let seen = memo.get(directory);
      if (seen === undefined) {
        seen = new Map();
        memo.set(directory, seen);
      }
      const known = seen.get(reference);
      if (known !== undefined) return known;
      const found = find(directory, reference);
      seen.set(reference, found);
      return found;
    },
  };
}

const DRAWN = /^\s*[1-5](\s|$)/u;

function mainSection(file: DiskFile): number {
  const [preamble, next] = file.sections;
  return preamble?.name === null &&
    next !== undefined &&
    !preamble.lines.some((line) => DRAWN.test(withoutBom(line)))
    ? 1
    : 0;
}

function ownSection(file: DiskFile, reference: string): number | null {
  return file.named.size === 0 ? null : (file.named.get(normalized(reference)) ?? null);
}

function namedSections(sections: ReadonlyArray<Section>): ReadonlyMap<string, number> {
  const named = new Map<string, number>();
  sections.forEach((section, at) => {
    if (section.name === null) return;
    const key = normalized(section.name);
    if (!named.has(key)) named.set(key, at);
  });
  return named;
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
  private readonly targets = new Map<DiskFile, Map<string, Binding | null>>();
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
    this.isolateLibraryNames();
  }

  private isolateLibraryNames(): void {
    const library = new Set<string>();
    for (const binding of this.order) {
      const targets = this.targets.get(binding.file);
      for (const name of binding.file.references[binding.section] ?? []) {
        if (name !== null && targets?.get(name) === null) library.add(normalized(name));
      }
    }
    let moved = false;
    for (const binding of this.order) {
      const key = normalized(binding.name);
      if (!library.has(key) || this.byName.get(key) !== binding) continue;
      this.byName.delete(key);
      binding.name = this.privateName(binding.name);
      this.byName.set(normalized(binding.name), binding);
      moved = true;
    }
    if (!moved) return;
    this.renames.clear();
    for (const binding of this.order) this.follow(binding);
  }

  private privateName(name: string): string {
    return `${CLUB_NAMESPACE}${String((this.serial += 1))}/${basenameOf(name)}`;
  }

  private follow(binding: Binding): void {
    const lines = binding.file.sections[binding.section]?.lines ?? [];
    const file = binding.file;
    let targets = this.targets.get(file);
    if (targets === undefined) {
      targets = new Map();
      this.targets.set(file, targets);
    }
    for (let lineAt = 0; lineAt < lines.length; lineAt += 1) {
      const name = this.referenceName(file, binding.section, lineAt);
      if (name === null) continue;
      let target = targets.get(name);
      if (target === undefined) {
        target = this.targetOf(file, name);
        targets.set(name, target);
      }
      if (target === null || normalized(target.name) === normalized(name)) continue;
      const id = bindingKey(file, binding.section);
      const edits = this.renames.get(id) ?? new Map<number, string>();
      edits.set(lineAt, target.name);
      this.renames.set(id, edits);
    }
  }

  private referenceName(file: DiskFile, section: number, lineAt: number): string | null {
    return file.references[section]?.[lineAt] ?? null;
  }

  private targetOf(file: DiskFile, reference: string): Binding | null {
    const own = ownSection(file, reference);
    if (own !== null) return this.bySection.get(bindingKey(file, own)) ?? null;
    const found = this.index.lookup(file.path, reference);
    if (found === null || found.path === file.path) return null;
    const sibling = this.read(found);
    if (sibling !== this.root) this.linked.add(sibling.path);
    return this.embed(sibling, ownSection(sibling, reference) ?? mainSection(sibling), reference);
  }

  private claim(file: DiskFile, section: number, wanted: string, internal: boolean): void {
    if (this.bySection.has(bindingKey(file, section))) return;
    const name =
      !internal && this.byName.get(normalized(wanted)) === undefined
        ? wanted
        : this.privateName(wanted);
    const binding = { file, section, name };
    this.byName.set(normalized(name), binding);
    this.bySection.set(bindingKey(file, section), binding);
    this.order.push(binding);
  }

  private embed(file: DiskFile, section: number, wanted: string): Binding | null {
    this.claim(file, section, wanted, false);
    file.sections.forEach((other, at) => {
      if (other.name !== null) this.claim(file, at, other.name, true);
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
    if (binding.file === this.root && section.name !== null && binding.name !== section.name) {
      lines[0] = `${lines[0]?.startsWith(BOM) ? BOM : ""}0 FILE ${binding.name}${lineEnding(section.lines[0] ?? "")}`;
    } else if (binding.file !== this.root) {
      if (section.name === null) {
        lines[0] = withoutBom(lines[0] ?? "");
        lines.unshift(`0 FILE ${binding.name}\n`);
      } else lines[0] = `0 FILE ${binding.name}\n`;
    }
    return lines;
  }

  model(): FolderModel {
    const embedded = this.order.filter((binding) => binding.file !== this.root);
    if (embedded.length === 0) return { bytes: this.root.bytes, linked: [] };
    const edited = this.order.some(
      (binding) =>
        binding.file === this.root &&
        (this.renames.has(bindingKey(this.root, binding.section)) ||
          (this.root.sections[binding.section]?.name ?? binding.name) !== binding.name),
    );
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

function diskFile(file: FolderFile): DiskFile {
  const text = latin1(file.bytes);
  const sections = sectionsOf(text);
  return {
    path: file.path,
    bytes: file.bytes,
    text,
    sections,
    named: namedSections(sections),
    references: sections.map((section) =>
      section.lines.map((line) => referenceOf(line)?.name ?? null),
    ),
  };
}

function stitched(file: FolderFile, index: FolderIndex, read: (file: FolderFile) => DiskFile) {
  const assembly = new Assembly(read(file), index, read);
  assembly.walk();
  return assembly.model();
}

function reader(): (file: FolderFile) => DiskFile {
  const cache = new Map<string, DiskFile>();
  return (file) => {
    const known = cache.get(file.path);
    if (known !== undefined) return known;
    const parsed = diskFile(file);
    cache.set(file.path, parsed);
    return parsed;
  };
}

export async function folderModelsInTurns(
  files: ReadonlyArray<FolderFile>,
  nextTurn: () => Promise<void>,
  flat = false,
): Promise<ReadonlyMap<string, FolderModel>> {
  const index = folderIndex(files, flat);
  const read = reader();
  const models = new Map<string, FolderModel>();
  for (const file of files) {
    if (!MODEL_TEXT.test(file.path)) continue;
    models.set(file.path, stitched(file, index, read));
    await nextTurn();
  }
  return models;
}
