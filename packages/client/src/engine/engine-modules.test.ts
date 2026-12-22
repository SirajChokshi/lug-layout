import { LINK_PROGRESS_SHARE, type ILinkProgressShare } from "@brr/catalog";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { createHash } from "node:crypto";
import { afterEach, describe, expect, it, vi } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { ENGINE_MODULES } from "../tokens.ts";
import {
  EngineModuleUnreachable,
  type EngineModuleSources,
  type IEngineModules,
} from "./engine-modules.ts";

const HTTP_NOT_FOUND = 404;
const HTTP_UNAVAILABLE = 503;
const HTTP_SERVER_ERROR = 500;
const ALL_WAITS_MS = 31_000;
const SILENCE_LIMIT_MS = 55_000;
const LAYOUT_URL = "https://app.test/assets/brick-layout-0123abcd.wasm";
const silentPeers: ILinkProgressShare = { share: () => undefined, listen: () => undefined };

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

async function shippedImports(
  name: "compiler" | "layout",
): Promise<WebAssembly.ModuleImportDescriptor[]> {
  return WebAssembly.Module.imports(new WebAssembly.Module(await engineModuleBytes(name)));
}

function engineModules(engine: EngineModuleSources): IEngineModules {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused", engine }));
  container.rebind(LINK_PROGRESS_SHARE).toConstantValue(silentPeers);
  return container.get(ENGINE_MODULES);
}

type Answer = Uint8Array<ArrayBuffer> | number | "network error" | "silence";

function answering(answers: ReadonlyArray<Answer>): { calls: () => number } {
  let calls = 0;
  vi.stubGlobal("fetch", (_url: string, init?: RequestInit) => {
    const answer = answers[Math.min(calls, answers.length - 1)] ?? "network error";
    calls += 1;
    if (answer === "network error") return Promise.reject(new TypeError("Failed to fetch"));
    if (answer === "silence") {
      return new Promise<Response>((_answer, refuse) => {
        init?.signal?.addEventListener("abort", () =>
          refuse(new DOMException("aborted", "AbortError")),
        );
      });
    }
    if (typeof answer === "number") return Promise.resolve(new Response(null, { status: answer }));
    return Promise.resolve(new Response(answer));
  });
  return { calls: () => calls };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("engine modules from the sources a composition root passes", () => {
  it("ships modules that ask the host only for what the app provides: brr.now for the compiler, and brr.pause, whether a walk should pause, for the layout module", async () => {
    expect(await shippedImports("compiler")).toEqual([
      { module: "brr", name: "now", kind: "function" },
    ]);
    expect(await shippedImports("layout")).toEqual([
      { module: "brr", name: "pause", kind: "function" },
    ]);
  });

  it("fetches a module by url, compiles it once per page, and has none for a null source", async () => {
    const bytes = await engineModuleBytes("layout");
    const url = `data:application/wasm;base64,${Buffer.from(bytes).toString("base64")}`;
    const modules = engineModules({ layout: { url }, compiler: null, sim: null });
    const layout = await modules.module("layout");
    expect(layout).toBeInstanceOf(WebAssembly.Module);
    expect(WebAssembly.Module.exports(layout as WebAssembly.Module)).toContainEqual({
      name: "brr_layout_protocol",
      kind: "function",
    });
    expect(await modules.module("layout")).toBe(layout);
    expect(await modules.module("compiler")).toBeNull();
  });

  it("names a module by the SHA-256 of the bytes it compiled, so a rebuild served at the same url gets another name", async () => {
    const built = await engineModuleBytes("layout");
    const rebuilt = await engineModuleBytes("compiler");
    const served = { layout: { url: LAYOUT_URL }, compiler: null, sim: null };

    answering([built]);
    const first = await engineModules(served).digest("layout");
    answering([rebuilt]);
    const second = await engineModules(served).digest("layout");

    expect([first, second]).toEqual([sha256(built), sha256(rebuilt)]);
    expect(
      await engineModules({ layout: null, compiler: null, sim: null }).digest("layout"),
    ).toBeNull();
  });

  it("names the module and the answer when its url doesn't serve it", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(null, { status: HTTP_NOT_FOUND })));
    const modules = engineModules({
      layout: { url: "/assets/missing.wasm" },
      compiler: null,
      sim: null,
    });
    await expect(modules.module("layout")).rejects.toThrow(
      "the layout module at /assets/missing.wasm answered 404",
    );
  });

  it("downloads a module again after a dropped connection and a 503, as the import worker's reads do", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    const network = answering([
      "network error",
      HTTP_UNAVAILABLE,
      await engineModuleBytes("layout"),
    ]);
    const modules = engineModules({ layout: { url: LAYOUT_URL }, compiler: null, sim: null });

    const loading = modules.module("layout");
    await vi.advanceTimersByTimeAsync(ALL_WAITS_MS);

    expect(await loading).toBeInstanceOf(WebAssembly.Module);
    expect(network.calls()).toBe(3);
  });

  it("fails a module download that hears nothing for 55 s, naming the file", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
    answering(["silence"]);
    const modules = engineModules({ layout: { url: LAYOUT_URL }, compiler: null, sim: null });

    const stalled = modules.module("layout");
    stalled.catch(() => undefined);
    await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS);

    await expect(stalled).rejects.toThrow(`GET ${LAYOUT_URL} sent nothing for 55 s`);
  });

  it.each([
    ["a dropped connection", "network error", true],
    ["a 503", HTTP_UNAVAILABLE, true],
    ["a 500", HTTP_SERVER_ERROR, true],
    ["55 s of silence", "silence", true],
    ["a 404", HTTP_NOT_FOUND, false],
  ] as const)(
    "after %s outlasts the fetch's retries, calls the module unreachable, to wait for, only when it can come back",
    async (_, answer, unreachable) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "performance"] });
      answering([answer]);
      const loading = engineModules({
        layout: { url: LAYOUT_URL },
        compiler: null,
        sim: null,
      }).module("layout");
      const settled = loading.then(
        () => null,
        (error: unknown) => error,
      );
      await vi.advanceTimersByTimeAsync(SILENCE_LIMIT_MS + ALL_WAITS_MS);
      const error = await settled;

      expect({
        failed: error instanceof Error,
        unreachable: error instanceof EngineModuleUnreachable,
      }).toEqual({ failed: true, unreachable });
    },
  );

  it("forgets a module that failed, so the next request downloads it afresh", async () => {
    const network = answering([HTTP_NOT_FOUND, await engineModuleBytes("layout")]);
    const modules = engineModules({ layout: { url: LAYOUT_URL }, compiler: null, sim: null });

    await expect(modules.module("layout")).rejects.toThrow(
      `the layout module at ${LAYOUT_URL} answered 404`,
    );
    const later = await modules.module("layout");

    expect(later).toBeInstanceOf(WebAssembly.Module);
    expect(await modules.module("layout")).toBe(later);
    expect(network.calls()).toBe(2);
  });
});
