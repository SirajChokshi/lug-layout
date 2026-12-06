import { readFile, readdir } from "node:fs/promises";
import { expect, it } from "vitest";

const RUST_SOURCE_DIRECTORY = new URL("../../../crates/brick-layout-wasm/src/", import.meta.url);
const MIRROR_PREFIX_OF_MODULE = new Map([["lattice.rs", "LATTICE_"]]);
const TYPESCRIPT_MIRROR = new URL("./layout-kernel.ts", import.meta.url);
const RUST_CODE = /^pub const ([A-Z_]+): i32 = (-\d+);$/gm;
const MIRRORED_CODE = /^(?:export )?const ([A-Z_]+) = (-\d+);$/gm;

function codesIn(source: string, pattern: RegExp): Array<readonly [string, number]> {
  return Array.from(source.matchAll(pattern), ([, name = "", value = ""]) => [name, Number(value)]);
}

async function rustCodesOf(file: string): Promise<Array<readonly [string, number]>> {
  const prefix = MIRROR_PREFIX_OF_MODULE.get(file) ?? "";
  const source = await readFile(new URL(file, RUST_SOURCE_DIRECTORY), "utf8");
  return codesIn(source, RUST_CODE).map(([name, value]) => [`${prefix}${name}`, value] as const);
}

it("keeps every status code the TypeScript mirror reads at the value the layout module's Rust returns, with no two Rust codes sharing a value", async () => {
  const rustFiles = (await readdir(RUST_SOURCE_DIRECTORY)).filter((file) => file.endsWith(".rs"));
  const rust = (await Promise.all(rustFiles.map(rustCodesOf))).flat();
  const mirrored = codesIn(await readFile(TYPESCRIPT_MIRROR, "utf8"), MIRRORED_CODE);
  const rustValue = new Map(rust);
  const sharedValues = rust.filter(
    ([name, value]) =>
      rust.findIndex(([, other]) => other === value) !== rust.findIndex(([n]) => n === name),
  );

  expect({
    mirrored: mirrored.length > 0,
    unlikeRust: mirrored.filter(([name, value]) => rustValue.get(name) !== value),
    sharedValues,
  }).toEqual({ mirrored: true, unlikeRust: [], sharedValues: [] });
});
