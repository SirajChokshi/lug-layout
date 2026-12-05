import { randomUUID } from "node:crypto";
import { basename, dirname, join } from "node:path";

export type StagingRole = "staging" | "retired";

export interface StagedOwner {
  readonly target: string;
  readonly running: boolean;
}

const STAGED_NAME =
  /^\.(.+)\.(\d+)\.[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.(?:staging|retired)$/u;

export function stagedPath(target: string, role: StagingRole): string {
  return join(dirname(target), `.${basename(target)}.${process.pid}.${randomUUID()}.${role}`);
}

function isRunning(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

export function stagedOwner(name: string): StagedOwner | undefined {
  const match = STAGED_NAME.exec(name);
  const [, target, pid] = match ?? [];
  if (target === undefined || pid === undefined) return undefined;
  return { target, running: isRunning(Number(pid)) };
}
