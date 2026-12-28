import { spawn, spawnSync } from "node:child_process";
import { closeSync, mkdtempSync, openSync, rmSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { argv, execArgv, execPath, exit, stderr, stdout } from "node:process";
import { fileURLToPath } from "node:url";
import { WASI } from "node:wasi";

const ONE = "--one";
const TARGET = "wasm32-wasip1";
const OUTPUT_LIMIT_BYTES = 1 << 28;
const LIBTEST_ARGUMENTS = ["--nocapture"];
const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");

interface CargoMessage {
  readonly reason?: string;
  readonly executable?: string | null;
  readonly profile?: { readonly test?: boolean };
}

function addTarget(): void {
  const added = spawnSync("rustup", ["target", "add", TARGET], {
    cwd: repoRoot,
    stdio: ["ignore", "inherit", "inherit"],
  });
  if (added.status !== 0)
    throw new Error(`rustup target add ${TARGET} exited with ${added.status}`);
}

function testBinaries(cargoArguments: ReadonlyArray<string>): ReadonlyArray<string> {
  const build = spawnSync(
    "cargo",
    ["test", "--target", TARGET, "--no-run", "--message-format=json", ...cargoArguments],
    {
      cwd: repoRoot,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "inherit"],
      maxBuffer: OUTPUT_LIMIT_BYTES,
    },
  );
  if (build.status !== 0) throw new Error(`cargo test for ${TARGET} exited with ${build.status}`);
  return build.stdout
    .split("\n")
    .filter((line) => line.startsWith("{"))
    .map((line) => JSON.parse(line) as CargoMessage)
    .filter((message) => message.reason === "compiler-artifact" && message.profile?.test === true)
    .flatMap((message) => (message.executable ? [message.executable] : []));
}

async function exitCodeUnderWasi(binary: string): Promise<number> {
  const wasi = new WASI({
    version: "preview1",
    args: [binary, ...LIBTEST_ARGUMENTS],
    env: {},
    preopens: { [repoRoot]: repoRoot },
    returnOnExit: true,
  });
  const module = await WebAssembly.compile(await readFile(binary));
  const instance = await WebAssembly.instantiate(module, {
    wasi_snapshot_preview1: wasi.wasiImport,
  });
  try {
    return wasi.start(instance);
  } catch (trap) {
    stderr.write(`${binary} trapped: ${String(trap)}\n`);
    return 1;
  }
}

async function runInItsOwnProcess(binary: string): Promise<number> {
  const directory = mkdtempSync(join(tmpdir(), "wasi-test-"));
  try {
    const outputPath = join(directory, "output");
    const output = openSync(outputPath, "w");
    try {
      const code = await new Promise<number>((resolve, reject) => {
        const child = spawn(execPath, [...execArgv, fileURLToPath(import.meta.url), ONE, binary], {
          stdio: ["ignore", output, output],
        });
        child.on("error", reject);
        child.on("close", (exitCode) => resolve(exitCode ?? 1));
      });
      stdout.write(`running ${binary} under WASI\n`);
      stdout.write(await readFile(outputPath));
      return code;
    } finally {
      closeSync(output);
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}

async function failuresAmong(binaries: ReadonlyArray<string>): Promise<number> {
  const waiting = [...binaries];
  let failed = 0;
  const drain = async (): Promise<void> => {
    for (let binary = waiting.shift(); binary !== undefined; binary = waiting.shift()) {
      if ((await runInItsOwnProcess(binary)) !== 0) failed += 1;
    }
  };
  await Promise.all(Array.from({ length: availableParallelism() }, drain));
  return failed;
}

async function runAll(cargoArguments: ReadonlyArray<string>): Promise<number> {
  addTarget();
  const binaries = testBinaries(cargoArguments);
  if (binaries.length === 0) throw new Error(`no ${TARGET} test binary was built`);
  return (await failuresAmong(binaries)) === 0 ? 0 : 1;
}

const [mode, one] = argv.slice(2);
exit(
  mode === ONE && one !== undefined ? await exitCodeUnderWasi(one) : await runAll(argv.slice(2)),
);
