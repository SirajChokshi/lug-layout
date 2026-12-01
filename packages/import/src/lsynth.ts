import type { ModelRead } from "./brick-compiler.ts";
import { normalizeReference, sectionList, type MpdSection } from "./custom-parts.ts";

const SUBFILE_LINE = "1";
const META_LINE = "0";
const SUBFILE_NUMBER_COUNT = 12;
const SUBFILE_REFERENCE_TOKEN = 2 + SUBFILE_NUMBER_COUNT;
const INHERIT_COLOR = 16;
const MAX_SUBMODEL_DEPTH = 32;
const NO_ELEMENT = -1;
const LSYNTH_WORD = /(?:^|[^a-z])lsynth(?:[^a-z]|$)/iu;
const KEYWORDS_META = /^0\s+!KEYWORDS\s/iu;
const QUOTED = /"([^"]+)"/u;
const DESCRIPTION_PREFIX = /^(?:\/\/\s*)?~?LSynth\s+/iu;

export interface LsynthSegment {
  readonly partId: string;
  readonly ldrawColor: number;
  readonly instances: number;
}

export interface LsynthElementLine {
  readonly label: string;
  readonly ldrawColor: number;
  readonly count: number;
  readonly segments: ReadonlyArray<LsynthSegment>;
}

export interface LsynthInstances {
  readonly labels: ReadonlyArray<string>;
  readonly colors: ReadonlyArray<number>;
  readonly instanceElement: Int32Array;
}

type InstanceRead = Pick<ModelRead, "parts" | "inlineParts" | "instancePart" | "instanceColor">;

interface SynthBlock {
  readonly type: string;
  readonly colorToken: string | undefined;
  readonly begin: number;
  readonly end: number;
  readonly regions: ReadonlyArray<readonly [number, number]>;
}

interface Subfile {
  readonly color: number;
  readonly reference: string;
}

function tokensOf(line: string): ReadonlyArray<string> {
  return line.trim().split(/\s+/u);
}

function parseColor(token: string): number | null {
  const hex = /^0x([0-9a-f]+)$/iu.exec(token);
  const value = hex ? Number.parseInt(hex[1] ?? "", 16) : Number(token);
  return Number.isInteger(value) && value >= 0 ? value : null;
}

function subfileOf(line: string): Subfile | null {
  const tokens = tokensOf(line);
  if (tokens[0] !== SUBFILE_LINE || tokens.length <= SUBFILE_REFERENCE_TOKEN) return null;
  const color = parseColor(tokens[1] ?? "");
  const numbers = tokens.slice(2, SUBFILE_REFERENCE_TOKEN).map(Number);
  if (color === null || !numbers.every(Number.isFinite)) return null;
  const reference = normalizeReference(tokens.slice(SUBFILE_REFERENCE_TOKEN).join(" "));
  return reference === "" ? null : { color, reference };
}

function synthWords(line: string): ReadonlyArray<string> | null {
  const tokens = tokensOf(line);
  return tokens[0] === META_LINE && tokens[1]?.toUpperCase() === "SYNTH" ? tokens.slice(2) : null;
}

function synthBlocks(lines: ReadonlyArray<string>): ReadonlyArray<SynthBlock> {
  const blocks: SynthBlock[] = [];
  let open: { type: string; colorToken: string | undefined; begin: number } | null = null;
  let regions: Array<readonly [number, number]> = [];
  let regionStart = NO_ELEMENT;
  lines.forEach((line, at) => {
    const words = synthWords(line);
    if (words === null) return;
    const [first = "", second = ""] = words.map((word) => word.toUpperCase());
    if (first === "BEGIN") {
      open = { type: words[1] ?? "", colorToken: words[2], begin: at };
      regions = [];
      regionStart = NO_ELEMENT;
    } else if (first === "SYNTHESIZED" && second === "BEGIN" && open !== null) {
      regionStart = at;
    } else if (first === "SYNTHESIZED" && second === "END" && regionStart !== NO_ELEMENT) {
      regions.push([regionStart, at]);
      regionStart = NO_ELEMENT;
    } else if (first === "END" && open !== null) {
      if (regionStart === NO_ELEMENT) blocks.push({ ...open, end: at, regions });
      open = null;
    }
  });
  return blocks;
}

function isLsynthPart(section: MpdSection): boolean {
  return section.lines.some((line) => KEYWORDS_META.test(line.trim()) && LSYNTH_WORD.test(line));
}

function lsynthDescription(section: MpdSection): string {
  for (const line of section.lines.slice(1)) {
    const tokens = tokensOf(line);
    const text = tokens.slice(1).join(" ");
    if (tokens[0] !== META_LINE || text.startsWith("!") || !LSYNTH_WORD.test(text)) continue;
    return QUOTED.exec(text)?.[1] ?? text.replace(DESCRIPTION_PREFIX, "");
  }
  return section.name ?? "";
}

function blockAt(blocks: ReadonlyArray<SynthBlock>, at: number): SynthBlock | null {
  return blocks.find((block) => block.begin < at && at < block.end) ?? null;
}

function inRegion(block: SynthBlock, at: number): boolean {
  return block.regions.some(([from, to]) => from < at && at < to);
}

class InstanceWalk {
  private next = 0;
  private aligned = true;
  private readonly labels: string[] = [];
  private readonly colors: number[] = [];
  private readonly partCounts: Array<Map<string, number>> = [];
  private readonly instanceElement: Int32Array;
  private readonly named = new Map<string, MpdSection>();
  private readonly inline: ReadonlySet<string>;
  private readonly lsynthParts = new Map<string, string>();

  constructor(
    sections: ReadonlyArray<MpdSection>,
    private readonly read: InstanceRead,
  ) {
    this.instanceElement = new Int32Array(read.instancePart.length).fill(NO_ELEMENT);
    for (const section of sections) {
      if (section.name !== null) this.named.set(section.name, section);
    }
    this.inline = new Set(read.inlineParts.map((part) => part.inline));
    for (const [name, section] of this.named) {
      if (this.inline.has(name) && isLsynthPart(section)) {
        this.lsynthParts.set(name, lsynthDescription(section));
      }
    }
  }

  result(): LsynthInstances | null {
    if (!this.aligned || this.next !== this.read.instancePart.length) return null;
    const labels = this.labels.map((label, element) => {
      const counts = [...(this.partCounts[element] ?? new Map<string, number>())];
      const [mostUsed] = counts.toSorted(([, a], [, b]) => b - a);
      return label !== "" ? label : (this.lsynthParts.get(mostUsed?.[0] ?? "") ?? "");
    });
    return { labels, colors: this.colors, instanceElement: this.instanceElement };
  }

  visit(section: MpdSection, color: number, depth: number): void {
    if (depth > MAX_SUBMODEL_DEPTH || !this.aligned) return;
    const blocks = synthBlocks(section.lines);
    const blockElements = new Map<SynthBlock, number>();
    let run = NO_ELEMENT;
    section.lines.forEach((line, at) => {
      const subfile = subfileOf(line);
      if (subfile === null || !this.aligned) return;
      const childColor = subfile.color === INHERIT_COLOR ? color : subfile.color;
      const child = this.named.get(subfile.reference);
      if (child !== undefined && !this.inline.has(subfile.reference)) {
        run = NO_ELEMENT;
        this.visit(child, childColor, depth + 1);
        return;
      }
      const instance = this.instance(subfile.reference, childColor);
      if (instance === null) return;
      const block = blockAt(blocks, at);
      const lsynth = this.lsynthParts.has(subfile.reference);
      if (block !== null && (inRegion(block, at) || lsynth)) {
        const element =
          blockElements.get(block) ??
          this.element(block.type, blockColor(block, color, childColor));
        blockElements.set(block, element);
        this.assign(instance, element, subfile.reference);
        run = NO_ELEMENT;
        return;
      }
      if (!lsynth) {
        run = NO_ELEMENT;
        return;
      }
      if (run === NO_ELEMENT) run = this.element("", childColor);
      this.assign(instance, run, subfile.reference);
    });
  }

  private instance(reference: string, color: number): number | null {
    const at = this.next++;
    const part = this.read.parts[this.read.instancePart[at] ?? -1];
    if (part !== reference || this.read.instanceColor[at] !== color) {
      this.aligned = false;
      return null;
    }
    return at;
  }

  private element(label: string, color: number): number {
    this.labels.push(label);
    this.colors.push(color);
    this.partCounts.push(new Map());
    return this.labels.length - 1;
  }

  private assign(instance: number, element: number, reference: string): void {
    this.instanceElement[instance] = element;
    const counts = this.partCounts[element];
    counts?.set(reference, (counts.get(reference) ?? 0) + 1);
  }
}

function blockColor(block: SynthBlock, inherited: number, segment: number): number {
  const parsed = block.colorToken === undefined ? null : parseColor(block.colorToken);
  if (parsed === null) return segment;
  return parsed === INHERIT_COLOR ? inherited : parsed;
}

export function lsynthInstances(text: string, read: InstanceRead): LsynthInstances | null {
  const sections = sectionList(text);
  const [main] = sections;
  if (main === undefined) return null;
  const walk = new InstanceWalk(sections, read);
  walk.visit(main, INHERIT_COLOR, 0);
  return walk.result();
}

export function lsynthElementLines(
  instances: LsynthInstances | null,
  partIdOf: (instance: number) => string | null,
  colors: ArrayLike<number>,
): ReadonlyArray<LsynthElementLine> {
  if (instances === null) return [];
  const segments = instances.labels.map(() => new Map<string, LsynthSegment>());
  instances.instanceElement.forEach((element, instance) => {
    const partId = element === NO_ELEMENT ? null : partIdOf(instance);
    const tally = segments[element];
    if (partId === null || tally === undefined) return;
    const ldrawColor = colors[instance] ?? INHERIT_COLOR;
    const key = `${partId}\u0000${ldrawColor}`;
    tally.set(key, { partId, ldrawColor, instances: (tally.get(key)?.instances ?? 0) + 1 });
  });
  const lines = new Map<string, LsynthElementLine>();
  instances.labels.forEach((label, element) => {
    const drawn = [...(segments[element]?.values() ?? [])];
    const ldrawColor = instances.colors[element] ?? INHERIT_COLOR;
    if (drawn.length === 0) return;
    const key = `${label}\u0000${ldrawColor}`;
    const merged = new Map(
      (lines.get(key)?.segments ?? []).map((segment) => [
        `${segment.partId}\u0000${segment.ldrawColor}`,
        segment,
      ]),
    );
    for (const segment of drawn) {
      const at = `${segment.partId}\u0000${segment.ldrawColor}`;
      const before = merged.get(at)?.instances ?? 0;
      merged.set(at, { ...segment, instances: before + segment.instances });
    }
    lines.set(key, {
      label,
      ldrawColor,
      count: (lines.get(key)?.count ?? 0) + 1,
      segments: [...merged.values()],
    });
  });
  return [...lines.values()];
}
