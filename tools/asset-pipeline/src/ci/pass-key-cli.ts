import { fileURLToPath } from "node:url";
import { isPassName, PASS_INPUTS, PASS_NAMES, passKey } from "./pass-key.ts";

const repoRoot = fileURLToPath(new URL("../../../../", import.meta.url));
const name = process.argv[2] ?? "";
if (!isPassName(name)) {
  process.stderr.write(`usage: pass-key-cli.ts ${PASS_NAMES.join("|")}\n`);
  process.exit(1);
}
process.stdout.write(`${passKey(repoRoot, PASS_INPUTS[name])}\n`);
