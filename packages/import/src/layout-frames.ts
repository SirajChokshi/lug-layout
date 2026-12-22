import type { CompilerLayoutFrames, LayoutFrameMember, LayoutFramePiece } from "@brr/schema/bundle";
import type { BrickCompiler } from "./brick-compiler.ts";

export type LayoutFrames = CompilerLayoutFrames["layout"];
export type { LayoutFrameMember, LayoutFramePiece };

export function layoutFrames(
  compiler: Pick<BrickCompiler, "layoutFrames">,
  pieces: ReadonlyArray<LayoutFramePiece>,
): LayoutFrames {
  return compiler.layoutFrames(pieces);
}
