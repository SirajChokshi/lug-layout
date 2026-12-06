import * as v from "valibot";
import type { BundleLod } from "../bundle/index.ts";

export const BUNDLE_POINTER_FILE = "current/latest.json";
export const BUNDLE_POINTER_CACHE_CONTROL = "public, max-age=60";
export const BUNDLE_MANIFEST_FILE_PATTERN = /^manifest\.[0-9a-f]{16}\.json$/u;
export const EDITOR_LOD: BundleLod = "standard";

const CONTENT_ADDRESSED_PATH = /\.[0-9a-f]{16}\.[a-z0-9]+$/u;

export function isContentAddressedPath(path: string): boolean {
  return CONTENT_ADDRESSED_PATH.test(path);
}

export const BundleManifestFile = v.pipe(v.string(), v.regex(BUNDLE_MANIFEST_FILE_PATTERN));

export const BundlePointer = v.object({
  manifestFile: BundleManifestFile,
  previous: v.optional(v.nullable(BundleManifestFile)),
});
export type BundlePointer = v.InferOutput<typeof BundlePointer>;
