import { readFileSync } from "node:fs";
import { type AppRatchet } from "./app-code.ts";
import { type KernelPolicy } from "./crate-graph.ts";
import { type BasePolicy } from "./ratchet.ts";

const POLICY_FILE = new URL("../kernel-crates.json", import.meta.url);
export const POLICY_NAME = "tools/rust-boundary-check/kernel-crates.json";
const RATCHET_FILE = new URL("../app-ratchet.json", import.meta.url);
export const RATCHET_NAME = "tools/rust-boundary-check/app-ratchet.json";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function names(value: unknown, where: string): ReadonlyArray<string> {
  const items: unknown[] = Array.isArray(value) ? value : [];
  const found = items.filter((item): item is string => typeof item === "string");
  if (!Array.isArray(value) || found.length !== items.length) {
    throw new Error(`${where} must be a list of names`);
  }
  return found;
}

function policyObject(text: string): Record<string, unknown> {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error(`${POLICY_NAME} must hold an object`);
  return parsed;
}

function parsePolicy(text: string): KernelPolicy {
  const parsed = policyObject(text);
  return {
    kernel: names(parsed["kernel"], `${POLICY_NAME} kernel`),
    other: names(parsed["other"], `${POLICY_NAME} other`),
    allowed: names(parsed["allowed"], `${POLICY_NAME} allowed`),
    app: names(parsed["app"], `${POLICY_NAME} app`),
    importer: names(parsed["importer"], `${POLICY_NAME} importer`),
    partNumbers: names(parsed["partNumbers"], `${POLICY_NAME} partNumbers`),
  };
}

export function readPolicy(): KernelPolicy {
  return parsePolicy(readFileSync(POLICY_FILE, "utf8"));
}

export function parseBasePolicy(text: string): BasePolicy {
  const parsed = policyObject(text);
  const optional = (field: string) =>
    field in parsed ? names(parsed[field], `the base's ${POLICY_NAME} ${field}`) : null;
  return {
    kernel: names(parsed["kernel"], `the base's ${POLICY_NAME} kernel`),
    other: names(parsed["other"], `the base's ${POLICY_NAME} other`),
    app: optional("app"),
    importer: optional("importer"),
    partNumbers: optional("partNumbers"),
  };
}

function counts(value: unknown, where: string): Readonly<Record<string, number>> {
  if (!isRecord(value)) throw new Error(`${where} must be an object of line counts`);
  for (const [key, count] of Object.entries(value)) {
    if (typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
      throw new Error(`${where}["${key}"] must be a line count`);
    }
  }
  return Object.fromEntries(Object.entries(value).map(([key, count]) => [key, Number(count)]));
}

export function parseRatchet(text: string, where: string): AppRatchet {
  const parsed: unknown = JSON.parse(text);
  if (!isRecord(parsed)) throw new Error(`${where} must hold an object`);
  return {
    appLines: counts(parsed["appLines"], `${where} appLines`),
    frozen: names(parsed["frozen"], `${where} frozen`),
  };
}

export function readRatchet(): AppRatchet {
  return parseRatchet(readFileSync(RATCHET_FILE, "utf8"), RATCHET_NAME);
}
