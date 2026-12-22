import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { bundleInputKey, remoteManifestFile } from "./bundle-key.ts";

const repoRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const key = bundleInputKey(repoRoot);

switch (process.argv[2]) {
  case undefined:
    process.stdout.write(`${key}\n`);
    break;
  case "manifest-file":
    process.stdout.write(`${remoteManifestFile(key)}\n`);
    break;
  default:
    process.stderr.write("usage: input-key-cli.ts [manifest-file]\n");
    process.exitCode = 2;
}
