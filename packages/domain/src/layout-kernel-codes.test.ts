import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";

const RUST_SOURCES = ["state.rs", "network.rs", "track.rs"].map(
  (file) => new URL(`../../../crates/brick-layout-wasm/src/${file}`, import.meta.url),
);
const TYPESCRIPT_MIRROR = new URL("./layout-kernel.ts", import.meta.url);
const RUST_CODE = /^pub const ([A-Z_]+): i32 = (-\d+);$/gm;
const MIRRORED_CODE = /^(?:export )?const ([A-Z_]+) = (-\d+);$/gm;

function codesIn(source: string, pattern: RegExp): Array<readonly [string, number]> {
  return Array.from(source.matchAll(pattern), ([, name = "", value = ""]) => [name, Number(value)]);
}

it("keeps every status code the TypeScript mirror reads at the value the layout module's Rust returns, with no two Rust codes sharing a value", async () => {
  const rust = (await Promise.all(RUST_SOURCES.map((url) => readFile(url, "utf8")))).flatMap(
    (source) => codesIn(source, RUST_CODE),
  );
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
