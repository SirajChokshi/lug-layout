import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { afterEach, describe, expect, it, vi } from "vitest";
import { EngineModules } from "./engine-modules.ts";

const HTTP_NOT_FOUND = 404;

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("engine modules from the sources a composition root passes", () => {
  it("fetches a module by url, compiles it once per page, and has none for a null source", async () => {
    const bytes = await engineModuleBytes("layout");
    const url = `data:application/wasm;base64,${Buffer.from(bytes).toString("base64")}`;
    const modules = new EngineModules({ layout: { url }, compiler: null });
    const layout = await modules.module("layout");
    expect(layout).toBeInstanceOf(WebAssembly.Module);
    expect(WebAssembly.Module.exports(layout as WebAssembly.Module)).toContainEqual({
      name: "brr_layout_protocol",
      kind: "function",
    });
    expect(await modules.module("layout")).toBe(layout);
    expect(await modules.module("compiler")).toBeNull();
  });

  it("names the module and the answer when its url doesn't serve it", async () => {
    vi.stubGlobal("fetch", () => Promise.resolve(new Response(null, { status: HTTP_NOT_FOUND })));
    const modules = new EngineModules({ layout: { url: "/assets/missing.wasm" }, compiler: null });
    await expect(modules.module("layout")).rejects.toThrow(
      "the layout module at /assets/missing.wasm answered 404",
    );
  });
});
