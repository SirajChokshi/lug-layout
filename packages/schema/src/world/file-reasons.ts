import { issueText, type Issue } from "../decode/index.ts";
import { CORE_REMEDY, type Reason } from "../outcome/index.ts";

export const WORLD_FILE_REASON = {
  empty: "lug:file-empty",
  incomplete: "lug:file-incomplete",
  notSaved: "lug:not-a-saved-file",
  damaged: "lug:file-damaged",
  newer: "lug:file-newer",
  plan: "lug:plan-file",
  world: "lug:world-file",
} as const;

export type WorldFileReasonCode = (typeof WORLD_FILE_REASON)[keyof typeof WORLD_FILE_REASON];

const COPIED_AGAIN: ReadonlySet<string> = new Set([
  WORLD_FILE_REASON.empty,
  WORLD_FILE_REASON.incomplete,
  WORLD_FILE_REASON.damaged,
]);

export function issuesReason(issues: ReadonlyArray<Issue>): Reason | null {
  const code = issues.find((issue) => issue.code !== undefined)?.code;
  if (code === undefined) return null;
  const remedies = COPIED_AGAIN.has(code) ? [{ code: CORE_REMEDY.copyAgain, subjects: [] }] : [];
  return {
    code,
    subjects: [],
    detail: issueText(issues),
    ...(remedies.length > 0 ? { remedies } : {}),
  };
}
