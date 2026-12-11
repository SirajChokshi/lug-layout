import { existsSync, readdirSync, readFileSync } from "node:fs";
import { expect, test } from "vitest";

type Kind = "error" | "result sentinel" | "input sentinel" | "internal marker";

interface RustConst {
  readonly file: string;
  readonly name: string;
  readonly value: number;
  readonly kind: Kind;
}

interface Mirrored {
  readonly name: string;
  readonly value: number;
}

const MIRROR = new URL("./layout-kernel.ts", import.meta.url);
const MODULE_SOURCE = new URL("../../../crates/brick-layout-wasm/src/", import.meta.url);
const CORE_SOURCE = new URL("../../../crates/brick-layout/src/", import.meta.url);
const I32_MIN = -(2 ** 31);
const RUST_CONST = /^(pub(?:\([a-z]+\))? )?const ([A-Z][A-Z0-9_]*): i32 = (-\d+|i32::MIN);$/gmu;
const MIRRORED_CONST = /^(?:export )?const ([A-Z][A-Z0-9_]*) = (-(?:0x[0-9a-f]+|\d+));$/gmu;
const IMPORT =
  /^use (crate|brick_layout)::([a-z_]+)::(?:\{([^}]*)\}|([A-Za-z_][A-Za-z0-9_]*));$/gmu;
const INPUT_SENTINEL = /^NO_/u;
const MIRROR_PREFIX_OF_MODULE = new Map([
  ["lattice.rs", "LATTICE_"],
  ["solver.rs", "SOLVER_"],
]);

function rustValue(text: string): number {
  return text === "i32::MIN" ? I32_MIN : Number(text);
}

function source(root: URL, file: string): string {
  return readFileSync(new URL(file, root), "utf8");
}

function constsIn(text: string): ReadonlyArray<{ name: string; value: number; exported: boolean }> {
  return [...text.matchAll(RUST_CONST)].map(([, visibility, name = "", value = ""]) => ({
    name,
    value: rustValue(value),
    exported: visibility !== undefined,
  }));
}

function importsIn(text: string, from: "crate" | "brick_layout"): Array<[string, string]> {
  return [...text.matchAll(IMPORT)]
    .filter(([, root]) => root === from)
    .flatMap(([, , module = "", group, single]) =>
      (group ?? single ?? "")
        .split(",")
        .map((name) => name.trim())
        .filter((name) => /^[A-Z][A-Z0-9_]*$/u.test(name))
        .map((name): [string, string] => [module, name]),
    );
}

function coreConst(module: string, name: string): number | null {
  const file = [`${module}.rs`, `${module}/mod.rs`].find((path) =>
    existsSync(new URL(path, CORE_SOURCE)),
  );
  if (file === undefined) return null;
  const found = constsIn(source(CORE_SOURCE, file)).find(
    (item) => item.exported && item.name === name,
  );
  return found ? found.value : null;
}

const files = readdirSync(MODULE_SOURCE)
  .filter((file) => file.endsWith(".rs"))
  .toSorted();
const texts = new Map(files.map((file) => [file, source(MODULE_SOURCE, file)]));

const kernel: ReadonlyArray<RustConst> = files.flatMap((file) => {
  const text = texts.get(file) ?? "";
  const own = constsIn(text).map(({ name, value, exported }): RustConst => ({
    file,
    name,
    value,
    kind: exported ? "error" : INPUT_SENTINEL.test(name) ? "input sentinel" : "internal marker",
  }));
  const results = importsIn(text, "brick_layout").flatMap(([module, name]): RustConst[] => {
    const value = coreConst(module, name);
    return value === null ? [] : [{ file, name, value, kind: "result sentinel" }];
  });
  return [...own, ...results];
});

const errors = kernel.filter(({ kind }) => kind === "error");
const sentinels = kernel.filter(
  ({ kind }) => kind === "input sentinel" || kind === "result sentinel",
);
const markers = kernel.filter(({ kind }) => kind === "internal marker");

function returnableErrors(file: string): ReadonlyArray<RustConst> {
  const imported = importsIn(texts.get(file) ?? "", "crate");
  return errors.filter(
    (error) =>
      error.file === file ||
      imported.some(([module, name]) => `${module}.rs` === error.file && name === error.name),
  );
}

function pairs(mirroredName: string, rustName: string): boolean {
  return mirroredName === rustName || mirroredName.endsWith(`_${rustName}`);
}

function sharedValues(
  named: ReadonlyArray<{ name: string; value: number }>,
): Record<number, string[]> {
  const byValue = new Map<number, string[]>();
  for (const { name, value } of named) byValue.set(value, [...(byValue.get(value) ?? []), name]);
  return Object.fromEntries([...byValue].filter(([, names]) => names.length > 1));
}

const mirrored: ReadonlyArray<Mirrored> = [
  ...readFileSync(MIRROR, "utf8").matchAll(MIRRORED_CONST),
].map(([, name = "", value = ""]) => ({ name, value: -Number(value.slice(1)) }));
const mirroredSentinels = mirrored.filter(({ name }) =>
  sentinels.some((sentinel) => pairs(name, sentinel.name)),
);
const mirroredErrors = mirrored.filter((item) => !mirroredSentinels.includes(item));

test("the layout module's error codes each have their own value, and so do their TypeScript mirrors", () => {
  expect(errors.length).toBeGreaterThan(0);
  expect(
    sharedValues(errors.map(({ file, name, value }) => ({ name: `${file} ${name}`, value }))),
  ).toEqual({});
  expect(sharedValues(mirroredErrors)).toEqual({});
  const defined = new Set(errors.map(({ value }) => value));
  expect(mirroredErrors.filter(({ value }) => !defined.has(value))).toEqual([]);
});

test("a result sentinel is never an error code the module returning it can return", () => {
  const clashes = sentinels
    .filter(({ kind }) => kind === "result sentinel")
    .flatMap((sentinel) =>
      returnableErrors(sentinel.file)
        .filter(({ value }) => value === sentinel.value)
        .map((error) => `${sentinel.file} ${sentinel.name} = ${error.file} ${error.name}`),
    );
  expect(
    clashes,
    "a module returns its own error codes and the ones it imports with use crate::",
  ).toEqual([]);
});

test("an input sentinel or internal marker never takes the value of any of the layout module's error codes", () => {
  const clashes = kernel
    .filter(({ kind }) => kind === "input sentinel" || kind === "internal marker")
    .flatMap((constant) =>
      errors
        .filter(({ value }) => value === constant.value)
        .map((error) => `${constant.file} ${constant.name} = ${error.file} ${error.name}`),
    );
  expect(clashes).toEqual([]);
});

test("input sentinels, result sentinels and internal markers are read from Rust, and each sentinel's TypeScript mirror carries its value", () => {
  const mismatched = mirroredSentinels.flatMap(({ name, value }) =>
    sentinels
      .filter((sentinel) => pairs(name, sentinel.name) && sentinel.value !== value)
      .map(
        (sentinel) =>
          `${name} ${value} against ${sentinel.file} ${sentinel.name} ${sentinel.value}`,
      ),
  );
  expect(mismatched).toEqual([]);
  const unmirrored = sentinels
    .filter(({ kind }) => kind === "input sentinel")
    .filter((sentinel) => !mirrored.some(({ name }) => pairs(name, sentinel.name)))
    .map(({ file, name }) => `${file} ${name}`);
  expect(unmirrored).toEqual([]);
  const mirroredMarkers = markers
    .filter((marker) => mirrored.some(({ name }) => pairs(name, marker.name)))
    .map(({ file, name }) => `${file} ${name}`);
  expect(mirroredMarkers).toEqual([]);
});

test("an error code the TypeScript mirror names after a layout module error code has that code's value", () => {
  const valuesByName = new Map<string, number[]>();
  for (const { file, name, value } of errors) {
    const mirroredName = `${MIRROR_PREFIX_OF_MODULE.get(file) ?? ""}${name}`;
    valuesByName.set(mirroredName, [...(valuesByName.get(mirroredName) ?? []), value]);
  }
  expect(
    mirroredErrors.filter(({ name, value }) => {
      const values = valuesByName.get(name);
      return values !== undefined && (values.length !== 1 || values[0] !== value);
    }),
  ).toEqual([]);
});

test("the road world's refusals take the −140 decade, each pinned to its value", () => {
  expect(
    Object.fromEntries(
      errors.filter(({ file }) => file === "roads.rs").map(({ name, value }) => [name, value]),
    ),
  ).toEqual({
    UNKNOWN_ROADS: -140,
    UNKNOWN_ROAD_SURFACE: -141,
    UNKNOWN_ROAD_BODY: -142,
    UNKNOWN_ROAD_VIEW: -143,
    UNKNOWN_ROAD_PLACEMENT: -144,
    BAD_ROAD_STAGING: -145,
    BAD_ROAD_POSE: -146,
  });
});

test("the placement check's refusals take the −150 decade, each pinned to its value", () => {
  expect(
    Object.fromEntries(
      errors.filter(({ file }) => file === "check.rs").map(({ name, value }) => [name, value]),
    ),
  ).toEqual({
    UNKNOWN_CHECK_SOLVER: -150,
    UNKNOWN_CHECK_BODIES: -151,
    UNKNOWN_CHECK_RESTS: -152,
    BAD_CHECK_POSE: -153,
    BAD_CHECK_STAGING: -154,
    BAD_CHECK_OP: -155,
    UNKNOWN_CHECK_CONNECTOR: -156,
  });
});

test("the placement search's refusals take the −170 decade, each pinned to its value", () => {
  expect(
    Object.fromEntries(
      errors.filter(({ file }) => file === "walk.rs").map(({ name, value }) => [name, value]),
    ),
  ).toEqual({
    UNKNOWN_SEARCH: -170,
    UNKNOWN_SEARCH_SOLVER: -171,
    UNKNOWN_SEARCH_BODIES: -172,
    UNKNOWN_SEARCH_RESTS: -173,
    BAD_SEARCH_WINDOW: -174,
    BAD_SEARCH_STAGING: -175,
    SEARCH_IDLE: -176,
    SEARCH_MEMO_FULL: -177,
  });
});
