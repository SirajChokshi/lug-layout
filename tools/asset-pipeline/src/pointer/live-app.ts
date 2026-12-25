import { BundleLod } from "@brr/schema/bundle";
import { BUNDLE_POINTER_FILE } from "@brr/schema/bundle-pointer";
import type { ObjectReader } from "../library/ldraw-library.ts";
import { readPointer } from "../publication/pinned-publication.ts";
import { partBundlePointer } from "./part-bundle-pointer.ts";

const WARM_UP_MANIFEST_URL = /"(https?:\/\/[^"]*\/manifest\.[0-9a-f]{16}\.json)"/gu;

function pinnedManifestOf(indexHtml: string, baseUrl: string): string | null {
  for (const [, url] of indexHtml.matchAll(WARM_UP_MANIFEST_URL)) {
    if (url?.startsWith(baseUrl)) return url.slice(url.lastIndexOf("/") + 1);
  }
  return null;
}

export async function liveAppProblems(
  appUrl: string,
  indexHtml: string,
  baseUrl: string,
  read: ObjectReader,
): Promise<string[]> {
  const pointer = await readPointer(
    partBundlePointer(async () => []),
    read,
  );
  const pinned = pinnedManifestOf(indexHtml, baseUrl);
  if (pinned === null) {
    const follows = pointer === null ? "" : `, ${pointer.current} today`;
    return [
      `${appUrl} pins no part bundle under ${baseUrl}: its app predates pinned bundles and loads whatever ${BUNDLE_POINTER_FILE} names${follows}, a bundle no gate tested it against. Deploy main.`,
    ];
  }
  const problems: string[] = [];
  if (pointer === null) {
    problems.push(`${BUNDLE_POINTER_FILE} isn't served from ${baseUrl}`);
  } else if (pointer.current !== pinned) {
    problems.push(
      `${BUNDLE_POINTER_FILE} names ${pointer.current}, but the app ${appUrl} serves pins ${pinned}`,
    );
  }
  for (const lod of BundleLod.options) {
    if ((await read(`${lod}/${pinned}`)) === undefined) {
      problems.push(`${baseUrl}${lod}/${pinned}, which ${appUrl} pins, isn't served`);
    }
  }
  return problems;
}
