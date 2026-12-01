import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { layoutKernelOf } from "./layout-kernel-instance.ts";

const builtModule = new URL("../../../layout-wasm/dist/brick-layout.wasm", import.meta.url);

async function kernel() {
  return layoutKernelOf(new WebAssembly.Module(await readFile(builtModule)));
}

describe("the brick-layout module through its driver", () => {
  it("lists the plugins the module registers and answers a load for any other id as unknown", async () => {
    const layout = await kernel();
    expect(layout.plugins).toEqual([{ id: "pins", format: 1 }]);
    expect(layout.pluginLoad("tracks", 2 ** 40 + 7, Uint32Array.of(1, 2, 3), 1)).toEqual({
      kind: "unknown",
    });
    expect(layout.pluginUnload("tracks", 0)).toBe(false);
  });

  it("refuses a plugin id outside a-z, 0-9 and hyphens, and a part key past 2^53 - 1", async () => {
    const layout = await kernel();
    expect(() => layout.pluginLoad("Pins", 1, new Uint32Array(0), 1)).toThrow(RangeError);
    expect(() => layout.pluginLoad("pins", 2 ** 53, new Uint32Array(0), 1)).toThrow(RangeError);
    expect(() => layout.pluginUnload("pins", -1)).toThrow(RangeError);
  });
});
