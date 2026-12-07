import { expect, it } from "vitest";
import { isSoftwareRasterizer } from "./software-adapter.ts";

it.each([
  [
    "Google Inc. (Google) / ANGLE (Google, Vulkan 1.3.0 (SwiftShader Device (Subzero) (0x0000C0DE)), SwiftShader driver)",
    true,
  ],
  ["google / swiftshader", true],
  ["Mesa / llvmpipe (LLVM 17.0.6, 256 bits)", true],
  ["Google Inc. (Microsoft) / ANGLE (Microsoft, Microsoft Basic Render Driver Direct3D11)", true],
  [
    "Google Inc. (NVIDIA) / ANGLE (NVIDIA, NVIDIA GeForce RTX 3060 Direct3D11 vs_5_0 ps_5_0)",
    false,
  ],
  ["Google Inc. (Intel) / ANGLE (Intel, Intel(R) UHD Graphics 620 Direct3D11)", false],
  ["apple / metal-3 / Apple M2", false],
])("tells a software rasterizer from a GPU by its adapter: %s", (adapter, software) => {
  expect(isSoftwareRasterizer(adapter)).toBe(software);
});
