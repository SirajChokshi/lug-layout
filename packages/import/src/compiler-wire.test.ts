import { readdirSync, readFileSync } from "node:fs";
import { CompilerEnvelope, CompilerError } from "@brr/schema/bundle";
import { CompilerReplies } from "@brr/schema/compiler-replies";
import { decode, type Decoded, type Issue } from "@brr/schema/decode";
import { describe, expect, it } from "vitest";

const CORPUS = new URL("../../test-fixtures/compiler-wire/", import.meta.url);
const PROTOCOL_PIN = "protocol.json";
const HOST_PIN = "host.json";
const UNKNOWN_FIELD = "fieldTypeScriptDoesNotKnow";
const ERROR_STATUS = "error";
const OBJECT_TYPES: ReadonlySet<unknown> = new Set([
  "object",
  "strict_object",
  "loose_object",
  "object_with_rest",
]);
const WRAPPER_TYPES: ReadonlySet<unknown> = new Set([
  "nullable",
  "optional",
  "exact_optional",
  "nullish",
  "undefinedable",
]);
const TUPLE_TYPES: ReadonlySet<unknown> = new Set([
  "tuple",
  "strict_tuple",
  "loose_tuple",
  "tuple_with_rest",
]);

type Pointer = ReadonlyArray<string | number>;
type Fields = Record<string, unknown>;

interface Exchange {
  readonly name: string;
  readonly request: unknown;
  readonly reply: unknown;
}

interface DeclaredObject {
  readonly path: string;
  readonly keys: ReadonlyArray<string>;
}

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function field(schema: unknown, name: string): unknown {
  return isFields(schema) ? schema[name] : undefined;
}

function list(schema: unknown, name: string): ReadonlyArray<unknown> {
  const items = field(schema, name);
  return Array.isArray(items) ? items : [];
}

function entriesOf(schema: unknown): ReadonlyArray<readonly [string, unknown]> {
  const entries = field(schema, "entries");
  return isFields(entries) ? Object.entries(entries) : [];
}

function pipedSchemas(schema: unknown): ReadonlyArray<unknown> {
  return list(schema, "pipe")
    .slice(1)
    .filter((step) => field(step, "kind") === "schema");
}

function variantLabel(schema: unknown, option: unknown): string {
  const key = field(schema, "key");
  const tag = typeof key === "string" ? field(field(field(option, "entries"), key), "literal") : "";
  return `${String(key)}=${String(tag)}`;
}

function declaredObjects(
  schema: unknown,
  path: string,
  found: Map<unknown, DeclaredObject>,
  walked: Set<unknown>,
): void {
  if (!isFields(schema) || walked.has(schema)) return;
  walked.add(schema);
  for (const piped of pipedSchemas(schema)) declaredObjects(piped, path, found, walked);
  const type = schema["type"];
  if (OBJECT_TYPES.has(type)) {
    const entries = entriesOf(schema);
    found.set(schema, { path, keys: entries.map(([key]) => key) });
    for (const [key, entry] of entries) declaredObjects(entry, `${path}.${key}`, found, walked);
  } else if (WRAPPER_TYPES.has(type)) {
    declaredObjects(schema["wrapped"], path, found, walked);
  } else if (type === "array") {
    declaredObjects(schema["item"], `${path}[]`, found, walked);
  } else if (TUPLE_TYPES.has(type)) {
    list(schema, "items").forEach((item, at) =>
      declaredObjects(item, `${path}[${at}]`, found, walked),
    );
  } else if (type === "record") {
    declaredObjects(schema["value"], `${path}{}`, found, walked);
  } else if (type === "variant" || type === "union") {
    for (const option of list(schema, "options")) {
      declaredObjects(option, `${path}|${variantLabel(schema, option)}`, found, walked);
    }
  }
}

function chosenVariant(schema: Fields, value: unknown): unknown {
  const key = schema["key"];
  if (typeof key !== "string" || !isFields(value)) return undefined;
  return list(schema, "options").find(
    (option) => field(field(field(option, "entries"), key), "literal") === value[key],
  );
}

function visitObjects(
  schema: unknown,
  value: unknown,
  pointer: Pointer,
  onObject: (schema: unknown, value: Fields, pointer: Pointer) => void,
): void {
  if (!isFields(schema)) return;
  for (const piped of pipedSchemas(schema)) visitObjects(piped, value, pointer, onObject);
  const type = schema["type"];
  if (OBJECT_TYPES.has(type)) {
    if (!isFields(value)) return;
    onObject(schema, value, pointer);
    for (const [key, entry] of entriesOf(schema)) {
      if (key in value) visitObjects(entry, value[key], [...pointer, key], onObject);
    }
  } else if (WRAPPER_TYPES.has(type)) {
    if (value !== null && value !== undefined) {
      visitObjects(schema["wrapped"], value, pointer, onObject);
    }
  } else if (type === "array") {
    if (Array.isArray(value)) {
      value.forEach((item, at) => visitObjects(schema["item"], item, [...pointer, at], onObject));
    }
  } else if (TUPLE_TYPES.has(type)) {
    if (Array.isArray(value)) {
      list(schema, "items").forEach((item, at) =>
        visitObjects(item, value[at], [...pointer, at], onObject),
      );
    }
  } else if (type === "record") {
    if (isFields(value)) {
      for (const [key, item] of Object.entries(value)) {
        visitObjects(schema["value"], item, [...pointer, key], onObject);
      }
    }
  } else if (type === "variant") {
    visitObjects(chosenVariant(schema, value), value, pointer, onObject);
  } else if (type === "union") {
    throw new Error(`${["$", ...pointer].join(".")}: choose a union's option before reading it`);
  }
}

function withUnknownField(reply: unknown, pointer: Pointer): unknown {
  const copy = structuredClone(reply);
  let target = copy;
  for (const step of pointer) {
    target = Array.isArray(target) ? target[Number(step)] : field(target, String(step));
  }
  if (!isFields(target)) throw new Error(`nothing to add a field to at ${pointer.join(".")}`);
  target[UNKNOWN_FIELD] = true;
  return copy;
}

function issuesOf(decoded: Decoded<unknown>): ReadonlyArray<Issue> {
  return decoded.ok ? [] : decoded.issues;
}

function opOf(exchange: Exchange): keyof typeof CompilerReplies {
  const envelope = decode(CompilerEnvelope, exchange.request);
  if (!envelope.ok) throw new Error(`${exchange.name}: its request does not decode`);
  return envelope.value.request.op;
}

type ReplySchema = typeof CompilerError | (typeof CompilerReplies)[keyof typeof CompilerReplies];

function replySchema(exchange: Exchange): ReplySchema {
  return field(exchange.reply, "status") === ERROR_STATUS
    ? CompilerError
    : CompilerReplies[opOf(exchange)];
}

const corpus: ReadonlyArray<Exchange> = readdirSync(CORPUS)
  .filter((file) => file.endsWith(".json") && file !== PROTOCOL_PIN && file !== HOST_PIN)
  .toSorted()
  .map((name) => {
    const exchange: unknown = JSON.parse(readFileSync(new URL(name, CORPUS), "utf8"));
    return {
      name,
      request: field(exchange, "request"),
      reply: field(exchange, "reply"),
    };
  });

describe("the compiler wire corpus Rust writes", () => {
  it.each(corpus)("$name: TypeScript's strict request schema accepts the request", (exchange) => {
    expect(issuesOf(decode(CompilerEnvelope, exchange.request))).toEqual([]);
  });

  it.each(corpus)(
    "$name: the reply decodes strictly with the schema it is read with",
    (exchange) => {
      expect(issuesOf(decode(replySchema(exchange), exchange.reply))).toEqual([]);
    },
  );

  it.each(corpus)(
    "$name: a field TypeScript doesn't know fails the decode wherever Rust adds it",
    (exchange) => {
      const schema = replySchema(exchange);
      const pointers: Pointer[] = [];
      visitObjects(schema, exchange.reply, [], (_, __, pointer) => pointers.push(pointer));
      expect(pointers.length).toBeGreaterThan(0);
      const accepted = pointers.filter((pointer) => {
        const decoded = decode(schema, withUnknownField(exchange.reply, pointer));
        const at = ["$", ...pointer, UNKNOWN_FIELD].join(".");
        return decoded.ok || !decoded.issues.some((issue) => issue.path === at);
      });
      expect(accepted.map((pointer) => ["$", ...pointer].join("."))).toEqual([]);
    },
  );

  it("carries every field the reply schemas declare, so none is read without Rust sending it", () => {
    const declared = new Map<unknown, DeclaredObject>();
    const walked = new Set<unknown>();
    declaredObjects(CompilerError, ERROR_STATUS, declared, walked);
    for (const [op, schema] of Object.entries(CompilerReplies)) {
      declaredObjects(schema, op, declared, walked);
    }
    const carried = new Map<unknown, Set<string>>();
    for (const exchange of corpus) {
      visitObjects(replySchema(exchange), exchange.reply, [], (schema, value) => {
        const keys = carried.get(schema) ?? new Set<string>();
        for (const key of Object.keys(value)) keys.add(key);
        carried.set(schema, keys);
      });
    }
    const missing = [...declared].flatMap(([schema, object]) =>
      object.keys
        .filter((key) => !carried.get(schema)?.has(key))
        .map((key) => `${object.path}.${key}`),
    );
    expect(missing).toEqual([]);
  });
});
