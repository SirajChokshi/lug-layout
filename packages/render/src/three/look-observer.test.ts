import {
  BoxGeometry,
  Color,
  DataTexture,
  InstancedBufferAttribute,
  Matrix4,
  type MeshStandardNodeMaterial,
  RenderObjectRefreshType,
  Scene,
  type Material,
  type NodeBuilder,
  type NodeMaterialObserver,
  type TextureNode,
  type UniformNode,
} from "three/webgpu";
import { texture, uniform } from "three/tsl";
import { expect, it } from "vitest";
import { writeEdgeId } from "./edge-ids.ts";
import {
  ColorIndexedMesh,
  OPAQUE_PLASTIC,
  PlasticMaterials,
  materialLookOf,
  type StudLookups,
} from "./plastic-materials.ts";

interface RefreshingObserver extends NodeMaterialObserver {
  needsRefresh(draw: object, frame: object): number;
}

function refreshing(observer: NodeMaterialObserver): RefreshingObserver {
  if ("needsRefresh" in observer) return observer as RefreshingObserver;
  throw new Error("this three.js observer decides nothing");
}

function lookup(): TextureNode {
  return texture(new DataTexture(new Uint8Array(4), 1, 1));
}

interface Row {
  readonly mesh: ColorIndexedMesh;
  readonly material: MeshStandardNodeMaterial;
  readonly lookups: StudLookups & { readonly studPitchPxAtUnitDistance: UniformNode<"float"> };
}

function row(): Row {
  const lookups = {
    studBasisTexture: lookup(),
    linearColorTexture: lookup(),
    linearEdgeTexture: lookup(),
    linearGlowTexture: lookup(),
    studPitchPxAtUnitDistance: uniform(20),
  };
  const material = new PlasticMaterials(true, 1, lookups).instanceColored(OPAQUE_PLASTIC);
  const mesh = new ColorIndexedMesh(
    new BoxGeometry(),
    material,
    2,
    new InstancedBufferAttribute(new Uint32Array(2), 1),
  );
  writeEdgeId(mesh, 1, 0);
  return { mesh, material, lookups };
}

function observedBy(
  material: Material & Pick<MeshStandardNodeMaterial, "setupObserver">,
  mesh: ColorIndexedMesh,
) {
  const observer = refreshing(
    material.setupObserver({ material, object: mesh, context: {} } as unknown as NodeBuilder),
  );
  const target = {};
  const renderer = { getRenderTarget: () => target, getMRT: () => null };
  const draw = {
    object: mesh,
    material,
    geometry: mesh.geometry,
    renderer,
    context: { width: 64, height: 48 },
    scene: new Scene(),
    lightsNode: { getBuiltinLights: () => [] },
    bundle: null,
    _geometries: { attributes: { disposeVersion: 0, has: () => true } },
    getVertexBuffers: () => [],
    getIndex: () => null,
  };
  let renderId = 0;
  return (): number => observer.needsRefresh(draw, { renderer, renderId: ++renderId });
}

const ONLY_SHARED = RenderObjectRefreshType.SHARED;
const EVERYTHING = RenderObjectRefreshType.FULL;

function settled(refresh: () => number): number {
  refresh();
  refresh();
  return refresh();
}

it("refreshes a part row's own uniforms, attributes and textures on none of the frames in which nothing about it changed", () => {
  const { mesh, material } = row();
  const refresh = observedBy(material, mesh);

  expect([settled(refresh), refresh(), refresh()]).toEqual([ONLY_SHARED, ONLY_SHARED, ONLY_SHARED]);
});

const CHANGES: ReadonlyArray<readonly [string, (row: Row) => void]> = [
  ["its edge id", ({ mesh }) => writeEdgeId(mesh, 2, 0)],
  [
    "a colour index of one of its parts",
    ({ mesh }) => {
      mesh.instanceColorIndex.needsUpdate = true;
    },
  ],
  [
    "the buffer its colour indices are in",
    ({ mesh }) => {
      mesh.instanceColorIndex = new InstancedBufferAttribute(new Uint32Array(2), 1);
    },
  ],
  [
    "a part's matrix",
    ({ mesh }) => {
      mesh.instanceMatrix.needsUpdate = true;
    },
  ],
  ["where it stands", ({ mesh }) => mesh.matrixWorld.copy(new Matrix4().makeTranslation(1, 0, 0))],
  ["its material's colour", ({ material }) => material.color.copy(new Color(0x112233))],
  [
    "an entry of the palette's edge colours",
    ({ lookups }) => {
      lookups.linearEdgeTexture.value.needsUpdate = true;
    },
  ],
  [
    "the texture the palette's colours are in",
    ({ lookups }) => {
      lookups.linearColorTexture.value = lookup().value;
    },
  ],
  [
    "the size of a stud on screen at a unit's distance",
    ({ lookups }) => {
      lookups.studPitchPxAtUnitDistance.value = 40;
    },
  ],
];

it.each(CHANGES)("refreshes a part row once when %s changed", (_, change) => {
  const drawn = row();
  const refresh = observedBy(drawn.material, drawn.mesh);
  settled(refresh);

  change(drawn);

  expect([refresh(), refresh()]).toEqual([EVERYTHING, ONLY_SHARED]);
});

it("refreshes a held model on every frame, since its hatch and stage colours come from outside its material", () => {
  const { mesh, lookups } = row();
  const ghost = new PlasticMaterials(true, 0.5, lookups, uniform(0)).instanceColored(
    materialLookOf(255, 0, false),
  );

  const refresh = observedBy(ghost, mesh);

  expect([settled(refresh), refresh()]).toEqual([EVERYTHING, EVERYTHING]);
});
