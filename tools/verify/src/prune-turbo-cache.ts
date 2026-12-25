import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { argv, stdout } from "node:process";
import { outdatedOutputs } from "./turbo-cache.ts";

const [directory, dryRun] = argv.slice(2);
if (directory === undefined || dryRun === undefined) {
  throw new Error("usage: prune-turbo-cache.ts <cache directory> <turbo's dry run as a JSON file>");
}

const files = readdirSync(directory);
const outdated = outdatedOutputs(files, readFileSync(dryRun, "utf8"));
for (const file of outdated) rmSync(join(directory, file), { recursive: true });
stdout.write(`kept ${files.length - outdated.length} of ${files.length} turbo outputs\n`);
