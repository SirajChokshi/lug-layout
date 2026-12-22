import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { RuleTester } from "oxlint/plugins-dev";
import { afterAll, describe, it } from "vitest";
import { layoutKernelOffMainThread } from "./layout-kernel-off-main-thread.ts";

RuleTester.describe = describe;
RuleTester.it = it;

const WORKER_HOST = "packages/workers/layout-worker/package.json";
const DOMAIN: Readonly<Record<string, string>> = {
  "packages/domain/package.json": JSON.stringify({
    name: "@brr/domain",
    exports: { ".": "./src/index.ts", "./world": "./src/world.ts" },
  }),
  "packages/domain/src/index.ts":
    'export { KernelRestFaces } from "./kernel-rest-faces.ts";\nexport * from "./world.ts";\n',
  "packages/domain/src/kernel-rest-faces.ts": "export class KernelRestFaces {}\n",
  "packages/domain/src/world.ts": "export class World {}\n",
  "packages/client/src/edit/re-ns.ts": 'export * as d from "@brr/domain";\n',
  "packages/client/src/edit/re-kernel.ts":
    'export { KernelRestFaces as Faces } from "@brr/domain";\n',
};

function workspace(withWorker: boolean): string {
  const root = mkdtempSync(join(tmpdir(), "layout-kernel-off-main-thread-"));
  const files: Record<string, string> = {
    "pnpm-workspace.yaml": 'packages:\n  - "packages/*"\n',
    ...DOMAIN,
  };
  if (withWorker) files[WORKER_HOST] = '{ "name": "@brr/layout-worker" }\n';
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), text);
  }
  return root;
}

const hosted = workspace(true);
const unhosted = workspace(false);
afterAll(() => {
  for (const root of [hosted, unhosted]) rmSync(root, { recursive: true, force: true });
});

const options = [{ workerHost: WORKER_HOST }];
const inEditor = (root: string, code: string) => ({
  code,
  filename: join(root, "packages/client/src/edit/editor.ts"),
  options,
});
const inDomain = (code: string) => ({
  code,
  filename: join(hosted, "packages/domain/src/rest.ts"),
  options: [{ workerHost: WORKER_HOST, scope: "shared" }],
});
const flagged = (code: string, messageId = "synchronousKernel") => ({
  ...inEditor(hosted, code),
  errors: [{ messageId }],
});

new RuleTester().run("layout-kernel-off-main-thread", layoutKernelOffMainThread, {
  valid: [
    inEditor(
      unhosted,
      'import { LayoutKernel } from "@brr/domain";\nexport const k = LayoutKernel;\n',
    ),
    inEditor(unhosted, "export const made = WebAssembly.instantiate(bytes, {});\n"),
    inEditor(
      unhosted,
      'import * as domain from "@brr/domain";\nexport const faces = new domain.KernelRestFaces();\n',
    ),
    inEditor(
      hosted,
      'import type { LayoutKernel } from "@brr/domain";\nexport type K = LayoutKernel;\n',
    ),
    inEditor(
      hosted,
      'import { type KernelJoin } from "@brr/domain";\nexport type J = KernelJoin;\n',
    ),
    inEditor(
      hosted,
      'import { KernelizedView } from "./view.ts";\nexport const v = KernelizedView;\n',
    ),
    inEditor(
      hosted,
      'import { View as KernelView } from "./view.ts";\nexport const v = KernelView;\n',
    ),
    inEditor(hosted, "export const module = WebAssembly.compile(bytes);\n"),
    inEditor(hosted, 'export const hasWasm = typeof WebAssembly === "object";\n'),
    inEditor(hosted, 'export const hasWasm = typeof globalThis.WebAssembly === "object";\n'),
    inEditor(
      hosted,
      "export const held: { instance: WebAssembly.Instance | null } = { instance: null };\n",
    ),
    inEditor(
      hosted,
      'import * as domain from "@brr/domain";\nexport const world = new domain.World();\n',
    ),
    inEditor(hosted, 'import * as world from "@brr/domain/world";\nexport const all = world;\n'),
    inEditor(hosted, 'export const later = import("@brr/domain/world");\n'),
    inEditor(hosted, 'export const hasScheduler = "scheduler" in globalThis;\n'),
    inEditor(hosted, "export const width = () => window.innerWidth;\n"),
    inEditor(
      hosted,
      'export const starters = import.meta.glob("../starters/**/*", { query: "?url", eager: true });\n',
    ),
    inEditor(hosted, 'import { d } from "./re-ns.ts";\nexport const world = new d.World();\n'),
    inDomain(
      'import { KernelRestFaces } from "./kernel-rest-faces.ts";\nexport const faces = new KernelRestFaces();\n',
    ),
  ],
  invalid: [
    flagged('import { LayoutKernel } from "@brr/domain";\nexport const k = LayoutKernel;\n'),
    flagged('import { LayoutKernel as LK } from "@brr/domain";\nexport const k = LK;\n'),
    flagged(
      'import { KernelSparseConnectorFinder } from "@brr/domain";\nexport const f = KernelSparseConnectorFinder;\n',
    ),
    flagged(
      'import { LayoutKernelLoader } from "../layout/layout-kernel-loader.ts";\nexport const l = LayoutKernelLoader;\n',
    ),
    flagged(
      'import * as domain from "@brr/domain";\nexport const faces = new domain.KernelRestFaces();\n',
    ),
    flagged(
      'import domain from "@brr/domain";\nexport const faces = new domain.KernelRestFaces();\n',
    ),
    flagged(
      'import * as domain from "@brr/domain";\nconst { KernelRestFaces } = domain;\nexport const faces = new KernelRestFaces();\n',
    ),
    flagged(
      'import * as domain from "@brr/domain";\nexport const all = domain;\n',
      "kernelNamespace",
    ),
    flagged('export const later = import("@brr/domain");\n', "kernelImport"),
    flagged("export const later = (path: string) => import(path);\n", "kernelImport"),
    flagged("export const made = WebAssembly.instantiate(bytes, {});\n"),
    flagged("export const streamed = WebAssembly.instantiateStreaming(response);\n"),
    flagged("export const instance = new WebAssembly.Instance(module, {});\n"),
    flagged("export const made = globalThis.WebAssembly.instantiate(bytes, {});\n"),
    flagged('export const made = WebAssembly["instantiate"](bytes, {});\n'),
    flagged("export const make = Reflect.construct(WebAssembly.Instance, [module]);\n"),
    flagged("const { instantiate } = WebAssembly;\nexport const made = instantiate(bytes, {});\n"),
    flagged(
      "const wasm = WebAssembly;\nexport const made = wasm.instantiate(bytes, {});\n",
      "webAssemblyHandedOn",
    ),
    flagged('import { d } from "./re-ns.ts";\nexport const faces = new d.KernelRestFaces();\n'),
    flagged('import { Faces } from "./re-kernel.ts";\nexport const faces = new Faces();\n'),
    flagged('export const w = Reflect.get(globalThis, "WebAssembly");\n', "webAssemblyHandedOn"),
    flagged(
      'const KEY = "WebAssembly";\nexport const w = globalThis[KEY];\n',
      "webAssemblyHandedOn",
    ),
    flagged("export const all = Object.values(globalThis);\n", "webAssemblyHandedOn"),
    flagged(
      "const serve = (scope: object) => scope;\nexport const host = serve(self);\n",
      "webAssemblyHandedOn",
    ),
    {
      ...inEditor(hosted, "export const made = globalThis.self.WebAssembly.instantiate(bytes);\n"),
      errors: [{ messageId: "synchronousKernel" }, { messageId: "webAssemblyHandedOn" }],
    },
    flagged("export const made = document.defaultView.WebAssembly.instantiate(bytes);\n"),
    flagged('export const later = eval("1");\n', "runtimeCode"),
    flagged('export const later = globalThis.eval("1");\n', "runtimeCode"),
    flagged(
      'const body = "return 1";\nexport const run = (() => 0).constructor(body)();\n',
      "runtimeCode",
    ),
    flagged('export const run = new Function("return 1");\n', "runtimeCode"),
    flagged('export const later = setTimeout("1", 0);\n', "runtimeCode"),
    flagged('import init from "./layout.wasm?init";\nexport const go = init;\n', "kernelImport"),
    flagged('export const later = import("./layout.wasm");\n', "kernelImport"),
    flagged(
      'export const all = import.meta.glob("./*.bin", { query: "?init" });\n',
      "kernelImport",
    ),
    flagged('export const later = import("data:text/javascript,1");\n', "kernelImport"),
    {
      ...inDomain("export const made = WebAssembly.instantiate(bytes, {});\n"),
      errors: [{ messageId: "synchronousKernel" }],
    },
  ],
});
