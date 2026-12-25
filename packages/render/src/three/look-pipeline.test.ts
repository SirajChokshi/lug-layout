import {
  PerspectiveCamera,
  RTTNode,
  Scene,
  TextureNode,
  Vector3,
  type Node,
  type WebGPURenderer,
} from "three/webgpu";
import { expect, it } from "vitest";
import type { LookSettings } from "../scene-backend.ts";
import { LookPipeline } from "./look-pipeline.ts";

const OUTLINES_AND_BEVEL: LookSettings = {
  plastic: true,
  gtao: false,
  outlines: true,
  bevel: true,
  shadows: true,
  oit: false,
};

function nodesUnder(root: Node): ReadonlySet<Node> {
  const seen = new Set<Node>();
  const walk = (node: Node): void => {
    if (seen.has(node)) return;
    seen.add(node);
    for (const child of node.getChildren()) walk(child);
  };
  walk(root);
  return seen;
}

function texelReadsOfTheEdgePass(look: LookSettings): Record<string, number> {
  const pipeline = new LookPipeline(
    {} as WebGPURenderer,
    new Scene(),
    new PerspectiveCamera(),
    look,
    new Vector3(-0.8, 1, 0.4),
    2,
  );
  const reads: Record<string, number> = {};
  for (const node of nodesUnder(pipeline["pipeline"].outputNode)) {
    if (!(node instanceof RTTNode)) continue;
    for (const read of nodesUnder(node.node)) {
      if (!(read instanceof TextureNode) || read.uvNode === null) continue;
      reads[read.value.name] = (reads[read.value.name] ?? 0) + 1;
    }
  }
  return reads;
}

it("reads the depth and normal of a pixel and its four neighbours, the ids of the pixel and the two neighbours seams and creases compare, and the edge colour, each once", () => {
  expect(texelReadsOfTheEdgePass(OUTLINES_AND_BEVEL)).toEqual({
    depth: 5,
    normal: 5,
    id: 3,
    edge: 1,
  });
});
