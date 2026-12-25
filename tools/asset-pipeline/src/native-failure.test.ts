import { spawnSync } from "node:child_process";
import { expect, it } from "vitest";
import { nativeFailure } from "./native-failure.ts";

function failure(script: string, maxBuffer?: number): string {
  const result = spawnSync(process.execPath, ["-e", script], { encoding: "utf8", maxBuffer });
  return nativeFailure("tool", result).message;
}

it("says why a native tool failed, from its own message when it exits with one", () => {
  expect(failure("console.error('tool: bad line 4'); process.exitCode = 1")).toBe("bad line 4");
  expect(failure("process.exitCode = 3")).toBe("tool exited with 3");
  expect(failure("process.kill(process.pid, 'SIGKILL')")).toBe("tool didn't finish: SIGKILL");
  expect(failure("console.log('x'.repeat(100))", 10)).toContain("ENOBUFS");
  const missing = spawnSync("/nonexistent/tool", [], { encoding: "utf8" });
  expect(nativeFailure("tool", missing).message).toContain("ENOENT");
});
