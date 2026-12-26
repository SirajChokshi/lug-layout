import * as v from "valibot";

const Item = v.object({
  id: v.string(),
  number: v.nullable(v.number()),
  label: v.string(),
  detail: v.string(),
});

const Table = v.object({
  id: v.string(),
  title: v.string(),
  details: v.string(),
  setupId: v.string(),
  drawing: v.nullable(v.string()),
  notes: v.array(v.string()),
  problems: v.array(v.string()),
  items: v.array(Item),
});

export const SetupChecklist = v.object({
  version: v.literal(1),
  id: v.string(),
  worldId: v.string(),
  planId: v.string(),
  worldName: v.string(),
  planName: v.string(),
  savedAt: v.number(),
  event: v.array(v.string()),
  overview: v.nullable(v.string()),
  tables: v.array(Table),
  extras: v.array(Item),
  warnings: v.array(v.string()),
  disclaimer: v.string(),
});

export const SetupProgress = v.array(v.string());

export type SetupChecklist = v.InferOutput<typeof SetupChecklist>;
export type SetupItem = v.InferOutput<typeof Item>;
export type SetupTable = v.InferOutput<typeof Table>;

export function decodeSetupChecklist(raw: unknown): SetupChecklist {
  const parsed = v.safeParse(SetupChecklist, raw);
  if (!parsed.success) throw new Error("The saved setup checklist can't be read by this browser.");
  return parsed.output;
}

export function decodeSetupProgress(raw: unknown): Set<string> {
  if (raw === undefined) return new Set();
  const parsed = v.safeParse(SetupProgress, raw);
  if (!parsed.success) throw new Error("The saved setup progress can't be read by this browser.");
  return new Set(parsed.output);
}
