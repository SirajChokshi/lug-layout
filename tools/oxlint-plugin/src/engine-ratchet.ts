export interface EngineRatchet {
  readonly engineDirectories: ReadonlyArray<string>;
  readonly files: Readonly<Record<string, number>>;
  readonly imports: Readonly<Record<string, ReadonlyArray<string>>>;
}

export function importEdge(module: string, name: string): string {
  return `${module}#${name}`;
}

function stringList(value: unknown, where: string): ReadonlyArray<string> {
  if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
    throw new Error(`${where} must be a list of repository paths`);
  }
  return value;
}

function record(value: unknown, where: string): Readonly<Record<string, unknown>> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${where} must be an object keyed by repository path`);
  }
  return Object.fromEntries(Object.entries(value));
}

export function parseEngineRatchet(text: string, where: string): EngineRatchet {
  const json = record(JSON.parse(text), where);
  const files = Object.entries(record(json["files"], `${where} files`)).map(([path, lines]) => {
    if (typeof lines !== "number" || !Number.isSafeInteger(lines) || lines < 1) {
      throw new Error(`${where} files["${path}"] must be a line count`);
    }
    return [path, lines] as const;
  });
  const imports = Object.entries(record(json["imports"], `${where} imports`)).map(
    ([path, edges]) => [path, stringList(edges, `${where} imports["${path}"]`)] as const,
  );
  return {
    engineDirectories: stringList(json["engineDirectories"], `${where} engineDirectories`),
    files: Object.fromEntries(files),
    imports: Object.fromEntries(imports),
  };
}

export function isEngineFile(ratchet: EngineRatchet, path: string): boolean {
  return (
    Object.hasOwn(ratchet.files, path) ||
    ratchet.engineDirectories.some((dir) => path.startsWith(`${dir}/`))
  );
}

const KERNEL_DRIVER_EDGE = /(?:^|\/)kernel-[^/#]+#/;

function fileName(path: string): string {
  return path.slice(path.lastIndexOf("/") + 1);
}

export function filesMoved(nameStatus: string): ReadonlyMap<string, string> {
  const moves = new Map<string, string>();
  const deleted = new Map<string, Array<string>>();
  const added = new Map<string, Array<string>>();
  for (const line of nameStatus.split("\n")) {
    const [status = "", from, to] = line.split("\t");
    if (from === undefined) continue;
    if (status.startsWith("R") && to !== undefined) moves.set(from, to);
    const side = status === "D" ? deleted : status === "A" ? added : null;
    side?.set(fileName(from), [...(side.get(fileName(from)) ?? []), from]);
  }
  for (const [name, [from, ...otherDeleted]] of deleted) {
    const [to, ...otherAdded] = added.get(name) ?? [];
    if (from === undefined || to === undefined) continue;
    if (otherDeleted.length === 0 && otherAdded.length === 0) moves.set(from, to);
  }
  return moves;
}

export function edgeCount(ratchet: EngineRatchet): number {
  return Object.values(ratchet.imports).reduce((sum, edges) => sum + edges.length, 0);
}

export function ratchetLoosening(
  base: EngineRatchet,
  head: EngineRatchet,
  exists: (path: string) => boolean,
  renames: ReadonlyMap<string, string> = new Map(),
): ReadonlyArray<string> {
  const problems: Array<string> = [];
  const formerPath = new Map([...renames].map(([from, to]) => [to, from]));
  const before = (path: string): string => formerPath.get(path) ?? path;
  const renamedEdge = (edge: string): string => {
    const [target = "", name = ""] = edge.split("#");
    return `${renames.get(target) ?? target}#${name}`;
  };
  for (const dir of base.engineDirectories) {
    if (!head.engineDirectories.includes(dir)) {
      problems.push(`stops treating ${dir} as an engine directory`);
    }
  }
  for (const [path, lines] of Object.entries(head.files)) {
    const allowed = base.files[before(path)];
    if (!exists(path)) problems.push(`lists ${path}, which no longer exists: remove its entry`);
    else if (allowed === undefined) problems.push(`adds ${path} as a TypeScript engine file`);
    else if (lines > allowed) problems.push(`raises ${path} from ${allowed} to ${lines} lines`);
  }
  for (const [path, lines] of Object.entries(base.files)) {
    const moved = renames.get(path);
    if (moved !== undefined && !exists(path) && !Object.hasOwn(head.files, moved)) {
      problems.push(
        `moves ${path} to ${moved} without listing it: give ${moved} at most ${lines} lines`,
      );
    } else if (exists(path) && !Object.hasOwn(head.files, path)) {
      problems.push(`drops ${path} while it still exists`);
    }
  }
  const fewerEdges = edgeCount(head) < edgeCount(base);
  for (const [importer, edges] of Object.entries(head.imports)) {
    if (!exists(importer)) {
      problems.push(`lists imports of ${importer}, which no longer exists: remove its entry`);
      continue;
    }
    const allowed = (base.imports[before(importer)] ?? []).map(renamedEdge);
    for (const edge of edges) {
      if (allowed.includes(edge) || (fewerEdges && KERNEL_DRIVER_EDGE.test(edge))) continue;
      problems.push(
        KERNEL_DRIVER_EDGE.test(edge)
          ? `lets ${importer} import ${edge} while the number of engine imports doesn't go down`
          : `lets ${importer} import ${edge}`,
      );
    }
  }
  return problems;
}

const ENGINE_RULES = ["brr/engine-in-rust", "brr/layout-kernel-off-main-thread"];
const LINT_DIRECTIVE = /\/[/*]\s*(?:oxlint|eslint)-(?:disable|enable)/;

export function hasLintDirective(text: string): boolean {
  return LINT_DIRECTIVE.test(text);
}

export function globRegExp(glob: string): RegExp {
  let pattern = "";
  for (let index = 0; index < glob.length; index += 1) {
    const character = glob[index] ?? "";
    if (glob.startsWith("**/", index)) {
      pattern += "(?:.*/)?";
      index += 2;
    } else if (glob.startsWith("**", index)) {
      pattern += ".*";
      index += 1;
    } else if (character === "*") pattern += "[^/]*";
    else if (character === "?") pattern += "[^/]";
    else if (character === "{") pattern += "(?:";
    else if (character === "}") pattern += ")";
    else if (character === ",") pattern += "|";
    else pattern += character.replace(/[.+^$()|[\]\\]/g, String.raw`\$&`);
  }
  return new RegExp(`^${pattern}$`);
}

function isEnabled(setting: unknown): boolean {
  const level: unknown = Array.isArray(setting) ? setting[0] : setting;
  return level !== undefined && level !== "off" && level !== 0;
}

function settingOf(rules: unknown, rule: string): unknown {
  if (typeof rules !== "object" || rules === null) return undefined;
  return Object.entries(rules).find(([name]) => name === rule)?.[1];
}

export function ruleEnabled(config: unknown, rule: string, path: string): boolean {
  if (typeof config !== "object" || config === null) return false;
  let enabled = "rules" in config && isEnabled(settingOf(config.rules, rule));
  const overrides: unknown[] =
    "overrides" in config && Array.isArray(config.overrides) ? config.overrides : [];
  for (const override of overrides) {
    if (typeof override !== "object" || override === null) continue;
    const setting = "rules" in override ? settingOf(override.rules, rule) : undefined;
    const files: unknown[] =
      "files" in override && Array.isArray(override.files) ? override.files : [];
    const matches = files.some((glob) => typeof glob === "string" && globRegExp(glob).test(path));
    if (setting !== undefined && matches) enabled = isEnabled(setting);
  }
  return enabled;
}

const PRIMITIVE_WORDS: ReadonlySet<string> = new Set([
  "geometry",
  "snap",
  "snaps",
  "snapping",
  "collision",
  "collisions",
  "collide",
  "collides",
  "clash",
  "clashes",
  "support",
  "supports",
  "mate",
  "mates",
  "mating",
  "overlap",
  "overlaps",
  "intersect",
  "intersects",
  "intersection",
  "intersections",
  "clearance",
  "clearances",
  "contact",
  "contacts",
  "obstacle",
  "obstacles",
  "seat",
  "seats",
  "solid",
  "solids",
]);
const SOURCE_ROOT = "/src/";
const SCRIPT_EXTENSION = /\.[cm]?[jt]sx?$/;
const NAME_WORD = /[A-Z]+(?![a-z])|[A-Z]?[a-z]+|\d+/g;

export function primitiveWord(path: string): string | null {
  const root = path.indexOf(SOURCE_ROOT);
  const below = root === -1 ? path : path.slice(root + SOURCE_ROOT.length);
  const words = below.replace(SCRIPT_EXTENSION, "").match(NAME_WORD) ?? [];
  return words.map((word) => word.toLowerCase()).find((word) => PRIMITIVE_WORDS.has(word)) ?? null;
}

export function engineRuleScope(config: unknown): ReadonlyArray<RegExp> {
  if (typeof config !== "object" || config === null || !("overrides" in config)) return [];
  const { overrides } = config;
  if (!Array.isArray(overrides)) return [];
  return overrides.flatMap((override: unknown) => {
    if (typeof override !== "object" || override === null) return [];
    if (!("files" in override) || !("rules" in override)) return [];
    const { files, rules } = override;
    if (!Array.isArray(files) || typeof rules !== "object" || rules === null) return [];
    const enables = ENGINE_RULES.some((rule) => {
      const setting: unknown = Object.entries(rules).find(([name]) => name === rule)?.[1];
      return setting !== undefined && setting !== "off" && setting !== 0;
    });
    return enables
      ? files.flatMap((file) => (typeof file === "string" ? [globRegExp(file)] : []))
      : [];
  });
}
