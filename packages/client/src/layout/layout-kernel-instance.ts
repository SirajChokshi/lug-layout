import {
  LAYOUT_EXPORT_NAMES,
  LayoutKernel,
  type LayoutExportName,
  type LayoutExports,
} from "@brr/domain";

type Call = (...args: number[]) => number;

function isMemory(value: unknown): value is WebAssembly.Memory {
  return value instanceof WebAssembly.Memory;
}

function isCall(value: unknown): value is Call {
  return typeof value === "function";
}

export async function layoutKernelOf(module: WebAssembly.Module): Promise<LayoutKernel> {
  return new LayoutKernel(layoutExportsOf(await WebAssembly.instantiate(module, {})));
}

export function layoutExportsOf(instance: WebAssembly.Instance): LayoutExports {
  const memory = instance.exports["memory"];
  if (!isMemory(memory)) throw new Error("module is not the brick-layout module (no memory)");
  const calls = new Map<LayoutExportName, Call>();
  for (const name of LAYOUT_EXPORT_NAMES) {
    const call = instance.exports[name];
    if (!isCall(call)) throw new Error(`module is not the brick-layout module (no ${name})`);
    calls.set(name, call);
  }
  const take = (name: LayoutExportName): Call => {
    const call = calls.get(name);
    if (!call) throw new Error(`module is not the brick-layout module (no ${name})`);
    return call;
  };
  const exports: LayoutExports = {
    memory,
    brr_layout_protocol: take("brr_layout_protocol"),
    brr_layout_words: take("brr_layout_words"),
    brr_layout_text: take("brr_layout_text"),
    brr_layout_floats: take("brr_layout_floats"),
    brr_layout_detail: take("brr_layout_detail"),
    brr_layout_plugins: take("brr_layout_plugins"),
    brr_layout_plugin_id: take("brr_layout_plugin_id"),
    brr_layout_plugin_format: take("brr_layout_plugin_format"),
    brr_layout_plugin_load: take("brr_layout_plugin_load"),
    brr_layout_plugin_unload: take("brr_layout_plugin_unload"),
    brr_layout_solids_reset: take("brr_layout_solids_reset"),
    brr_layout_part_solid: take("brr_layout_part_solid"),
    brr_layout_solids_cross: take("brr_layout_solids_cross"),
  };
  return exports;
}
