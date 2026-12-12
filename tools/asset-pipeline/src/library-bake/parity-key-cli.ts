import { fileURLToPath } from "node:url";
import { wasmParityKey } from "./parity-key.ts";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
process.stdout.write(`${wasmParityKey(repoRoot)}\n`);
