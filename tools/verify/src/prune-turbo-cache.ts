import { readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { argv, stdin, stdout } from "node:process";
import { outdatedOutputs } from "./turbo-cache.ts";

const [directory] = argv.slice(2);
if (directory === undefined) throw new Error("usage: prune-turbo-cache.ts <cache directory>");

const files = readdirSync(directory);
const outdated = outdatedOutputs(files, readFileSync(stdin.fd, "utf8"));
for (const file of outdated) rmSync(join(directory, file), { recursive: true });
stdout.write(`kept ${files.length - outdated.length} of ${files.length} turbo outputs\n`);
