import { ShadowLibraryPin } from "@brr/schema/bundle";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { BUNDLE_DATA_DIRECTORIES, BUNDLE_DATA_FILES } from "../bundle-data.ts";
import { readLock } from "../palette.ts";
import { readDecoded, reportPin } from "../pin-file.ts";
import { restoreShadowArchive } from "../section-vocabulary.ts";
import { runPublicationCommand, type ServedScope } from "../publication/pinned-publication.ts";
import { assembleShadowLibrary, SHADOW_LIBRARY_OUT, SHADOW_LIBRARY_PIN } from "./assemble.ts";
import { shadowLibraryPublication } from "./publish.ts";

const toolRoot = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const repoRoot = join(toolRoot, "..", "..");
const catalogRoot = join(repoRoot, ".cache", "catalog");
const shadowLibraryRoot = join(repoRoot, ".cache", "ldcad-shadow-library");
const outRoot = join(repoRoot, SHADOW_LIBRARY_OUT);
const storeConfigPath = join(repoRoot, "infra", "cloudflare", "part-bundles.json");

async function assemble(check: boolean): Promise<void> {
  const lock = await readLock(join(repoRoot, BUNDLE_DATA_FILES.lock));
  const pin = await assembleShadowLibrary({
    shadowRoot: shadowLibraryRoot,
    patchesRoot: join(repoRoot, BUNDLE_DATA_DIRECTORIES.shadowPatches),
    out: outRoot,
    archive: await restoreShadowArchive(lock, catalogRoot, shadowLibraryRoot),
  });
  const summary = `${pin.files.shadow} shadow files and ${pin.files.patches} patch files, index ${pin.index.sha256}`;
  await reportPin(repoRoot, SHADOW_LIBRARY_PIN, ShadowLibraryPin, pin, check, {
    summary,
    source: "the files the pinned archive and shadow patches produce",
    command: "shadow-library",
  });
}

function readPin(): Promise<ShadowLibraryPin> {
  return readDecoded(ShadowLibraryPin, join(repoRoot, SHADOW_LIBRARY_PIN));
}

const commands = {
  publication: shadowLibraryPublication,
  storeConfigPath,
  root: outRoot,
  readPin,
  describeVerified: (pin: ShadowLibraryPin, scope: ServedScope) =>
    scope === "all"
      ? `the index, its ${pin.files.shadow} shadow files, ${pin.files.patches} patch files, patch manifest and licence`
      : "the pinned index's bytes",
};

switch (process.argv[2]) {
  case "published":
  case "upload":
  case "served":
  case "verify-served":
    await runPublicationCommand(commands, process.argv.slice(2));
    break;
  case undefined:
  case "--check":
    await assemble(process.argv.includes("--check"));
    break;
  default:
    process.stderr.write(
      "usage: shadow-library [--check] | published | upload | served | verify-served [--all] [--wait]\n",
    );
    process.exitCode = 1;
}
