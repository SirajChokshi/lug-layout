import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, expect, it } from "vitest";
import { remoteManifestFile } from "./bundle-key.ts";
import { sha256Hex, type ObjectStore } from "./r2.ts";
import { uploadPartBundle } from "./remote-bundle.ts";

const LODS = ["standard", "far"] as const;
const MODEL = '{"model":1}';
const MODEL_FILE = `model-a.${sha256Hex(MODEL).slice(0, 16)}.json`;

class MemoryStore implements ObjectStore {
  readonly objects = new Map<string, string>();

  async has(key: string): Promise<boolean> {
    return this.objects.has(key);
  }

  async put(key: string, body: Uint8Array): Promise<void> {
    this.objects.set(key, Buffer.from(body).toString("utf8"));
  }
}

let bundleRoot = "";

afterEach(async () => {
  await rm(bundleRoot, { recursive: true, force: true });
});

it("publishes each LOD's manifest under the input key it was built from, and refuses a bundle built from other inputs", async () => {
  bundleRoot = await mkdtemp(join(tmpdir(), "remote-bundle-"));
  const built = remoteManifestFile("0123456789abcdef");
  for (const lod of LODS) {
    await mkdir(join(bundleRoot, lod));
    await writeFile(join(bundleRoot, lod, "manifest.json"), `{"${lod}":1}`);
    await writeFile(join(bundleRoot, lod, built), `{"${lod}":1}`);
    await writeFile(join(bundleRoot, lod, MODEL_FILE), MODEL);
  }
  const store = new MemoryStore();

  await uploadPartBundle(store, bundleRoot, LODS, built, "gzip");

  expect(Object.fromEntries(store.objects)).toEqual({
    [`standard/${MODEL_FILE}`]: MODEL,
    [`far/${MODEL_FILE}`]: MODEL,
    [`standard/${built}`]: '{"standard":1}',
    [`far/${built}`]: '{"far":1}',
  });
  const other = remoteManifestFile("fedcba9876543210");
  await expect(
    uploadPartBundle(new MemoryStore(), bundleRoot, LODS, other, "gzip"),
  ).rejects.toThrow(`${join(bundleRoot, "standard", other)} is missing`);
});
