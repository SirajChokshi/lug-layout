import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  pinStarterInputs,
  starterInputProblems,
  starterOutsideParts,
  type LibraryFile,
  type StarterImport,
} from "./starter-inputs.ts";

const SOURCE = {
  kind: "github-mirror",
  repo: "ldraw/library",
  commit: "pinned",
  root: "ldraw",
} as const;

const LIBRARY: Readonly<Record<string, string>> = {
  "parts/tree.dat":
    "0 Tree\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 s/trunk.dat\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 stud.dat\n",
  "parts/s/trunk.dat": "0 ~Trunk\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 4-4cyli.dat\n",
  "p/4-4cyli.dat": "0 Cylinder\n4 16 1 0 0 0 0 1 -1 0 0 0 0 -1\n",
  "p/stud.dat": "0 Stud\n",
  "parts/3001.dat": "0 Brick 2 x 4\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 stud.dat\n",
};

const BUNDLE_CLOSURE = {
  "parts/3001.dat": "bundle",
  "p/stud.dat": "bundle",
};

const CAR: StarterImport = {
  path: "town/imports/abc/car.mpd",
  text: [
    "0 FILE car.ldr",
    "1 16 0 0 0 1 0 0 0 1 0 0 0 1 chassis.ldr",
    "1 4 0 -24 0 1 0 0 0 1 0 0 0 1 3001.dat",
    "0 FILE chassis.ldr",
    "1 2 0 0 0 1 0 0 0 1 0 0 0 1 tree.dat",
    "",
  ].join("\n"),
};

const read: LibraryFile = async (path) => {
  const text = LIBRARY[path];
  return text === undefined ? undefined : new TextEncoder().encode(text);
};

function sha256(text: string): string {
  return createHash("sha256").update(text).digest("hex");
}

describe("starter inputs", () => {
  it("pins every LDraw file a starter's imported files reach that the bundle closure doesn't hold, through submodels and subfiles", async () => {
    const directory = mkdtempSync(join(tmpdir(), "starter-inputs-"));
    const pin = await pinStarterInputs(SOURCE, [CAR], BUNDLE_CLOSURE, read, directory);

    expect(pin).toEqual({
      source: SOURCE,
      files: {
        "p/4-4cyli.dat": sha256(LIBRARY["p/4-4cyli.dat"] ?? ""),
        "parts/s/trunk.dat": sha256(LIBRARY["parts/s/trunk.dat"] ?? ""),
        "parts/tree.dat": sha256(LIBRARY["parts/tree.dat"] ?? ""),
      },
    });
    expect(await starterInputProblems(pin, SOURCE, [CAR], BUNDLE_CLOSURE, directory)).toEqual([]);
  });

  it("reports a part a starter places that no pin holds, a pin no starter places any more and another library commit", async () => {
    const directory = mkdtempSync(join(tmpdir(), "starter-inputs-"));
    const pin = await pinStarterInputs(SOURCE, [CAR], BUNDLE_CLOSURE, read, directory);
    const bench: StarterImport = {
      path: "town/imports/def/bench.ldr",
      text: "1 16 0 0 0 1 0 0 0 1 0 0 0 1 bench.dat\n",
    };
    const stale = {
      source: { ...SOURCE, commit: "older" },
      files: { ...pin.files, "parts/lamp.dat": sha256("0 Lamp\n") },
    };

    expect(
      await starterInputProblems(stale, SOURCE, [CAR, bench], BUNDLE_CLOSURE, directory),
    ).toEqual([
      "starter-inputs.json pins ldraw/library@older, but the bundle reads ldraw/library@pinned; run starter-inputs fetch",
      "a starter places bench.dat, which no pin holds; run starter-inputs fetch",
      "starter-inputs.json pins parts/lamp.dat, which no starter places; run starter-inputs fetch",
    ]);
  });

  it("asks only to restore a deleted or changed pinned file, never to fetch new pins for the subfiles it hides or names", async () => {
    const directory = mkdtempSync(join(tmpdir(), "starter-inputs-"));
    const pin = await pinStarterInputs(SOURCE, [CAR], BUNDLE_CLOSURE, read, directory);
    const tree = join(directory, "parts/tree.dat");
    const problems = [`${tree} is missing or isn't the pinned file; run starter-inputs restore`];

    rmSync(tree);
    expect(await starterInputProblems(pin, SOURCE, [CAR], BUNDLE_CLOSURE, directory)).toEqual(
      problems,
    );
    writeFileSync(tree, "0 Tree\n1 16 0 0 0 1 0 0 0 1 0 0 0 1 other.dat\n");
    expect(await starterInputProblems(pin, SOURCE, [CAR], BUNDLE_CLOSURE, directory)).toEqual(
      problems,
    );
  });

  it("records each starter import's library parts that the bundle doesn't list, through its submodels, leaving out the parts it defines itself", () => {
    const shed: StarterImport = {
      path: "town/imports/def/my-shed.mpd",
      text: [
        "0 FILE my-shed.ldr",
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 3001.dat",
        "1 16 0 -24 0 1 0 0 0 1 0 0 0 1 my-roof.dat",
        "0 FILE my-roof.dat",
        "0 My roof",
        "0 !LDRAW_ORG Unofficial_Part",
        "1 16 0 0 0 1 0 0 0 1 0 0 0 1 stud.dat",
        "",
      ].join("\n"),
    };
    const library = new Set([...Object.keys(LIBRARY), ...Object.keys(BUNDLE_CLOSURE)]);

    expect(starterOutsideParts([CAR, shed], library, new Set(["ldraw:3001"]))).toEqual({
      "town/imports/abc/car.mpd": ["ldraw:tree"],
    });
  });
});
