import { LAYOUT_PROTOCOL, LayoutKernel } from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import type { EngineModuleSources } from "../engine/engine-modules.ts";
import { LAYOUT_KERNEL_INSTALLER } from "../tokens.ts";
import { layoutExportsOf, layoutKernelOf } from "./layout-kernel-instance.ts";

async function kernel() {
  return layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
}

function installer(engine?: EngineModuleSources) {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      ...(engine ? { engine } : {}),
    }),
  );
  return container.get(LAYOUT_KERNEL_INSTALLER);
}

describe("the brick-layout module through its driver", () => {
  it("lists the plugins the module registers and answers a load for any other id as unknown", async () => {
    const layout = await kernel();
    expect(layout.plugins).toEqual([]);
    expect(layout.pluginLoad("pins", 2 ** 40 + 7, Uint32Array.of(1, 2, 3), 1)).toEqual({
      kind: "unknown",
    });
    expect(layout.pluginLoad("pins-2", 1, new Uint32Array(0), 1)).toEqual({ kind: "unknown" });
    expect(layout.pluginUnload("pins", 0)).toBe(false);
  });

  it("refuses an id PluginId can't register, and a part key past 2^53 - 1, before the module sees them", async () => {
    const layout = await kernel();
    for (const id of ["Pins", "1pins", "-pins", "", "p".repeat(33), "pins_2"]) {
      expect(() => layout.pluginLoad(id, 1, new Uint32Array(0), 1)).toThrow(RangeError);
    }
    expect(() => layout.pluginLoad("pins", 2 ** 53, new Uint32Array(0), 1)).toThrow(RangeError);
    expect(() => layout.pluginUnload("pins", -1)).toThrow(RangeError);
  });

  it("names a volume world it has dropped or never made, rather than a stud lattice status", async () => {
    const layout = await kernel();
    const dropped = layout.volumesNew();
    const neverMade = dropped + 1;
    layout.volumesDrop(dropped);
    expect(() => layout.volumesClear(dropped)).toThrow(
      "the layout module has no such volume world",
    );
    expect(() => layout.volumesRemove(neverMade, 1)).toThrow(
      "the layout module has no such volume world",
    );
  });

  it("refuses a module that speaks another protocol, naming both", async () => {
    const { instance } = await WebAssembly.instantiate(await engineModuleBytes("layout"));
    const speaksNext = {
      ...layoutExportsOf(instance),
      brr_layout_protocol: () => LAYOUT_PROTOCOL + 1,
    };
    expect(() => new LayoutKernel(speaksNext)).toThrow(
      `the layout module speaks protocol ${LAYOUT_PROTOCOL + 1}, but this app speaks protocol ${LAYOUT_PROTOCOL}`,
    );
  });

  it("instantiates the module the composition root passes, and none when it passes none", async () => {
    const bytes = await engineModuleBytes("layout");
    expect(await installer({ layout: { bytes }, compiler: null }).install()).toEqual({
      state: "loaded",
      protocol: LAYOUT_PROTOCOL,
      plugins: [],
    });
    expect(await installer().install()).toEqual({ state: "absent" });
  });
});
