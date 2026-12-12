import { isDeepStrictEqual } from "node:util";
import { decode, decodedOrThrow } from "@brr/schema/decode";
import * as v from "valibot";

export const WIRE_CONSTANTS_FILE = "crates/brick-compile-wasm/constants.json";
export const WIRE_FIELDS_FILE = "packages/test-fixtures/compiler-wire/protocol.json";
export const WIRE_HOST_FILE = "packages/test-fixtures/compiler-wire/host.json";

const WireConstants = v.object({ protocol: v.object({ version: v.number() }) });
const WireFields = v.object({ fields: v.array(v.string()) });
const WireHost = v.object({ modules: v.record(v.string(), v.unknown()) });

const PATHS_SHOWN = 5;

export interface WirePin {
  readonly version: number;
  readonly fields: ReadonlyArray<string>;
  readonly modules: Readonly<Record<string, unknown>>;
}

export type ReadWireFile = (path: string) => string | null;

function decoded<TSchema extends v.GenericSchema>(
  schema: TSchema,
  read: ReadWireFile,
  path: string,
  label: string,
): v.InferOutput<TSchema> | null {
  const text = read(path);
  if (text === null) return null;
  return decodedOrThrow(decode(schema, JSON.parse(text)), `${label}:${path}`);
}

export function wirePin(read: ReadWireFile, label: string): WirePin | null {
  const constants = decoded(WireConstants, read, WIRE_CONSTANTS_FILE, label);
  const fields = decoded(WireFields, read, WIRE_FIELDS_FILE, label);
  const host = decoded(WireHost, read, WIRE_HOST_FILE, label);
  if (constants === null || fields === null || host === null) return null;
  return { version: constants.protocol.version, fields: fields.fields, modules: host.modules };
}

function listed(paths: ReadonlyArray<string>): string {
  const shown = paths.slice(0, PATHS_SHOWN).join(", ");
  return paths.length > PATHS_SHOWN ? `${shown} and ${paths.length - PATHS_SHOWN} more` : shown;
}

export interface Ancestry {
  readonly headHasBase: boolean;
}

function changedTargets(base: WirePin, head: WirePin): ReadonlyArray<string> {
  return Object.keys(head.modules)
    .filter((target) => !isDeepStrictEqual(base.modules[target], head.modules[target]))
    .toSorted();
}

export function protocolAdvanceProblem(
  base: WirePin,
  head: WirePin,
  { headHasBase }: Ancestry,
): string | null {
  if (head.version < base.version) {
    return headHasBase
      ? `the compiler protocol goes back from ${base.version} to ${head.version}`
      : `the head is behind the base: it speaks protocol ${head.version} and the base ${base.version}; merge the base in, then run the check again`;
  }
  if (head.version > base.version) return null;
  const before = new Set(base.fields);
  const after = new Set(head.fields);
  const added = head.fields.filter((field) => !before.has(field));
  const removed = base.fields.filter((field) => !after.has(field));
  const targets = changedTargets(base, head);
  const changes = [
    ...(added.length > 0 ? [`adds ${listed(added)}`] : []),
    ...(removed.length > 0 ? [`removes ${listed(removed)}`] : []),
    ...(targets.length > 0 ? [`changes the ${targets.join(" and ")} host interface`] : []),
  ];
  if (changes.length === 0) return null;
  return `the wire ${changes.join("; ")}, but stays at protocol ${head.version}, which the base already speaks with the old shape; bump protocol.version in ${WIRE_CONSTANTS_FILE} to ${base.version + 1}, then run \`pnpm wire-corpus\``;
}
