import { BundleLod } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import { sha256Hex } from "../r2.ts";
import { liveAppProblems } from "./live-app.ts";
import { partBundlePointer } from "./part-bundle-pointer.ts";

const APP = "https://app.example/";
const BUCKET = "https://bucket.example/";

function manifestFile(version: string): string {
  return `manifest.${sha256Hex(version).slice(0, 16)}.json`;
}

function indexHtml(manifestUrl: string | null): string {
  const warmUp =
    manifestUrl === null ? "" : `<script>fetch(${JSON.stringify(manifestUrl)});</script>`;
  return `<!doctype html><html><head>${warmUp}</head><body></body></html>`;
}

it("passes only when the live app pins the bundle the pointer names and every LOD manifest of it is served, and says which of those fails otherwise", async () => {
  const objects = new Map<string, Uint8Array>();
  const read = async (key: string) => objects.get(key);
  const pointer = partBundlePointer(async () => []);
  const live = manifestFile("live");
  const newer = manifestFile("newer");
  for (const version of [live, newer]) {
    for (const lod of BundleLod.options) objects.set(`${lod}/${version}`, new Uint8Array([1]));
  }
  objects.set(pointer.key, pointer.encode({ current: live, previous: null }));
  const pinning = indexHtml(`${BUCKET}standard/${live}`);

  expect(await liveAppProblems(APP, pinning, BUCKET, read)).toEqual([]);

  expect(await liveAppProblems(APP, indexHtml(null), BUCKET, read)).toEqual([
    `${APP} pins no part bundle under ${BUCKET}: its app predates pinned bundles and loads whatever current/app.json names, ${live} today, a bundle no gate tested it against. Deploy main.`,
  ]);
  expect(
    await liveAppProblems(
      APP,
      indexHtml(`https://elsewhere.example/standard/${live}`),
      BUCKET,
      read,
    ),
  ).toHaveLength(1);

  objects.set(pointer.key, pointer.encode({ current: newer, previous: live }));
  expect(await liveAppProblems(APP, pinning, BUCKET, read)).toEqual([
    `current/app.json names ${newer}, but the app ${APP} serves pins ${live}`,
  ]);

  objects.set(pointer.key, pointer.encode({ current: live, previous: null }));
  objects.delete(`far/${live}`);
  expect(await liveAppProblems(APP, pinning, BUCKET, read)).toEqual([
    `${BUCKET}far/${live}, which ${APP} pins, isn't served`,
  ]);
});
