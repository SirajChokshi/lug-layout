import { spawn } from "node:child_process";
import { once } from "node:events";

export type ChildEnding = "killed" | "running";

export interface ChildScratch {
  readonly path: string;
  stop(): Promise<void>;
}

const ENDINGS: Readonly<Record<ChildEnding, string>> = {
  killed: 'process.kill(process.pid, "SIGKILL");',
  running: "await new Promise(() => setInterval(() => undefined, 1000));",
};

export async function scratchOfChild(
  setup: string,
  printedPath: string,
  ending: ChildEnding,
): Promise<ChildScratch> {
  const script = [
    'import { writeSync } from "node:fs";',
    setup,
    `writeSync(1, ${printedPath} + "\\n");`,
    ENDINGS[ending],
  ].join("\n");
  const child = spawn(process.execPath, ["--input-type=module", "-e", script], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const exited = once(child, "exit");
  let printed = "";
  for await (const chunk of child.stdout) {
    printed += String(chunk);
    if (printed.includes("\n")) break;
  }
  const path = printed.split("\n")[0] ?? "";
  if (path === "") throw new Error("the child printed no scratch path");
  if (ending === "killed") await exited;
  return {
    path,
    async stop() {
      if (child.exitCode !== null || child.signalCode !== null) return;
      child.kill("SIGKILL");
      await exited;
    },
  };
}
