import type { BrickCompiler } from "./brick-compiler.ts";
import type { LayoutPart } from "./layout-parts.ts";

export function framedLayoutParts(
  compiler: Pick<BrickCompiler, "liftLayoutFrames">,
  parts: ReadonlyArray<LayoutPart>,
): ReadonlyArray<LayoutPart> {
  return parts.map((part) => ({ ...part, text: compiler.liftLayoutFrames(part.text) }));
}
