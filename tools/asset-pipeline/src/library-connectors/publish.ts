import {
  LIBRARY_CONNECTORS_INDEX_FILE,
  type ConnectorPackage,
  type LibraryConnectorsPin,
} from "@brr/schema/bundle";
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

const PACKAGES: ReadonlyArray<ConnectorPackage> = ["connectivity", "connectors"];
const CONNECTOR_FILE_EXTENSIONS: ReadonlySet<string> = new Set([".json"]);

const NamedFile = v.looseObject({ file: v.string() });
const AnyReleaseIndex = v.looseObject({ connectivity: NamedFile, connectors: NamedFile });
const AnyReleasePackageIndex = v.looseObject({ parts: v.record(v.string(), v.unknown()) });

function listed(file: string, bytes: Uint8Array, pin?: LibraryConnectorsPin): IndexListing {
  if (file === LIBRARY_CONNECTORS_INDEX_FILE) {
    const top = decodeJsonFile(AnyReleaseIndex, bytes, file);
    const packageIndexes = new Set(PACKAGES.map((pkg) => top[pkg].file));
    return {
      indexes: PACKAGES.map((pkg) => ({
        file: top[pkg].file,
        ...(pin === undefined ? {} : { leaves: pin.records[pkg] }),
      })),
      leaves: [...referencedNames(top, CONNECTOR_FILE_EXTENSIONS)].filter(
        (name) => !packageIndexes.has(name),
      ),
    };
  }
  return {
    indexes: [],
    leaves: [
      ...referencedNames(
        decodeJsonFile(AnyReleasePackageIndex, bytes, file),
        CONNECTOR_FILE_EXTENSIONS,
      ),
    ],
  };
}

export const libraryConnectorsPublication: Publication<LibraryConnectorsPin> = {
  prefix: "library-connectors",
  indexFile: LIBRARY_CONNECTORS_INDEX_FILE,
  leafNoun: "records",
  rebuildCommand: "library-connectors --check",
  verification: libraryVerification,
  pinnedIndex: (pin) => pin.index,
  list: listed,
  contentType: () => "application/json",
};

const LIBRARY_CONNECTORS_POINTER = "latest.json";

export const libraryConnectorsPointer: PointerAdapter<PinnedIndex> = pinnedIndexPointer(
  libraryConnectorsPublication,
  listed,
  LIBRARY_CONNECTORS_POINTER,
);
