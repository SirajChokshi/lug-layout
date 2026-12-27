import {
  Group,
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
import { DrawnParts } from "./drawn-parts.ts";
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

function postProcessTargets(look: LookSettings): ReadonlyArray<RTTNode> {
  const camera = new PerspectiveCamera();
  const pipeline = new LookPipeline(
    {} as WebGPURenderer,
    new Scene(),
    camera,
    look,
    new Vector3(-0.8, 1, 0.4),
    2,
    new DrawnParts(camera, new Group(), () => false),
  );
  return [...nodesUnder(pipeline["pipeline"].outputNode)].filter((node) => node instanceof RTTNode);
}

function texelReadsOfTheEdgePass(look: LookSettings): Record<string, number> {
  const reads: Record<string, number> = {};
  for (const target of postProcessTargets(look)) {
    for (const read of nodesUnder(target.node)) {
      if (!(read instanceof TextureNode) || read.uvNode === null) continue;
      reads[read.value.name] = (reads[read.value.name] ?? 0) + 1;
    }
  }
  return reads;
}

it("reads the depth and normal of a pixel and its four neighbours, the depth one pixel beyond each to pass over pinholes, the ids of the pixel and the two neighbours seams and creases compare, and the edge colour, each once", () => {
  expect(texelReadsOfTheEdgePass(OUTLINES_AND_BEVEL)).toEqual({
    depth: 9,
    normal: 5,
    id: 3,
    edge: 1,
  });
});

it("keeps no depth buffer on the full-screen target the anti-aliasing reads", () => {
  const depthBuffers = postProcessTargets(OUTLINES_AND_BEVEL).map(
    (target) => target.renderTarget?.depthBuffer,
  );
  expect(depthBuffers).toEqual([false]);
});
