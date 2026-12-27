import {
  CONNECTIVITY_LICENSE,
  SHADOW_LIBRARY_FORMAT,
  SHADOW_LIBRARY_INDEX_FILE,
  type ShadowLibraryIndex,
  type ShadowLibraryPin,
} from "@brr/schema/bundle";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { mkdir, readdir, rm } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { PATCH_ATTRIBUTION, shadowLibraryAttribution } from "../library-connectors/assemble.ts";
import { contentAddressedName } from "../publish.ts";
import type { PinnedShadowArchive } from "../section-vocabulary.ts";

export const SHADOW_LIBRARY_PIN = "tools/asset-pipeline/shadow-library.json";
export const SHADOW_LIBRARY_OUT = "tools/asset-pipeline/dist/shadow-library";
const PATCH_MANIFEST = "manifest.json";
const PATCH_LICENSE = "LICENSE.md";
const LIBRARY_FILE_EXTENSION = ".dat";

export interface ShadowLibraryInputs {
  readonly shadowRoot: string;
  readonly patchesRoot: string;
  readonly out: string;
  readonly archive: PinnedShadowArchive;
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function libraryFiles(root: string): Promise<string[]> {
  const entries = await readdir(root, { recursive: true, withFileTypes: true });
  return entries
    .filter((entry) => entry.isFile() && entry.name.toLowerCase().endsWith(LIBRARY_FILE_EXTENSION))
    .map((entry) => relative(root, join(entry.parentPath, entry.name)).split(sep).join("/"))
    .toSorted();
}

async function addressedTree(
  root: string,
  folder: string,
  addressed: (file: string, bytes: Uint8Array) => string,
): Promise<Record<string, string>> {
  const files: Record<string, string> = {};
  for (const path of await libraryFiles(root)) {
    files[path] = addressed(`${folder}/${path}`, readFileSync(join(root, path)));
  }
  return files;
}

export async function assembleShadowLibrary(
  inputs: ShadowLibraryInputs,
): Promise<ShadowLibraryPin> {
  const { shadowRoot, patchesRoot, out, archive } = inputs;
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  const directories = new Set<string>();
  const addressed = (file: string, bytes: Uint8Array): string => {
    const name = contentAddressedName(file, sha256(bytes));
    const target = join(out, name);
    const directory = dirname(target);
    if (!directories.has(directory)) {
      mkdirSync(directory, { recursive: true });
      directories.add(directory);
    }
    writeFileSync(target, bytes);
    return name;
  };
  const manifest = readFileSync(join(patchesRoot, PATCH_MANIFEST));
  const index: ShadowLibraryIndex = {
    format: SHADOW_LIBRARY_FORMAT,
    source: archive.source,
    license: CONNECTIVITY_LICENSE,
    attribution: [shadowLibraryAttribution(archive.source), PATCH_ATTRIBUTION],
    shadow: await addressedTree(shadowRoot, "shadow", addressed),
    patches: await addressedTree(patchesRoot, "patches", addressed),
    patchManifest: { file: addressed(`patches/${PATCH_MANIFEST}`, manifest) },
    licenseText: {
      file: addressed(`patches/${PATCH_LICENSE}`, readFileSync(join(patchesRoot, PATCH_LICENSE))),
    },
  };
  const bytes = new TextEncoder().encode(`${JSON.stringify(index)}\n`);
  writeFileSync(join(out, SHADOW_LIBRARY_INDEX_FILE), bytes);
  addressed(SHADOW_LIBRARY_INDEX_FILE, bytes);
  return {
    index: { file: SHADOW_LIBRARY_INDEX_FILE, sha256: sha256(bytes) },
    archive: { file: archive.file, sha256: archive.sha256 },
    patchManifest: sha256(manifest),
    files: { shadow: Object.keys(index.shadow).length, patches: Object.keys(index.patches).length },
  };
}
