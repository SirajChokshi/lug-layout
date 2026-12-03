import {
  InstancedMesh,
  MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial,
  type BufferGeometry,
  type InstancedBufferAttribute,
  type Material,
  type MeshPhysicalNodeMaterialParameters,
  type MeshStandardNodeMaterialParameters,
  type MRTNode,
  type Node,
  type NodeBuilder,
  type TextureNode,
  type UniformNode,
} from "three/webgpu";
import {
  attribute,
  instanceColor,
  int,
  ivec2,
  mat3,
  mat4,
  materialColor,
  mix,
  modelViewMatrix,
  mrt,
  normalize,
  normalLocal,
  positionLocal,
  referenceAttribute,
  uint,
  varying,
  vec3,
  vec4,
} from "three/tsl";
import { STUD_BASIS_INDEX_MASK, STUD_COLOR_INDEX_SHIFT } from "./instance-page.ts";
import { STUD_BASIS_TEXELS } from "./stud-basis-table.ts";
import { studDetailAt } from "./stud-detail.ts";

const M0_ROUGHNESS = 0.3;
const PLASTIC_ROUGHNESS = 0.25;
const PLASTIC_CLEARCOAT = 1;
const PLASTIC_CLEARCOAT_ROUGHNESS = 0.08;
const BASE_LAYER_SPECULAR = 0;
export const OPAQUE_ALPHA = 255;
export const LOOKUP_TEXELS_PER_ROW = 1536;

export interface StudLookups {
  readonly studBasisTexture: TextureNode;
  readonly linearColorTexture: TextureNode;
  readonly linearEdgeTexture: TextureNode;
  readonly studPitchPxAtUnitDistance: UniformNode<"float">;
}

export const EDGE_OUTPUT = "edge";
const INSTANCE_COLOR_INDEX = "instanceColorIndex";

export class ColorIndexedMesh extends InstancedMesh {
  readonly [INSTANCE_COLOR_INDEX]: InstancedBufferAttribute;

  constructor(
    geometry: BufferGeometry,
    material: Material,
    count: number,
    colorIndices: InstancedBufferAttribute,
  ) {
    super(geometry, material, count);
    this[INSTANCE_COLOR_INDEX] = colorIndices;
  }
}

function lookupTexel(index: Node<"uint">): Node {
  return ivec2(
    int(index.mod(uint(LOOKUP_TEXELS_PER_ROW))),
    int(index.div(uint(LOOKUP_TEXELS_PER_ROW))),
  );
}

function edgeOutputOf(lookups: StudLookups, colorIndex: Node<"uint">): MRTNode {
  return mrt({
    [EDGE_OUTPUT]: vec4(varying(lookups.linearEdgeTexture.load(lookupTexel(colorIndex)).rgb), 1),
  });
}

function isUintNode(node: Node): node is Node<"uint"> {
  return node.nodeType === "uint";
}

function instanceColorIndex(): Node<"uint"> {
  const node = referenceAttribute(INSTANCE_COLOR_INDEX, "uint");
  if (!isUintNode(node)) throw new Error(`${INSTANCE_COLOR_INDEX} must read as a uint attribute`);
  return node;
}

function studColorIndex(): Node<"uint"> {
  return attribute("studBasisAndColorIndex", "uint").shiftRight(uint(STUD_COLOR_INDEX_SHIFT));
}

function applyStudBasis(lookups: StudLookups): void {
  const basisAndColorIndex = attribute("studBasisAndColorIndex", "uint");
  const firstTexel = basisAndColorIndex
    .bitAnd(uint(STUD_BASIS_INDEX_MASK))
    .mul(uint(STUD_BASIS_TEXELS));
  const bases = lookups.studBasisTexture;
  const translation = attribute("studTranslations", "vec3");
  const matrix = mat4(
    bases.load(lookupTexel(firstTexel)),
    bases.load(lookupTexel(firstTexel.add(uint(1)))),
    bases.load(lookupTexel(firstTexel.add(uint(2)))),
    vec4(translation, 1),
  );
  const normalMatrix = mat3(matrix).inverse().transpose();
  const axis = normalize(normalMatrix.mul(vec3(0, 1, 0)));
  const detail = studDetailAt(
    lookups.studPitchPxAtUnitDistance,
    modelViewMatrix.mul(vec4(translation, 1)).xyz,
    normalize(modelViewMatrix.mul(vec4(axis, 0)).xyz),
  );
  const flattened = vec3(positionLocal.x, positionLocal.y.mul(detail), positionLocal.z);
  positionLocal.assign(matrix.mul(vec4(flattened, 1)).xyz);
  normalLocal.assign(normalize(mix(axis, normalize(normalMatrix.mul(normalLocal)), detail)));
  const colorIndex = basisAndColorIndex.shiftRight(uint(STUD_COLOR_INDEX_SHIFT));
  instanceColor.assign(lookups.linearColorTexture.load(lookupTexel(colorIndex)).rgb);
}

class BasisInstancedStandardMaterial extends MeshStandardNodeMaterial {
  constructor(
    parameters: MeshStandardNodeMaterialParameters,
    private readonly lookups: StudLookups,
  ) {
    super(parameters);
    this.colorNode = materialColor.mul(instanceColor);
  }

  override setupPosition(builder: NodeBuilder): Node {
    const position = super.setupPosition(builder);
    applyStudBasis(this.lookups);
    return position;
  }
}

class BasisInstancedPhysicalMaterial extends MeshPhysicalNodeMaterial {
  constructor(
    parameters: MeshPhysicalNodeMaterialParameters,
    private readonly lookups: StudLookups,
  ) {
    super(parameters);
    this.colorNode = materialColor.mul(instanceColor);
  }

  override setupPosition(builder: NodeBuilder): Node {
    const position = super.setupPosition(builder);
    applyStudBasis(this.lookups);
    return position;
  }
}

function sharedParameters(vertexColors: boolean, opacity: number) {
  const transparent = opacity < 1;
  return {
    metalness: 0,
    vertexColors,
    transparent,
    opacity,
    depthWrite: !transparent,
  };
}

const PLASTIC_PARAMETERS = {
  roughness: PLASTIC_ROUGHNESS,
  clearcoat: PLASTIC_CLEARCOAT,
  clearcoatRoughness: PLASTIC_CLEARCOAT_ROUGHNESS,
  specularIntensity: BASE_LAYER_SPECULAR,
};

function plasticMaterial(plastic: boolean, vertexColors: boolean, opacity: number) {
  const shared = sharedParameters(vertexColors, opacity);
  return plastic
    ? new MeshPhysicalNodeMaterial({ ...shared, ...PLASTIC_PARAMETERS })
    : new MeshStandardNodeMaterial({ ...shared, roughness: M0_ROUGHNESS });
}

function basisInstancedMaterial(plastic: boolean, opacity: number, lookups: StudLookups) {
  const shared = sharedParameters(false, opacity);
  return plastic
    ? new BasisInstancedPhysicalMaterial({ ...shared, ...PLASTIC_PARAMETERS }, lookups)
    : new BasisInstancedStandardMaterial({ ...shared, roughness: M0_ROUGHNESS }, lookups);
}

export interface MaterialTint {
  readonly color: number;
  readonly emissive: number;
}

export const UNTINTED: MaterialTint = { color: 0xffffff, emissive: 0x000000 };

export class PlasticMaterials {
  private readonly instanced = new Map<number, MeshStandardNodeMaterial>();
  private readonly fixed = new Map<number, MeshStandardNodeMaterial>();
  private readonly basis = new Map<number, MeshStandardNodeMaterial>();
  private shownTint: MaterialTint = UNTINTED;

  constructor(
    private readonly plastic: boolean,
    private readonly opacityScale: number,
    private readonly lookups: StudLookups,
  ) {}

  get tint(): MaterialTint {
    return this.shownTint;
  }

  set tint(tint: MaterialTint) {
    this.shownTint = tint;
    for (const cache of [this.instanced, this.fixed, this.basis]) {
      for (const material of cache.values()) this.applyTint(material);
    }
  }

  private applyTint(material: MeshStandardNodeMaterial): void {
    material.color.setHex(this.shownTint.color);
    material.emissive.setHex(this.shownTint.emissive);
  }

  instanceColored(alpha: number): MeshStandardNodeMaterial {
    return this.cached(this.instanced, alpha, () => {
      const material = plasticMaterial(this.plastic, false, this.opacityOf(alpha));
      material.mrtNode = edgeOutputOf(this.lookups, instanceColorIndex());
      return material;
    });
  }

  vertexColored(alpha: number): MeshStandardNodeMaterial {
    return this.cached(this.fixed, alpha, () =>
      plasticMaterial(this.plastic, true, this.opacityOf(alpha)),
    );
  }

  basisInstanced(alpha: number): MeshStandardNodeMaterial {
    return this.cached(this.basis, alpha, () => {
      const material = basisInstancedMaterial(this.plastic, this.opacityOf(alpha), this.lookups);
      material.mrtNode = edgeOutputOf(this.lookups, studColorIndex());
      return material;
    });
  }

  private opacityOf(alpha: number): number {
    return (alpha / OPAQUE_ALPHA) * this.opacityScale;
  }

  private cached(
    cache: Map<number, MeshStandardNodeMaterial>,
    alpha: number,
    create: () => MeshStandardNodeMaterial,
  ): MeshStandardNodeMaterial {
    let material = cache.get(alpha);
    if (!material) {
      material = create();
      this.applyTint(material);
      cache.set(alpha, material);
    }
    return material;
  }
}
