import { RuleTester } from "oxlint/plugins-dev";
import { describe, it } from "vitest";
import { noInterfaceMerge } from "./no-interface-merge.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const merged = (name: string) => ({ messageId: "merged", data: { name } });

new RuleTester().run("no-interface-merge", noInterfaceMerge, {
  valid: [
    {
      code: "interface Face { readonly face: string }\ninterface Faces { readonly faces: string[] }",
      filename: "a.ts",
    },
    {
      code: 'import * as v from "valibot";\nexport const Point = v.object({ x: v.number() });\nexport type Point = v.InferOutput<typeof Point>;',
      filename: "a.ts",
    },
    {
      code: "export class Thing {}\nexport interface Thing { readonly extra: number }",
      filename: "a.ts",
    },
    {
      code: "export {};\ninterface Window { readonly local: number }\ndeclare global {\n  interface Window { readonly brrProbe: number }\n}",
      filename: "a.ts",
    },
    {
      code: 'declare module "valibot" {\n  interface Config { readonly probe?: string }\n}',
      filename: "a.ts",
    },
    {
      code: "namespace A {\n  export interface Shape { readonly a: number }\n}\nnamespace B {\n  export interface Shape { readonly b: number }\n}",
      filename: "a.ts",
    },
    {
      code: "export interface Shape { readonly a: number }\nexport namespace Q {\n  export interface Shape { readonly b: number }\n}",
      filename: "a.ts",
    },
    {
      code: "export function f(): void {\n  {\n    interface Local { readonly a: number }\n  }\n  {\n    interface Local { readonly b: number }\n  }\n}",
      filename: "a.ts",
    },
    {
      code: "export namespace L {\n  interface Shape { readonly a: number }\n}\nexport namespace L {\n  interface Shape { readonly b: number }\n}",
      filename: "a.ts",
    },
  ],
  invalid: [
    {
      code: "interface Shape { readonly face: string }\ninterface Shape { readonly faces: string[] }",
      filename: "a.ts",
      errors: [merged("Shape")],
    },
    {
      code: "export interface Shape { readonly face: string }\ninterface Shape { readonly faces: string[] }",
      filename: "a.ts",
      errors: [merged("Shape")],
    },
    {
      code: "interface Shape { readonly a: number }\ninterface Shape { readonly b: number }\nexport interface Shape { readonly c: number }",
      filename: "a.ts",
      errors: [merged("Shape"), merged("Shape")],
    },
    {
      code: "export {};\ndeclare global {\n  interface Window { readonly a: number }\n  interface Window { readonly b: number }\n}",
      filename: "a.ts",
      errors: [merged("Window")],
    },
    {
      code: "namespace A {\n  export interface Shape { readonly a: number }\n  export interface Shape { readonly b: number }\n}",
      filename: "a.ts",
      errors: [merged("Shape")],
    },
    {
      code: "export function f(): void {\n  interface Local { readonly a: number }\n  interface Local { readonly b: number }\n}",
      filename: "a.ts",
      errors: [merged("Local")],
    },
    {
      code: "export {};\ndeclare global {\n  interface Window { readonly a: number }\n}\ndeclare global {\n  interface Window { readonly b: number }\n}",
      filename: "a.ts",
      errors: [merged("Window")],
    },
    {
      code: 'declare module "valibot" {\n  interface BaseIssue { readonly a?: number }\n}\ndeclare module "valibot" {\n  interface BaseIssue { readonly b?: number }\n}',
      filename: "a.ts",
      errors: [merged("BaseIssue")],
    },
    {
      code: "export namespace A {\n  export interface Shape { readonly a: number }\n}\nexport namespace A {\n  export interface Shape { readonly b: number }\n}",
      filename: "a.ts",
      errors: [merged("Shape")],
    },
    {
      code: "export function f(k: number): void {\n  switch (k) {\n    case 1:\n      interface Local { readonly a: number }\n      break;\n    default:\n      interface Local { readonly b: number }\n  }\n}",
      filename: "a.ts",
      errors: [merged("Local")],
    },
    {
      code: "export {};\ndeclare namespace D {\n  interface Shape { readonly a: number }\n}\ndeclare namespace D {\n  interface Shape { readonly b: number }\n}",
      filename: "a.ts",
      errors: [merged("Shape")],
    },
    {
      code: "export namespace A.B {\n  export interface Shape { readonly a: number }\n}\nexport namespace A {\n  export namespace B {\n    export interface Shape { readonly b: number }\n  }\n}",
      filename: "a.ts",
      errors: [merged("Shape")],
    },
  ],
});
