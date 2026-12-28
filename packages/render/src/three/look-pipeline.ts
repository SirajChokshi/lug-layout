import {
  HalfFloatType,
  Matrix4,
  RenderPipeline,
  RGFormat,
  UnsignedByteType,
  Vector2,
  Vector3,
  type Node,
  type PassNode,
  type PerspectiveCamera,
  type Scene,
  type TextureNode,
  type WebGPURenderer,
} from "three/webgpu";
import {
  abs,
  convertToTexture,
  unpackRGBToNormal,
  packNormalToRGB,
  dot,
  float,
  getViewPosition,
  instanceIndex,
  isBackgroundDepth,
  max,
  min,
  mix,
  mrt,
  normalize,
  normalView,
  output,
  perspectiveDepthToViewZ,
  pow,
  renderOutput,
  sample,
  screenUV,
  select,
  smoothstep,
  uniform,
  vec2,
  vec4,
} from "three/tsl";
import { fxaa } from "three/addons/tsl/display/FXAANode.js";
import { ao } from "three/addons/tsl/display/GTAONode.js";
import { oitPass } from "three/addons/tsl/display/OITPassNode.js";
import type { LookSettings } from "../scene-backend.ts";
import { NOT_A_PART, edgeIdOf, unpackEdgeId } from "./edge-ids.ts";
import { EDGE_OUTPUT, OPAQUE_EDGE } from "./plastic-materials.ts";
import type { DrawnParts } from "./drawn-parts.ts";
import { StillScenePass } from "./still-scene-pass.ts";
import { STUD_PITCH_LDU, studDetailAtPitch, studFacing, studPitchPxAt } from "./stud-detail.ts";
import { StudMesh } from "./stud-mesh.ts";

const STUD_SURFACE = 0;
const OTHER_SURFACE = 1;
const AO_RADIUS_LDU = 28;
const AO_THICKNESS_LDU = 16;
const AO_STRENGTH = 0.85;
const SILHOUETTE_PLANE_GAP_RATIO = 0.004;
const SAME_SURFACE_PLANE_GAP_RATIO = 0.0015;
const CREASE_COS = 0.75;
const SILHOUETTE_INK = 0.6;
const SEAM_INK = 0.35;
const CREASE_INK = 0.3;
const OUTLINE_FADE_START_PX = 1.5;
const OUTLINE_FADE_END_PX = 7;
const CREASE_FADE_START_PX = 4;
const CREASE_FADE_END_PX = 12;
const BEVEL_RIM = 0.12;
const BEVEL_SPECULAR = 0.55;
const BEVEL_SHININESS = 24;

interface GBuffer {
  readonly depth: TextureNode;
  readonly normal: TextureNode;
  readonly id: TextureNode;
  readonly edge: TextureNode;
}

interface Tap {
  readonly depth: Node<"float">;
  readonly viewDepth: Node<"float">;
  readonly position: Node<"vec3">;
  readonly normal: Node<"vec3">;
  readonly detail: (facing: Node<"float">) => Node<"float">;
}

const UNCOLOURED_EDGE = vec4(0, 0, 0, OPAQUE_EDGE);
const SEE_THROUGH_BELOW = 0.5;

const SINGLE_SAMPLE = { samples: 0 };

const EDGE_STEPS = [
  [1, 0],
  [0, 1],
] as const;

function isOverlay(depth: Node<"float">, id: Node<"vec4">): Node<"bool"> {
  return isBackgroundDepth(depth)
    .not()
    .and(id.x.lessThan(NOT_A_PART + 0.5));
}

function normalOf(encoded: Node<"vec4">): Node<"vec3"> {
  return normalize(unpackRGBToNormal(encoded.xyz));
}

function flag(condition: Node<"bool">): Node<"float"> {
  return select(condition, float(1), float(0));
}

function bendsBetween(a: Node<"vec3">, b: Node<"vec3">): Node<"bool"> {
  return dot(a, b).lessThan(CREASE_COS);
}

export class LookPipeline {
  private readonly pipeline: RenderPipeline;
  private readonly stillPass: StillScenePass | null;
  private readonly texel = uniform(new Vector2(1, 1));
  private readonly near = uniform(1);
  private readonly far = uniform(2);
  private readonly focalPx = uniform(1);
  private readonly projectionInverse = uniform(new Matrix4());
  private readonly sunView = uniform(new Vector3(0, 1, 0));
  private readonly sunWorld = new Vector3();
  private ambientOcclusion: ReturnType<typeof ao> | undefined;
  private ambientOcclusionScale = 1;

  constructor(
    renderer: WebGPURenderer,
    scene: Scene,
    private readonly camera: PerspectiveCamera,
    look: LookSettings,
    sunDirection: Vector3,
    pixelRatio: number,
    parts: DrawnParts,
  ) {
    this.sunWorld.copy(sunDirection).normalize();
    this.setPixelRatio(pixelRatio);
    this.stillPass = look.oit ? null : new StillScenePass(scene, camera, SINGLE_SAMPLE, parts);
    const scenePass: PassNode = this.stillPass ?? oitPass(scene, camera, SINGLE_SAMPLE);
    let color: Node<"vec4"> = scenePass;
    let overlay: Node<"bool"> | undefined;
    const needsGBuffer = look.gtao || look.outlines || look.bevel;
    if (needsGBuffer) {
      const edgeId = uniform(0).onObjectUpdate(({ object }) =>
        object === null ? NOT_A_PART : edgeIdOf(object),
      );
      const surface = uniform(OTHER_SURFACE).onObjectUpdate(({ object }) =>
        object instanceof StudMesh ? STUD_SURFACE : OTHER_SURFACE,
      );
      scenePass.setMRT(
        mrt({
          output,
          normal: vec4(packNormalToRGB(normalView), surface),
          id: unpackEdgeId(edgeId, instanceIndex.toFloat()),
          [EDGE_OUTPUT]: UNCOLOURED_EDGE,
        }),
      );
      const normalTexture = scenePass.getTexture("normal");
      normalTexture.type = UnsignedByteType;
      const idTexture = scenePass.getTexture("id");
      idTexture.type = HalfFloatType;
      idTexture.format = RGFormat;
      scenePass.getTexture(EDGE_OUTPUT).type = UnsignedByteType;
      const gbuffer: GBuffer = {
        depth: scenePass.getTextureNode("depth"),
        normal: scenePass.getTextureNode("normal"),
        id: scenePass.getTextureNode("id"),
        edge: scenePass.getTextureNode(EDGE_OUTPUT),
      };
      if (look.gtao) color = this.withAmbientOcclusion(color, gbuffer);
      if (look.outlines || look.bevel) color = this.withEdges(color, gbuffer, look);
      overlay = isOverlay(gbuffer.depth.sample(screenUV).r, gbuffer.id.sample(screenUV));
    }
    const resolved = convertToTexture(renderOutput(color), null, null, {
      depthBuffer: false,
      type: UnsignedByteType,
    });
    const antialiased = fxaa(resolved);
    this.pipeline = new RenderPipeline(
      renderer,
      overlay === undefined ? antialiased : select(overlay, resolved, antialiased),
    );
    this.pipeline.outputColorTransform = false;
  }

  private withAmbientOcclusion(color: Node<"vec4">, gbuffer: GBuffer): Node<"vec4"> {
    const aoNode = ao(
      gbuffer.depth,
      sample((uv) => normalOf(gbuffer.normal.sample(uv))),
      this.camera,
    );
    aoNode.radius.value = AO_RADIUS_LDU;
    aoNode.thickness.value = AO_THICKNESS_LDU;
    aoNode.resolutionScale = this.ambientOcclusionScale;
    this.ambientOcclusion = aoNode;
    const occlusion = aoNode.getTextureNode().sample(screenUV).r;
    return vec4(color.rgb.mul(mix(float(1), occlusion, AO_STRENGTH)), color.a);
  }

  private withEdges(color: Node<"vec4">, gbuffer: GBuffer, look: LookSettings): Node<"vec4"> {
    const studPitchPxAtUnitDistance = this.focalPx.mul(STUD_PITCH_LDU);
    const tapAt = (uv: Node<"vec2">): Tap => {
      const depth = gbuffer.depth.sample(uv).r;
      const encoded = gbuffer.normal.sample(uv);
      const position = getViewPosition(uv, depth, this.projectionInverse);
      return {
        depth,
        viewDepth: perspectiveDepthToViewZ(depth, this.near, this.far).negate(),
        position,
        normal: normalOf(encoded),
        detail: (facing) =>
          max(
            max(
              encoded.a,
              studDetailAtPitch(studPitchPxAt(studPitchPxAtUnitDistance, position), facing),
            ),
            flag(isBackgroundDepth(depth)),
          ),
      };
    };

    const uvC = screenUV;
    const centre = tapAt(uvC);
    const zC = centre.viewDepth;
    const nC = centre.normal;
    const idTexelC = gbuffer.id.sample(uvC);
    const idC = idTexelC.xy;
    const edgeC = gbuffer.edge.sample(uvC);
    const seeThrough = edgeC.a.lessThan(SEE_THROUGH_BELOW);
    const pC = centre.position;
    const studPitchPx = studPitchPxAtUnitDistance.div(max(zC, float(1)));
    const facingC = studFacing(pC, nC);
    const detailC = centre.detail(facingC);
    const outlineFade = smoothstep(OUTLINE_FADE_START_PX, OUTLINE_FADE_END_PX, studPitchPx);
    const creaseFade = smoothstep(CREASE_FADE_START_PX, CREASE_FADE_END_PX, studPitchPx);
    const viewDir = normalize(pC.negate());
    const halfVector = normalize(this.sunView.add(viewDir));

    const onSurfaceC = (position: Node<"vec3">): Node<"bool"> =>
      abs(dot(nC, position.sub(pC))).lessThan(zC.mul(SAME_SURFACE_PLANE_GAP_RATIO));
    let silhouette: Node<"float"> = float(0);
    const isOtherPart = (uv: Node<"vec2">): Node<"bool"> => {
      const id = gbuffer.id.sample(uv).xy;
      return abs(id.x.sub(idC.x))
        .add(abs(id.y.sub(idC.y)))
        .greaterThan(0.5);
    };
    const inkSilhouette = (tap: Tap, idDiffers: Node<"bool">, uvBeyond: Node<"vec2">): void => {
      const offPlane = abs(dot(nC, tap.position.sub(pC))).greaterThan(
        zC.mul(SILHOUETTE_PLANE_GAP_RATIO),
      );
      const behind = tap.viewDepth.greaterThan(zC).and(offPlane);
      const beyond = gbuffer.depth.sample(uvBeyond).r;
      const pinhole = onSurfaceC(getViewPosition(uvBeyond, beyond, this.projectionInverse));
      const detail = min(detailC, tap.detail(facingC));
      const ownEdge = seeThrough.not().or(idDiffers);
      silhouette = max(silhouette, flag(behind.and(ownEdge).and(pinhole.not())).mul(detail));
    };

    let seam: Node<"float"> = float(0);
    let crease: Node<"float"> = float(0);
    let glint: Node<"float"> = float(0);
    let mostBends: Node<"float"> = float(1);
    const normalAt = (uv: Node<"vec2">): Node<"vec3"> => normalOf(gbuffer.normal.sample(uv));
    for (const [x, y] of EDGE_STEPS) {
      const step = vec2(x, y).mul(this.texel);
      const uvN = uvC.add(step);
      const uvOpposite = uvC.sub(step);
      const tap = tapAt(uvN);
      const opposite = tapAt(uvOpposite);
      const idDiffers = isOtherPart(uvN);
      inkSilhouette(tap, idDiffers, uvN.add(step));
      inkSilhouette(opposite, isOtherPart(uvOpposite), uvOpposite.sub(step));
      const detail = min(detailC, tap.detail(facingC));
      const nN = tap.normal;
      seam = max(seam, flag(idDiffers.and(onSurfaceC(tap.position))).mul(detail));
      const bendsHere = bendsBetween(nC, nN);
      const bends = bendsHere.and(idDiffers.not());
      const convex = dot(nC, tap.position.sub(pC)).lessThan(0);
      crease = max(crease, flag(bends.and(convex.not())).mul(detail));
      const bevelNormal = normalize(nC.add(nN));
      const highlight = pow(max(dot(bevelNormal, halfVector), float(0)), BEVEL_SHININESS)
        .mul(BEVEL_SPECULAR)
        .add(BEVEL_RIM);
      const wideEnough = onSurfaceC(opposite.position);
      glint = max(glint, flag(bends.and(convex).and(wideEnough)).mul(highlight).mul(detail));
      mostBends = max(
        mostBends,
        flag(bendsHere)
          .add(flag(bendsBetween(nN, normalAt(uvN.add(step)))))
          .add(flag(bendsBetween(nC, opposite.normal)))
          .add(flag(bendsBetween(opposite.normal, normalAt(uvOpposite.sub(step))))),
      );
    }

    const share = float(1).div(mostBends.mul(mostBends));
    let rgb: Node<"vec3"> = color.rgb;
    if (look.outlines) {
      const ink = max(
        max(silhouette.mul(SILHOUETTE_INK), seam.mul(SEAM_INK).mul(share)).mul(outlineFade),
        crease.mul(CREASE_INK).mul(creaseFade).mul(share),
      );
      rgb = mix(rgb, edgeC.rgb, ink);
    }
    if (look.bevel) {
      rgb = rgb.add(float(1).sub(rgb).mul(glint.mul(creaseFade).mul(share)));
    }
    const untouched = isBackgroundDepth(centre.depth).or(isOverlay(centre.depth, idTexelC));
    return select(untouched, color, vec4(rgb, color.a));
  }

  setPixelRatio(pixelRatio: number): void {
    this.ambientOcclusionScale = 1 / Math.max(pixelRatio, 1);
    if (this.ambientOcclusion) this.ambientOcclusion.resolutionScale = this.ambientOcclusionScale;
  }

  resize(bufferWidth: number, bufferHeight: number, focalLengthPx: number): void {
    this.texel.value.set(1 / Math.max(bufferWidth, 1), 1 / Math.max(bufferHeight, 1));
    this.focalPx.value = focalLengthPx;
  }

  get scenePass(): PassNode | undefined {
    return this.stillPass ?? undefined;
  }

  render(stillChanged: boolean, keepsStill: boolean): void {
    this.stillPass?.drawNext(stillChanged, keepsStill);
    const camera = this.camera;
    this.near.value = camera.near;
    this.far.value = camera.far;
    this.projectionInverse.value.copy(camera.projectionMatrixInverse);
    this.sunView.value.copy(this.sunWorld).transformDirection(camera.matrixWorldInverse);
    this.pipeline.render();
  }
}
