import {
  CONNECTIVITY_LICENSE,
  SHADOW_LIBRARY_INDEX_FILE,
  ShadowLibraryIndex,
} from "@brr/schema/bundle";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { PATCH_ATTRIBUTION } from "../library-connectors/assemble.ts";
import { publicationIndexKey, uploadPublication } from "../publication/pinned-publication.ts";
import { contentAddressedName } from "../publish.ts";
import { filesUnder, RecordingStore } from "../r2.test-support.ts";
import { sha256Hex } from "../r2.ts";
import { assembleShadowLibrary } from "./assemble.ts";
import { shadowLibraryPublication } from "./publish.ts";

const archive = {
  name: "ldcad-shadow-library",
  file: "ldcad-shadow-library.tar.gz",
  sha256: "a".repeat(64),
  source: { kind: "github-archive" as const, repo: "owner/shadow", commit: "def", root: "" },
};
const SHADOW_FILES = {
  "parts/s/3001s01.dat": "0 !LDCAD SNAP_CYL [gender=M]\n",
  "p/stud.dat": "0 !LDCAD SNAP_CYL [gender=M]\n",
};
const PATCH_FILES = {
  "parts/2959.dat": "0 !LDCAD SNAP_CYL [gender=F]\n",
  "manifest.json": '{"ldraw":{},"patches":[{"part":"2959","status":"verified"}]}',
  "LICENSE.md": "Attribution-ShareAlike 4.0 International\n",
};
const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((d) => rm(d, { recursive: true, force: true })));
});

async function tree(files: Readonly<Record<string, string>>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), "brr-shadow-"));
  directories.push(root);
  for (const [path, text] of Object.entries(files)) {
    await mkdir(dirname(join(root, path)), { recursive: true });
    await writeFile(join(root, path), text);
  }
  return root;
}

async function assembled() {
  const patchesRoot = await tree(PATCH_FILES);
  const out = await mkdtemp(join(tmpdir(), "brr-shadow-out-"));
  directories.push(out);
  const pin = await assembleShadowLibrary({
    shadowRoot: await tree(SHADOW_FILES),
    patchesRoot,
    out,
    archive,
  });
  return { pin, out, patchesRoot };
}

function publishedType(file: string): string {
  if (file.endsWith(".json")) return "application/json";
  if (file.endsWith(".md")) return "text/markdown; charset=utf-8";
  return "text/plain; charset=utf-8";
}

it("indexes every shadow and patch file by its library path under its content address, under CC BY-SA with the connectivity package's attribution", async () => {
  const { pin, out, patchesRoot } = await assembled();
  const indexText = await readFile(join(out, SHADOW_LIBRARY_INDEX_FILE), "utf8");
  const index = decodedOrThrow(decode(ShadowLibraryIndex, JSON.parse(indexText)), "index");

  expect(pin).toEqual({
    index: { file: SHADOW_LIBRARY_INDEX_FILE, sha256: sha256Hex(indexText) },
    archive: { file: archive.file, sha256: archive.sha256 },
    patchManifest: sha256Hex(PATCH_FILES["manifest.json"]),
    files: { shadow: 2, patches: 1 },
  });
  expect(
    await readFile(
      join(out, contentAddressedName(SHADOW_LIBRARY_INDEX_FILE, pin.index.sha256)),
      "utf8",
    ),
  ).toBe(indexText);
  expect(index.license).toBe(CONNECTIVITY_LICENSE);
  expect(index.attribution).toEqual([
    `LDCad Shadow Library by Roland Melkert and the LDCad Shadow Library contributors, github.com/owner/shadow at def, ${CONNECTIVITY_LICENSE}`,
    PATCH_ATTRIBUTION,
  ]);
  for (const [folder, files, listed] of [
    ["shadow", SHADOW_FILES, index.shadow],
    ["patches", { "parts/2959.dat": PATCH_FILES["parts/2959.dat"] }, index.patches],
  ] as const) {
    expect(Object.keys(listed).toSorted()).toEqual(Object.keys(files).toSorted());
    for (const [path, text] of Object.entries(files)) {
      const file = listed[path] ?? "";
      expect(file).toBe(
        `${folder}/${path.replace(/\.dat$/u, "")}.${sha256Hex(text).slice(0, 16)}.dat`,
      );
      expect(await readFile(join(out, file), "utf8")).toBe(text);
    }
  }
  expect(await readFile(join(out, index.patchManifest.file), "utf8")).toBe(
    await readFile(join(patchesRoot, "manifest.json"), "utf8"),
  );
  expect(await readFile(join(out, index.licenseText.file), "utf8")).toBe(PATCH_FILES["LICENSE.md"]);
});

it("publishes every file the assembly wrote under shadow-library/, with the pinned index under its pinned hash", async () => {
  const { pin, out } = await assembled();
  const store = new RecordingStore();

  await uploadPublication(shadowLibraryPublication, store, out, pin);

  const pinnedIndex = contentAddressedName(SHADOW_LIBRARY_INDEX_FILE, pin.index.sha256);
  const indexKey = `shadow-library/${pinnedIndex}`;
  expect(publicationIndexKey(shadowLibraryPublication, pin)).toBe(indexKey);
  const written = (await filesUnder(out)).filter(
    (file) => file !== SHADOW_LIBRARY_INDEX_FILE && file !== pinnedIndex,
  );
  expect(new Map([...store.types].toSorted())).toEqual(
    new Map(
      [
        ...written.map((file): [string, string] => [`shadow-library/${file}`, publishedType(file)]),
        [indexKey, "application/json"] as [string, string],
      ].toSorted(),
    ),
  );
});
