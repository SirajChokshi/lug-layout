import { readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

const MIRROR = new URL("./layout-kernel.ts", import.meta.url);
const MODULE_SOURCE = new URL("../../../crates/brick-layout-wasm/src/", import.meta.url);
const MIRRORED_CODE = /^const ([A-Z][A-Z0-9_]*) = (-\d+);$/gmu;
const MODULE_CODE = /^(?:pub(?:\([a-z]+\))? )?const ([A-Z][A-Z0-9_]*): i32 = (-\d+);$/gmu;
const MIRROR_PREFIX_OF_MODULE = new Map([["lattice.rs", "LATTICE_"]]);

interface Code {
  readonly name: string;
  readonly value: number;
}

function codesIn(text: string, pattern: RegExp, source: string): Code[] {
  return [...text.matchAll(pattern)].map(([, name, value]) => ({
    name: `${source}${name}`,
    value: Number(value),
  }));
}

function moduleCodes(): Code[] {
  return readdirSync(MODULE_SOURCE)
    .filter((file) => file.endsWith(".rs"))
    .toSorted()
    .flatMap((file) =>
      codesIn(readFileSync(new URL(file, MODULE_SOURCE), "utf8"), MODULE_CODE, `${file} `),
    );
}

function sharedValues(codes: ReadonlyArray<Code>): Record<number, string[]> {
  const named = new Map<number, string[]>();
  for (const { name, value } of codes) named.set(value, [...(named.get(value) ?? []), name]);
  return Object.fromEntries([...named].filter(([, names]) => names.length > 1));
}

const mirrored = codesIn(readFileSync(MIRROR, "utf8"), MIRRORED_CODE, "");
const kernel = moduleCodes();

test("the TypeScript mirror of the layout module's codes gives each code its own value", () => {
  expect(mirrored.length).toBeGreaterThan(0);
  expect(sharedValues(mirrored)).toEqual({});
});

test("the layout module's codes, private ones included, each have their own value", () => {
  expect(kernel.length).toBeGreaterThan(0);
  expect(sharedValues(kernel)).toEqual({});
});

test("every code the TypeScript mirror names is one the layout module defines", () => {
  const defined = new Set(kernel.map(({ value }) => value));
  expect(mirrored.filter(({ value }) => !defined.has(value))).toEqual([]);
});

test("every code the TypeScript mirror names after a layout module code has that code's value", () => {
  const valuesByName = new Map<string, number[]>();
  for (const file of readdirSync(MODULE_SOURCE).filter((name) => name.endsWith(".rs"))) {
    const prefix = MIRROR_PREFIX_OF_MODULE.get(file) ?? "";
    const text = readFileSync(new URL(file, MODULE_SOURCE), "utf8");
    for (const { name, value } of codesIn(text, MODULE_CODE, prefix)) {
      valuesByName.set(name, [...(valuesByName.get(name) ?? []), value]);
    }
  }
  expect(
    mirrored.filter(({ name, value }) => {
      const values = valuesByName.get(name);
      return values !== undefined && (values.length !== 1 || values[0] !== value);
    }),
  ).toEqual([]);
});
