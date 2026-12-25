import { BundleCompiler, BundleIndex, BundleLod, BundleModelEntry } from "@brr/schema/bundle";
import { expect, it } from "vitest";
import { manifestFile } from "../r2.test-support.ts";
import { sha256Hex } from "../r2.ts";
import {
  liveBundleLibraryBakeIndexes,
  liveBundleLibraryConnectorsIndexes,
} from "./live-bundles.ts";
import { partBundlePointer } from "./part-bundle-pointer.ts";

const encoder = new TextEncoder();

it.each([
  ["libraryBake", liveBundleLibraryBakeIndexes],
  ["libraryConnectors", liveBundleLibraryConnectorsIndexes],
] as const)(
  "reads the %s index every LOD manifest of the bundles the live app and the app it replaced pin names, skips bundles that name none or that no live app pins, and refuses without the pointer or a manifest",
  async (field, liveIndexes) => {
    const indexOf = (version: string) => ({ file: `${field}.json`, sha256: sha256Hex(version) });
    const objects = new Map<string, Uint8Array>();
    const read = async (key: string) => objects.get(key);
    await expect(liveIndexes(read)).rejects.toThrow("current/app.json is not served");
    const compilers: Record<string, unknown> = {
      unpinned: { file: "brick-compile", [field]: indexOf("old") },
      previous: { file: "brick-compile" },
      current: { file: "brick-compile", [field]: indexOf("new") },
    };
    for (const [version, compiler] of Object.entries(compilers)) {
      for (const lod of BundleLod.options) {
        objects.set(
          `${lod}/${manifestFile(version)}`,
          encoder.encode(JSON.stringify({ compiler })),
        );
      }
    }
    const pointer = partBundlePointer(async () => []);
    objects.set(
      pointer.key,
      pointer.encode({ current: manifestFile("current"), previous: manifestFile("previous") }),
    );

    expect(await liveIndexes(read)).toEqual([indexOf("new")]);

    objects.delete(`far/${manifestFile("previous")}`);
    await expect(liveIndexes(read)).rejects.toThrow(
      `far/${manifestFile("previous")} is not served`,
    );
  },
);

it("the bundle manifest's fields, its model entries' and its compiler's are exactly these, so a field naming a file the bundle walk can't reach, another publication's index or a name that isn't content-addressed, can't land until that publication's prune retains what the live bundle manifests name", () => {
  expect({
    manifest: Object.keys(BundleIndex.entries),
    model: Object.keys(BundleModelEntry.entries),
    compiler: Object.keys(BundleCompiler.entries),
  }).toEqual({
    manifest: [
      "bundleVersion",
      "unit",
      "upAxis",
      "lod",
      "source",
      "studPrimitives",
      "colors",
      "models",
      "catalogParts",
      "modified",
      "disclaimer",
      "inputs",
      "trackCatalog",
      "trackBrushes",
      "trackGate",
      "trackShapes",
      "tablePlane",
      "levelCrossing",
      "pierCourses",
      "compiler",
      "connectors",
      "connectivity",
      "crosswalk",
      "connectorPacks",
      "catalogPack",
      "meshPacks",
      "partTable",
      "creditTable",
      "thumbnails",
      "rollingDiagnostics",
      "libraryParts",
      "omrSets",
      "realSetInputs",
      "realElementStandIns",
      "elementExistence",
    ],
    model: [
      "name",
      "file",
      "origin",
      "set",
      "source",
      "authors",
      "licenses",
      "sections",
      "inlinePartsResolvedToOfficial",
      "instances",
      "lattice",
      "vehicles",
      "trackPieces",
      "sha256",
      "cover",
      "notDrawn",
      "errata",
      "farMesh",
      "glyph",
      "assemblies",
      "realSet",
    ],
    compiler: [
      "unofficialAllowlist",
      "vehicles",
      "primitives",
      "sectionVocabulary",
      "cavityProbe",
      "libraryBake",
      "libraryConnectors",
      "shadowLibrary",
      "libraryFiles",
    ],
  });
});
