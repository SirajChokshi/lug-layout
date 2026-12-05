import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";

const [built, published, ...extra] = process.argv.slice(2);
if (built === undefined || published === undefined || extra.length > 0) {
  throw new Error("usage: node src/publish.ts <built module> <published module>");
}
const directory = dirname(published);
const staged = join(directory, `.${basename(published)}.${process.pid}`);
mkdirSync(directory, { recursive: true });
writeFileSync(staged, readFileSync(built));
renameSync(staged, published);
