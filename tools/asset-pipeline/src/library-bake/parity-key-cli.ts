import { fileURLToPath } from "node:url";
import { isPassName, PASS_INPUTS, wasmParityKey } from "./parity-key.ts";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const pass = process.argv[2] ?? "wasm-parity";
if (!isPassName(pass)) {
  process.stderr.write(
    `usage: parity-key-cli.ts [${Object.keys(PASS_INPUTS).join("|")}], not ${pass}\n`,
  );
  process.exitCode = 1;
} else {
  process.stdout.write(`${wasmParityKey(repoRoot, PASS_INPUTS[pass])}\n`);
}
