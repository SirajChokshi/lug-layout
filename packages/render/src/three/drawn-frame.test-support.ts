import type { WebGPURenderer } from "three/webgpu";
import type { FrameStats } from "../scene-backend.ts";

export function stubRenderer(render: WebGPURenderer["render"] = () => undefined): WebGPURenderer {
  return {
    shadowMap: { enabled: false },
    info: { reset: () => undefined, render: { drawCalls: 0, triangles: 0 } },
    render,
  } as unknown as WebGPURenderer;
}

export function frameStats(): FrameStats {
  return {
    drawCalls: 0,
    triangles: 0,
    nearChunks: 0,
    midChunks: 0,
    farChunks: 0,
    nearestStudPitchPx: 0,
    renderOriginChunkX: 0,
    renderOriginChunkZ: 0,
    rebaseCount: 0,
  };
}
