import { type AppRatchet } from "./app-code.ts";
import { type KernelPolicy } from "./crate-graph.ts";

export interface BasePolicy {
  readonly kernel: ReadonlyArray<string>;
  readonly other: ReadonlyArray<string>;
  readonly app: ReadonlyArray<string> | null;
  readonly importer: ReadonlyArray<string> | null;
  readonly partNumbers: ReadonlyArray<string> | null;
}

export interface MovedLines {
  readonly path: string;
  readonly lines: number;
}

const HUNK = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/u;
const MOVED_RUN_LINES = 3;
const MEANINGFUL_LINE_CHARACTERS = 8;

function crateOf(path: string): string {
  return path.split("/").slice(0, 2).join("/");
}

export function ratchetLoosening(
  base: AppRatchet,
  head: AppRatchet,
  exists: (path: string) => boolean,
  renames: ReadonlyMap<string, string>,
): ReadonlyArray<string> {
  const problems: string[] = [];
  const formerPath = new Map([...renames].map(([from, to]) => [to, from]));
  for (const path of head.frozen) {
    if (!base.frozen.includes(formerPath.get(path) ?? path)) {
      problems.push(`adds ${path} to the frozen files`);
    }
  }
  for (const path of base.frozen) {
    const moved = renames.get(path);
    if (head.frozen.includes(moved ?? path)) continue;
    if (moved !== undefined && !exists(path)) {
      if (crateOf(moved) === crateOf(path)) {
        problems.push(`moves frozen ${path} to ${moved} without listing it there`);
      }
    } else if (exists(path)) {
      problems.push(`drops ${path} from the frozen files while it still exists`);
    }
  }
  for (const [crate, lines] of Object.entries(head.appLines)) {
    const allowed = base.appLines[crate] ?? 0;
    if (lines > allowed) problems.push(`raises ${crate}'s app lines from ${allowed} to ${lines}`);
  }
  return problems;
}

function normalized(line: string): string {
  return line.trim().replace(/\s+/gu, " ");
}

export function linesMovedOutOfFrozen(
  diff: string,
  frozen: ReadonlySet<string>,
  isCode: (path: string, line: number) => boolean,
): ReadonlyArray<MovedLines> {
  const removed = new Map<string, number>();
  const added: Array<{ readonly path: string; readonly line: number; readonly text: string }> = [];
  let from = "";
  let to = "";
  let next = 0;
  for (const raw of diff.split("\n")) {
    if (raw.startsWith("--- ")) from = raw.slice("--- a/".length);
    else if (raw.startsWith("+++ ")) to = raw.slice("+++ b/".length);
    else if (HUNK.test(raw)) next = Number(HUNK.exec(raw)?.[1]);
    else if (raw.startsWith("-") && frozen.has(from)) {
      const text = normalized(raw.slice(1));
      removed.set(text, (removed.get(text) ?? 0) + 1);
    } else if (raw.startsWith("+")) {
      if (!frozen.has(to) && isCode(to, next)) {
        added.push({ path: to, line: next, text: normalized(raw.slice(1)) });
      }
      next++;
    }
  }
  const moved = new Map<string, number>();
  let run: typeof added = [];
  const flush = () => {
    const first = run[0];
    if (first !== undefined && run.length >= MOVED_RUN_LINES) {
      moved.set(first.path, (moved.get(first.path) ?? 0) + run.length);
    }
    run = [];
  };
  const codeBetween = (path: string, after: number, before: number) => {
    for (let line = after + 1; line < before; line++) if (isCode(path, line)) return true;
    return false;
  };
  for (const line of added) {
    const left = removed.get(line.text) ?? 0;
    const matches = line.text.length >= MEANINGFUL_LINE_CHARACTERS && left > 0;
    const last = run.at(-1);
    const follows = last?.path === line.path && !codeBetween(line.path, last.line, line.line);
    if (!matches || !follows) flush();
    if (matches) {
      removed.set(line.text, left - 1);
      run.push(line);
    }
  }
  flush();
  return [...moved].map(([path, lines]) => ({ path, lines }));
}

export function policyLoosening(base: BasePolicy, head: KernelPolicy): ReadonlyArray<string> {
  const problems: string[] = [];
  const stillThere = new Set([...head.kernel, ...head.other]);
  const existed = new Set([...base.kernel, ...base.other]);
  const kept = (list: "kernel" | "importer", before: ReadonlyArray<string> | null) => {
    for (const crate of before ?? []) {
      if (stillThere.has(crate) && !head[list].includes(crate)) {
        problems.push(`drops ${crate} from ${list} while the workspace still has it`);
      }
    }
  };
  kept("kernel", base.kernel);
  kept("importer", base.importer);
  if (base.partNumbers !== null) {
    for (const crate of head.partNumbers) {
      if (!base.partNumbers.includes(crate)) problems.push(`adds ${crate} to partNumbers`);
    }
  }
  if (base.app !== null) {
    for (const crate of head.app) {
      if (existed.has(crate) && !base.app.includes(crate)) {
        problems.push(`adds ${crate}, a crate the base already has, to app`);
      }
    }
  }
  return problems;
}
