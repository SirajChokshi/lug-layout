import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";

const [built, published, ...extra] = process.argv.slice(2);
if (built === undefined || published === undefined || extra.length > 0) {
  throw new Error("usage: node src/publish.ts <built module> <published module>");
}
const module = readFileSync(built);
const cargoHome = (process.env["CARGO_HOME"] ?? join(homedir(), ".cargo")).replace(/\/+$/u, "");
if (module.includes(`${cargoHome}/`)) {
  throw new Error(
    `${built} names this machine's cargo home ${cargoHome}, so it would differ between machines; build it through tools/cargo-reproducible.sh`,
  );
}
const directory = dirname(published);
const staged = join(directory, `.${basename(published)}.${process.pid}`);
mkdirSync(directory, { recursive: true });
writeFileSync(staged, module);
renameSync(staged, published);
