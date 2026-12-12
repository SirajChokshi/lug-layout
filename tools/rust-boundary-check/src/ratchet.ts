import { type AppRatchet } from "./app-code.ts";
import { type KernelPolicy } from "./crate-graph.ts";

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
  for (const [path, lines] of Object.entries(head.files)) {
    const allowed = base.files[formerPath.get(path) ?? path];
    if (allowed === undefined) problems.push(`adds ${path} to the frozen files`);
    else if (lines > allowed) problems.push(`raises ${path} from ${allowed} to ${lines} lines`);
  }
  for (const [path, lines] of Object.entries(base.files)) {
    const moved = renames.get(path);
    if (Object.hasOwn(head.files, moved ?? path)) continue;
    if (moved !== undefined && !exists(path)) {
      if (crateOf(moved) === crateOf(path)) {
        problems.push(
          `moves ${path} to ${moved} without listing it: give ${moved} at most ${lines} lines`,
        );
      }
    } else if (exists(path)) {
      problems.push(`drops ${path} while it still exists`);
    }
  }
  for (const [crate, lines] of Object.entries(head.appLines)) {
    const allowed = base.appLines[crate] ?? 0;
    if (lines > allowed) problems.push(`raises ${crate}'s app lines from ${allowed} to ${lines}`);
  }
  return problems;
}

export function policyLoosening(
  base: Pick<KernelPolicy, "kernel" | "importer">,
  head: Pick<KernelPolicy, "kernel" | "other" | "importer">,
): ReadonlyArray<string> {
  const stillThere = new Set([...head.kernel, ...head.other]);
  const dropped = (list: "kernel" | "importer") =>
    base[list]
      .filter((crate) => stillThere.has(crate) && !head[list].includes(crate))
      .map((crate) => `drops ${crate} from ${list} while the workspace still has it`);
  return [...dropped("kernel"), ...dropped("importer")];
}
