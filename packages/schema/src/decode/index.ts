import * as v from "valibot";
import type { CodeText } from "../outcome/index.ts";

export type Issue = {
  readonly path: string;
  readonly message: string;
  readonly code?: CodeText;
};

export type Decoded<T> =
  | { readonly ok: true; readonly value: T }
  | { readonly ok: false; readonly issues: ReadonlyArray<Issue> };

const MOST_ISSUES_LISTED = 100;

export function issueText(issues: ReadonlyArray<Issue>): string {
  const listed = issues
    .slice(0, MOST_ISSUES_LISTED)
    .map((issue) => `${issue.path}: ${issue.message}`);
  const unlisted = issues.length - listed.length;
  return unlisted > 0 ? `${listed.join("; ")}; and ${unlisted} more` : listed.join("; ");
}

export function decode<const TSchema extends v.GenericSchema>(
  schema: TSchema,
  input: unknown,
  root = "$",
): Decoded<v.InferOutput<TSchema>> {
  const result = v.safeParse(schema, input);
  if (result.success) return { ok: true, value: result.output };
  return {
    ok: false,
    issues: result.issues.map((issue) => {
      const dotPath = v.getDotPath(issue);
      return { path: dotPath === null ? root : `${root}.${dotPath}`, message: issue.message };
    }),
  };
}

export function decodedOrThrow<T>(result: Decoded<T>, label: string): T {
  if (result.ok) return result.value;
  throw new Error(`${label}: ${issueText(result.issues)}`);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

export function forwardedTo<
  TInput extends Record<string, unknown>,
  TIssue extends v.BaseIssue<unknown>,
>(
  action: v.BaseValidation<TInput, TInput, TIssue>,
  key: string & keyof TInput,
): v.BaseValidation<TInput, TInput, TIssue> {
  return {
    ...action,
    "~run"(dataset, config) {
      const earlier = dataset.issues?.length ?? 0;
      const checked = action["~run"](dataset, config);
      const input: unknown = checked.value;
      const value = isRecord(input) ? input[key] : undefined;
      for (const issue of checked.issues?.slice(earlier) ?? []) {
        Object.assign(issue, {
          path: [...(issue.path ?? []), { type: "unknown", origin: "value", input, key, value }],
        });
      }
      return checked;
    },
  };
}
