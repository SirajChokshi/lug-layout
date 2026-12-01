import { readFile } from "node:fs/promises";
import { beforeAll, describe, expect, it } from "vitest";
import { BrickCompiler } from "./brick-compiler.ts";
import { lsynthInstances } from "./lsynth.ts";

const bundleRoot = new URL("../../../tools/asset-pipeline/dist/bundle/standard/", import.meta.url);

let compiler: BrickCompiler;

beforeAll(async () => {
  const manifest = JSON.parse(await readFile(new URL("manifest.json", bundleRoot), "utf8")) as {
    readonly compiler: { readonly file: string };
  };
  compiler = new BrickCompiler(
    new WebAssembly.Module(await readFile(new URL(manifest.compiler.file, bundleRoot))),
  );
});

const LSYNTH_PART = (name: string, title: string): ReadonlyArray<string> => [
  `0 FILE ${name}`,
  `0 ${title}`,
  `0 Name: ${name}`,
  "0 !LDRAW_ORG Unofficial_Part",
  "0 !KEYWORDS LSynth",
  "3 16 0 0 0 1 0 0 0 0 1",
];

function placed(color: number, part: string): string {
  return `1 ${color} 0 0 0 1 0 0 0 1 0 0 0 1 ${part}`;
}

function grouped(text: string) {
  const found = lsynthInstances(text, compiler.readModel(text));
  return found && { ...found, instanceElement: [...found.instanceElement] };
}

describe("LSynth hoses and strings in a model's own file", () => {
  it("takes a closed SYNTH block as one hose however many synthesized runs it holds, and counts nothing inside a block left open", () => {
    const text = [
      "0 FILE main.ldr",
      placed(4, "3003.dat"),
      "0 SYNTH BEGIN TECHNIC_RIBBED_HOSE 0",
      "0 SYNTH SYNTHESIZED BEGIN",
      placed(16, "79.dat"),
      placed(16, "80.dat"),
      "0 SYNTH SYNTHESIZED END",
      "0 SYNTH SYNTHESIZED BEGIN",
      placed(16, "80.dat"),
      "0 SYNTH SYNTHESIZED END",
      "0 SYNTH END",
      "0 SYNTH BEGIN HOSE_FLEXIBLE_8.5L 0",
      "0 SYNTH SYNTHESIZED BEGIN",
      placed(16, "756.dat"),
      placed(4, "3001.dat"),
    ].join("\n");

    expect(grouped(text)).toEqual({
      labels: ["TECHNIC_RIBBED_HOSE"],
      colors: [0],
      instanceElement: [-1, 0, 0, 0, -1, -1],
    });
  });

  it("takes a run of the file's own LSynth parts as one string, a real part between two runs as their end, and the same submodel placed twice as two strings", () => {
    const text = [
      "0 FILE main.ldr",
      placed(16, "crane.ldr"),
      placed(16, "crane.ldr"),
      "0 FILE crane.ldr",
      placed(0, "set - ls60.dat"),
      placed(0, "set - ls60.dat"),
      placed(7, "3001.dat"),
      placed(0, "set - ls60.dat"),
      ...LSYNTH_PART("set - ls60.dat", "~LSynth Short Straight String Segment"),
    ].join("\n");

    expect(grouped(text)).toEqual({
      labels: Array(4).fill("Short Straight String Segment"),
      colors: [0, 0, 0, 0],
      instanceElement: [0, 0, -1, 1, 2, 2, -1, 3],
    });
  });

  it("groups nothing when the compiler's instances don't match the file walked", () => {
    const text = [
      "0 FILE main.ldr",
      placed(0, "set - ls51.dat"),
      ...LSYNTH_PART("set - ls51.dat", 'LSynth Synthesis Part - "Hose middle piece"'),
    ].join("\n");
    const read = compiler.readModel(text);

    expect(lsynthInstances(text, { ...read, instanceColor: Uint32Array.from([4]) })).toBeNull();
    expect(grouped(text)?.labels).toEqual(["Hose middle piece"]);
  });
});
