import type { LibraryBakePin } from "@brr/schema/bundle";
import { extname } from "node:path";
import * as v from "valibot";
import {
  decodeJsonFile,
  pinnedIndexPointer,
  type IndexListing,
  type PinnedIndex,
  type PointerAdapter,
  type Publication,
} from "../publication/pinned-publication.ts";
import { libraryVerification } from "../publication/library-verification.ts";
import { referencedNames } from "../publication/referenced-names.ts";
import { RECORD_PACK_TYPE } from "../put-if-absent.ts";
import { LIBRARY_BAKE_INDEX } from "./assemble.ts";

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".json": "application/json",
  ".bin": "application/octet-stream",
  ".glb": "model/gltf-binary",
  ".glyph": "application/octet-stream",
  ".pack": RECORD_PACK_TYPE,
};
const LIBRARY_BAKE_FILE_EXTENSIONS: ReadonlySet<string> = new Set(Object.keys(CONTENT_TYPES));

const AnyReleaseIndex = v.looseObject({ buckets: v.array(v.string()) });
const AnyReleaseBucket = v.looseObject({ parts: v.record(v.string(), v.unknown()) });

function listed(file: string, bytes: Uint8Array): IndexListing {
  if (file === LIBRARY_BAKE_INDEX) {
    const index = decodeJsonFile(AnyReleaseIndex, bytes, file);
    const buckets = new Set(index.buckets);
    return {
      indexes: index.buckets.map((bucket) => ({ file: bucket })),
      leaves: [...referencedNames(index, LIBRARY_BAKE_FILE_EXTENSIONS)].filter(
        (name) => !buckets.has(name),
      ),
    };
  }
  return {
    indexes: [],
    leaves: [
      ...referencedNames(
        decodeJsonFile(AnyReleaseBucket, bytes, file),
        LIBRARY_BAKE_FILE_EXTENSIONS,
      ),
    ],
  };
}

function contentType(file: string): string {
  const type = CONTENT_TYPES[extname(file)];
  if (type === undefined) throw new Error(`${file} has no content type to publish under`);
  return type;
}

export const libraryBakePublication: Publication<LibraryBakePin> = {
  prefix: "library-bake",
  indexFile: LIBRARY_BAKE_INDEX,
  leafNoun: "files",
  rebuildCommand: "library-bake --check",
  verification: libraryVerification,
  pinnedIndex: (pin) => pin.index,
  list: listed,
  contentType,
};

const LIBRARY_BAKE_POINTER = "latest.json";

export const libraryBakePointer: PointerAdapter<PinnedIndex> = pinnedIndexPointer(
  libraryBakePublication,
  listed,
  LIBRARY_BAKE_POINTER,
);
