import type { SpawnSyncReturns } from "node:child_process";

export function nativeFailure(tool: string, result: SpawnSyncReturns<string>): Error {
  const { status, signal, error } = result;
  const stderr = (result.stderr ?? "").trim().replace(`${tool}: `, "");
  if (status !== null) return new Error(stderr || `${tool} exited with ${status}`);
  const stopped = `${tool} didn't finish: ${error?.message ?? signal}`;
  return new Error(stderr ? `${stopped}\n${stderr}` : stopped);
}
