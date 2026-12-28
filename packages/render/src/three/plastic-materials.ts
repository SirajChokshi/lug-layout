import {
  Color,
  FrontSide,
  InstancedMesh,
  MeshPhysicalNodeMaterial,
  MeshStandardNodeMaterial,
  SRGBColorSpace,
  type BufferGeometry,
  type InstancedBufferAttribute,
  type Material,
  type Object3D,
  type MeshPhysicalNodeMaterialParameters,
  type MeshStandardNodeMaterialParameters,
  type MRTNode,
  type Node,
  type NodeBuilder,
  type NodeMaterialObserver,
  type Texture,
  type TextureNode,
  type UniformNode,
} from "three/webgpu";
import {
  abs,
  attribute,
  colorSpaceToWorking,
  dot,
  float,
  instanceColor,
  int,
  ivec2,
  mat3,
  mat4,
  materialClearcoat,
  materialColor,
  materialEmissive,
  materialOpacity,
  mix,
  modelViewMatrix,
  mrt,
  normalize,
  normalLocal,
  normalView,
  positionLocal,
  positionViewDirection,
  referenceAttribute,
  select,
  smoothstep,
  uint,
  varying,
  vec3,
  vec4,
} from "three/tsl";
import { unpackEdgeId } from "./edge-ids.ts";
import { LookObserver, type LookInputs } from "./look-observer.ts";
import type { TransparentInstanceOrder } from "./transparent-instance-order.ts";
import { PALETTE_FINISHES, finishIndexOf } from "../scene-backend.ts";
import { FINISH_LOOKS, finishLookAt, type FinishLook } from "./finish-looks.ts";
import { glassOpacity } from "./glass-opacity.ts";
import { hatchKept } from "./hatch.ts";
import { STUD_BASIS_INDEX_MASK, STUD_COLOR_INDEX_SHIFT } from "./instance-page.ts";
import type { RowInView } from "./row-cells.ts";
import { STUD_BASIS_TEXELS } from "./stud-basis-table.ts";
import { studDetailAt } from "./stud-detail.ts";

const M0_ROUGHNESS = 0.3;
const PLASTIC_ROUGHNESS = 0.25;
const PLASTIC_CLEARCOAT = 1;
const PLASTIC_CLEARCOAT_ROUGHNESS = 0.08;
const CLEARCOAT_FULL_FACING = 0.5;
const BASE_LAYER_SPECULAR = 0;
export const OPAQUE_ALPHA = 255;
export const LOOKUP_TEXELS_PER_ROW = 1536;

export interface StudLookups {
  readonly studBasisTexture: TextureNode;
  readonly linearColorTexture: TextureNode;
  readonly linearEdgeTexture: TextureNode;
  readonly linearGlowTexture: TextureNode;
  readonly studPitchPxAtUnitDistance: UniformNode<"float">;
}

export interface MaterialLook {
  readonly key: number;
  readonly alpha: number;
  readonly finish: number;
  readonly glow: boolean;
}

const FINISH_KEY_STRIDE = OPAQUE_ALPHA + 1;
const GLOW_KEY_STRIDE = FINISH_KEY_STRIDE * PALETTE_FINISHES.length;

export function materialLookOf(alpha: number, finish: number, glow: boolean): MaterialLook {
  return {
    key: alpha + finish * FINISH_KEY_STRIDE + (glow ? GLOW_KEY_STRIDE : 0),
    alpha,
    finish,
    glow,
  };
}

export const OPAQUE_PLASTIC = materialLookOf(OPAQUE_ALPHA, finishIndexOf(undefined), false);

export const EDGE_OUTPUT = "edge";
export const OPAQUE_EDGE = 1;
const SEE_THROUGH_EDGE = 0;
const ID_OUTPUT = "id";
export const MERGED_COLOR_AND_EDGE = "mergedColorAndEdge";
const FIXED_COLOR_FLAG = 0x8000_0000;
const INSTANCE_COLOR_INDEX = "instanceColorIndex";

export class ColorIndexedMesh extends InstancedMesh<BufferGeometry, Material> {
  [INSTANCE_COLOR_INDEX]: InstancedBufferAttribute;
  transparentOrder: TransparentInstanceOrder | null = null;
  inView: RowInView | null = null;
  sharesEdgeId = false;

  constructor(
    geometry: BufferGeometry,
    material: Material,
    count: number,
    colorIndices: InstancedBufferAttribute,
  ) {
    super(geometry, material, count);
    this[INSTANCE_COLOR_INDEX] = colorIndices;
  }

  recolor(colorIndices: InstancedBufferAttribute): void {
    this[INSTANCE_COLOR_INDEX] = colorIndices;
  }

  override dispose(): void {
    super.dispose();
    this.inView?.dispose();
    this[INSTANCE_COLOR_INDEX].dispose();
  }
}

const PIECE_STAGE_AMBER = "pieceStageAmber";
const PIECE_STAGE_AMBER_PATH = `userData.${PIECE_STAGE_AMBER}`;

function isFloatNode(node: Node): node is Node<"float"> {
  return node.nodeType === "float";
}

export function pieceStageAmber(): Node<"float"> {
  const node = referenceAttribute(PIECE_STAGE_AMBER_PATH, "float");
  if (!isFloatNode(node)) {
    throw new Error(`${PIECE_STAGE_AMBER_PATH} must read as a float attribute`);
  }
  return varying(node);
}

export function showPieceStageAmber(mesh: Object3D, amber: InstancedBufferAttribute): void {
  mesh.userData[PIECE_STAGE_AMBER] = amber;
}

function lookupTexel(index: Node<"uint">): Node {
  return ivec2(
    int(index.mod(uint(LOOKUP_TEXELS_PER_ROW))),
    int(index.div(uint(LOOKUP_TEXELS_PER_ROW))),
  );
}

function edgeOutputOf(
  lookups: StudLookups,
  colorIndex: Node<"uint">,
  seeThrough: boolean,
): MRTNode {
  return mrt({
    [EDGE_OUTPUT]: vec4(
      varying(lookups.linearEdgeTexture.load(lookupTexel(colorIndex)).rgb),
      seeThrough ? SEE_THROUGH_EDGE : OPAQUE_EDGE,
    ),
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

function colorIndicesOf(object: Object3D): InstancedBufferAttribute | null {
  return object instanceof ColorIndexedMesh ? object[INSTANCE_COLOR_INDEX] : null;
}

function inputsOf(lookups: StudLookups): LookInputs {
  return {
    textures: [
      lookups.studBasisTexture,
      lookups.linearColorTexture,
      lookups.linearEdgeTexture,
      lookups.linearGlowTexture,
    ],
    pitch: lookups.studPitchPxAtUnitDistance,
    colorIndicesOf,
  };
}

function studColorIndex(): Node<"uint"> {
  return attribute("studBasisAndColorIndex", "uint").shiftRight(uint(STUD_COLOR_INDEX_SHIFT));
}

function mergedColor(): Node<"uint"> {
  return attribute(MERGED_COLOR_AND_EDGE, "uvec2").x;
}

export function packedFixedColor(color: Color): number {
  return (FIXED_COLOR_FLAG | color.getHex(SRGBColorSpace)) >>> 0;
}

function isFixedColor(color: Node<"uint">): Node<"bool"> {
  return color.greaterThanEqual(uint(FIXED_COLOR_FLAG));
}

function linearFixedColor(color: Node<"uint">): Node<"vec3"> {
  const srgb = vec3(
    color.shiftRight(uint(16)).bitAnd(uint(0xff)).toFloat(),
    color.shiftRight(uint(8)).bitAnd(uint(0xff)).toFloat(),
    color.bitAnd(uint(0xff)).toFloat(),
  ).div(float(0xff));
  return colorSpaceToWorking(vec4(srgb, 1), SRGBColorSpace).rgb;
}

function paletteColorOf(color: Node<"uint">, lookup: TextureNode): Node<"vec3"> {
  return lookup.load(lookupTexel(select(isFixedColor(color), uint(0), color))).rgb;
}

function mergedIdOutput(): MRTNode {
  const edgeId = varying(attribute(MERGED_COLOR_AND_EDGE, "uvec2").y);
  return mrt({ [ID_OUTPUT]: unpackEdgeId(edgeId.toFloat(), float(0)) });
}

function mergedEdgeOutput(lookups: StudLookups, seeThrough: boolean): MRTNode {
  const color = mergedColor();
  const inked = select(
    isFixedColor(color),
    vec3(0, 0, 0),
    paletteColorOf(color, lookups.linearEdgeTexture),
  );
  return mrt({
    [EDGE_OUTPUT]: vec4(varying(inked), seeThrough ? SEE_THROUGH_EDGE : OPAQUE_EDGE),
  });
}

function applyMergedColor(lookups: StudLookups): void {
  const color = mergedColor();
  instanceColor.assign(
    select(
      isFixedColor(color),
      linearFixedColor(color),
      paletteColorOf(color, lookups.linearColorTexture),
    ),
  );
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

function setupForPass(material: LookMaterial, builder: NodeBuilder, setup: () => void): void {
  const passOutputs: MRTNode | null = builder.renderer.getMRT();
  if (passOutputs === null) material.mrtNode = null;
  try {
    setup();
  } finally {
    material.mrtNode = material.lookOutputs;
  }
}

function observerOf(inputs: LookInputs | null, builder: NodeBuilder): LookObserver | null {
  return inputs === null ? null : new LookObserver(builder, inputs);
}

class LookStandardMaterial extends MeshStandardNodeMaterial {
  lookOutputs: MRTNode | null = null;
  watchedInputs: LookInputs | null = null;

  override setupObserver(builder: NodeBuilder): NodeMaterialObserver {
    return observerOf(this.watchedInputs, builder) ?? super.setupObserver(builder);
  }

  override setup(builder: NodeBuilder): void {
    setupForPass(this, builder, () => super.setup(builder));
  }
}

class LookPhysicalMaterial extends MeshPhysicalNodeMaterial {
  lookOutputs: MRTNode | null = null;
  watchedInputs: LookInputs | null = null;

  override setupObserver(builder: NodeBuilder): NodeMaterialObserver {
    return observerOf(this.watchedInputs, builder) ?? super.setupObserver(builder);
  }

  override setup(builder: NodeBuilder): void {
    setupForPass(this, builder, () => super.setup(builder));
  }
}

type LookMaterial = LookStandardMaterial | LookPhysicalMaterial;

type VertexSetup = (lookups: StudLookups) => void;

class VertexPlacedStandardMaterial extends LookStandardMaterial {
  constructor(
    parameters: MeshStandardNodeMaterialParameters,
    private readonly lookups: StudLookups,
    private readonly setUpVertex: VertexSetup,
  ) {
    super(parameters);
    this.colorNode = materialColor.mul(instanceColor);
  }

  override setupPosition(builder: NodeBuilder): Node {
    const position = super.setupPosition(builder);
    this.setUpVertex(this.lookups);
    return position;
  }
}

class VertexPlacedPhysicalMaterial extends LookPhysicalMaterial {
  constructor(
    parameters: MeshPhysicalNodeMaterialParameters,
    private readonly lookups: StudLookups,
    private readonly setUpVertex: VertexSetup,
  ) {
    super(parameters);
    this.colorNode = materialColor.mul(instanceColor);
  }

  override setupPosition(builder: NodeBuilder): Node {
    const position = super.setupPosition(builder);
    this.setUpVertex(this.lookups);
    return position;
  }
}

function sharedParameters(vertexColors: boolean, opacity: number, finish: FinishLook) {
  const transparent = opacity < 1;
  return {
    metalness: finish.metalness,
    vertexColors,
    transparent,
    opacity,
    depthWrite: !transparent,
    shadowSide: FrontSide,
  };
}

const CLEARCOAT_FACING_EYE = materialClearcoat.mul(
  smoothstep(0, CLEARCOAT_FULL_FACING, abs(dot(normalView, positionViewDirection))),
);

function physicalParameters(finish: FinishLook) {
  return {
    roughness: finish.roughness ?? PLASTIC_ROUGHNESS,
    clearcoat: finish.clearcoat ? PLASTIC_CLEARCOAT : 0,
    clearcoatNode: finish.clearcoat ? CLEARCOAT_FACING_EYE : null,
    clearcoatRoughness: PLASTIC_CLEARCOAT_ROUGHNESS,
    specularIntensity: BASE_LAYER_SPECULAR,
  };
}

function plasticMaterial(
  plastic: boolean,
  vertexColors: boolean,
  opacity: number,
  finish: FinishLook,
): LookMaterial {
  const shared = sharedParameters(vertexColors, opacity, finish);
  return plastic
    ? new LookPhysicalMaterial({ ...shared, ...physicalParameters(finish) })
    : new LookStandardMaterial({ ...shared, roughness: finish.roughness ?? M0_ROUGHNESS });
}

function vertexPlacedMaterial(
  plastic: boolean,
  opacity: number,
  finish: FinishLook,
  lookups: StudLookups,
  setUpVertex: VertexSetup,
): LookMaterial {
  const shared = sharedParameters(false, opacity, finish);
  return plastic
    ? new VertexPlacedPhysicalMaterial(
        { ...shared, ...physicalParameters(finish) },
        lookups,
        setUpVertex,
      )
    : new VertexPlacedStandardMaterial(
        { ...shared, roughness: finish.roughness ?? M0_ROUGHNESS },
        lookups,
        setUpVertex,
      );
}

type EmissiveOver = (own: Node<"vec3">) => Node<"vec3">;

function withLookOutputs(
  material: LookMaterial,
  look: MaterialLook,
  lookups: StudLookups,
  colorIndex: Node<"uint">,
  emissiveOver: EmissiveOver | null,
): LookMaterial {
  material.lookOutputs = edgeOutputOf(lookups, colorIndex, material.transparent);
  material.mrtNode = material.lookOutputs;
  const own = look.glow
    ? materialEmissive.add(varying(lookups.linearGlowTexture.load(lookupTexel(colorIndex)).rgb))
    : materialEmissive;
  if (emissiveOver) material.emissiveNode = emissiveOver(own);
  else if (look.glow) material.emissiveNode = own;
  return material;
}

function shareShader(material: LookMaterial, alike: MeshStandardNodeMaterial): void {
  material.colorNode = alike.colorNode;
  material.emissiveNode = alike.emissiveNode;
  material.opacityNode = alike.opacityNode;
  material.mrtNode = alike.mrtNode;
  material.lookOutputs = alike.mrtNode;
}

export interface MaterialTint {
  readonly color: number;
  readonly emissive: number;
}

export const UNTINTED: MaterialTint = { color: 0xffffff, emissive: 0x000000 };

interface LinearTint {
  readonly color: Color;
  readonly emissive: Color;
}

const linearTints = new WeakMap<MaterialTint, LinearTint>();

function linearTintOf(tint: MaterialTint): LinearTint {
  let linear = linearTints.get(tint);
  if (!linear) {
    linear = { color: new Color(tint.color), emissive: new Color(tint.emissive) };
    linearTints.set(tint, linear);
  }
  return linear;
}

interface SceneEnvironment {
  readonly texture: Texture;
  readonly intensity: number;
}

export class PlasticMaterials {
  private readonly instanced = new Map<number, MeshStandardNodeMaterial>();
  private readonly fixed = new Map<number, MeshStandardNodeMaterial>();
  private readonly basis = new Map<number, MeshStandardNodeMaterial>();
  private readonly merged = new Map<number, MeshStandardNodeMaterial>();
  private readonly tinted: MeshStandardNodeMaterial[] = [];
  private shownTint: MaterialTint = UNTINTED;
  private shownLinear: LinearTint = linearTintOf(UNTINTED);
  private environment: SceneEnvironment | null = null;
  private readonly environmentScaled = new Map<MeshStandardNodeMaterial, number>();
  private inTransparentPass = false;
  private readonly inputs: LookInputs;
  private alike: PlasticMaterials | null = null;

  constructor(
    private readonly plastic: boolean,
    private readonly opacityScale: number,
    private readonly lookups: StudLookups,
    private readonly hatch: Node<"float"> | null = null,
    private readonly emissiveOver: EmissiveOver | null = null,
  ) {
    this.inputs = inputsOf(lookups);
  }

  sharingShaders(): PlasticMaterials {
    const { plastic, opacityScale, lookups, hatch, emissiveOver } = this;
    const shared = new PlasticMaterials(plastic, opacityScale, lookups, hatch, emissiveOver);
    shared.alike = this;
    return shared;
  }

  get tint(): MaterialTint {
    return this.shownTint;
  }

  set tint(tint: MaterialTint) {
    this.shownTint = tint;
    this.shownLinear = linearTintOf(tint);
    const { tinted } = this;
    for (let m = 0; m < tinted.length; m++) {
      const material = tinted[m];
      if (material) this.applyTint(material);
    }
  }

  setEnvironment(texture: Texture | null, intensity: number): void {
    this.environment = texture ? { texture, intensity } : null;
    for (const [material, factor] of this.environmentScaled) {
      this.applyEnvironment(material, factor);
    }
  }

  private scaledByFinish(material: LookMaterial, look: MaterialLook): LookMaterial {
    const factor = finishLookAt(look.finish).environmentIntensity;
    if (factor === 1) return material;
    this.environmentScaled.set(material, factor);
    this.applyEnvironment(material, factor);
    return material;
  }

  private applyEnvironment(material: MeshStandardNodeMaterial, factor: number): void {
    material.envMap = this.environment?.texture ?? null;
    material.envMapIntensity = (this.environment?.intensity ?? 1) * factor;
    material.needsUpdate = true;
  }

  drawInTransparentPass(shown: boolean): void {
    if (shown === this.inTransparentPass) return;
    this.inTransparentPass = shown;
    for (const cache of [this.instanced, this.fixed, this.basis, this.merged]) {
      for (const material of cache.values()) this.applyPass(material);
    }
  }

  private applyPass(material: MeshStandardNodeMaterial): void {
    const transparent = this.inTransparentPass || material.opacity < 1;
    if (material.transparent === transparent) return;
    material.transparent = transparent;
    material.needsUpdate = true;
  }

  private applyTint(material: MeshStandardNodeMaterial): void {
    material.color.copy(this.shownLinear.color);
    material.emissive.copy(this.shownLinear.emissive);
  }

  instanceColored(look: MaterialLook): MeshStandardNodeMaterial {
    return this.instanced.get(look.key) ?? this.createInstanceColored(look);
  }

  private createInstanceColored(look: MaterialLook): MeshStandardNodeMaterial {
    return this.adopt(
      this.instanced,
      look.key,
      this.scaledByFinish(
        withLookOutputs(
          plasticMaterial(
            this.plastic,
            false,
            this.opacityOf(look.alpha),
            finishLookAt(look.finish),
          ),
          look,
          this.lookups,
          instanceColorIndex(),
          this.emissiveOver,
        ),
        look,
      ),
      this.alike?.instanceColored(look),
    );
  }

  vertexColored(alpha: number): MeshStandardNodeMaterial {
    return this.fixed.get(alpha) ?? this.createVertexColored(alpha);
  }

  private createVertexColored(alpha: number): MeshStandardNodeMaterial {
    const material = plasticMaterial(
      this.plastic,
      true,
      this.opacityOf(alpha),
      FINISH_LOOKS.plastic,
    );
    if (material.transparent) {
      material.lookOutputs = mrt({ [EDGE_OUTPUT]: vec4(0, 0, 0, SEE_THROUGH_EDGE) });
      material.mrtNode = material.lookOutputs;
    }
    if (this.emissiveOver) material.emissiveNode = this.emissiveOver(materialEmissive);
    return this.adopt(this.fixed, alpha, material, this.alike?.vertexColored(alpha));
  }

  basisInstanced(look: MaterialLook): MeshStandardNodeMaterial {
    return this.basis.get(look.key) ?? this.createBasisInstanced(look);
  }

  private createBasisInstanced(look: MaterialLook): MeshStandardNodeMaterial {
    return this.adopt(
      this.basis,
      look.key,
      this.scaledByFinish(
        withLookOutputs(
          vertexPlacedMaterial(
            this.plastic,
            this.opacityOf(look.alpha),
            finishLookAt(look.finish),
            this.lookups,
            applyStudBasis,
          ),
          look,
          this.lookups,
          studColorIndex(),
          this.emissiveOver,
        ),
        look,
      ),
      this.alike?.basisInstanced(look),
    );
  }

  mergedRows(look: MaterialLook): MeshStandardNodeMaterial {
    return this.merged.get(look.key) ?? this.createMergedRows(look);
  }

  private createMergedRows(look: MaterialLook): MeshStandardNodeMaterial {
    const material = vertexPlacedMaterial(
      this.plastic,
      this.opacityOf(look.alpha),
      finishLookAt(look.finish),
      this.lookups,
      applyMergedColor,
    );
    withLookOutputs(material, look, this.lookups, mergedColor(), this.emissiveOver);
    material.lookOutputs = mergedEdgeOutput(this.lookups, material.transparent).merge(
      mergedIdOutput(),
    );
    material.mrtNode = material.lookOutputs;
    return this.adopt(
      this.merged,
      look.key,
      this.scaledByFinish(material, look),
      this.alike?.mergedRows(look),
    );
  }

  private opacityOf(alpha: number): number {
    return (alpha / OPAQUE_ALPHA) * this.opacityScale;
  }

  private adopt(
    cache: Map<number, MeshStandardNodeMaterial>,
    key: number,
    material: LookMaterial,
    alike: MeshStandardNodeMaterial | undefined,
  ): MeshStandardNodeMaterial {
    if (!this.hatch && !this.emissiveOver) material.watchedInputs = this.inputs;
    const glassAlpha = material.opacity / this.opacityScale;
    const opacity = glassAlpha < 1 ? glassOpacity(this.opacityScale) : materialOpacity;
    if (this.hatch) material.opacityNode = opacity.mul(hatchKept(this.hatch));
    else if (glassAlpha < 1) material.opacityNode = opacity;
    if (alike) shareShader(material, alike);
    this.applyTint(material);
    this.applyPass(material);
    this.tinted.push(material);
    cache.set(key, material);
    return material;
  }
}
