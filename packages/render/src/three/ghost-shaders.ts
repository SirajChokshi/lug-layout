import {
  BufferAttribute,
  BufferGeometry,
  InstancedBufferAttribute,
  type Camera,
  type LineSegments,
  type Mesh,
  type MeshStandardNodeMaterial,
  type PassNode,
  type Scene,
  type WebGPURenderer,
} from "three/webgpu";
import { COLOR_CHANNELS } from "../scene-backend.ts";
import { finishLookAt } from "./finish-looks.ts";
import { MATRIX4_FLOATS, TRANSLATION_FLOATS } from "./instance-page.ts";
import {
  ColorIndexedMesh,
  OPAQUE_ALPHA,
  showPieceStageAmber,
  type MaterialLook,
  type PlasticMaterials,
} from "./plastic-materials.ts";
import { StudBasisTable } from "./stud-basis-table.ts";
import { StudMesh, studGeometry } from "./stud-mesh.ts";

const QUIET_MS = 500;
const GAP_MS = 50;
const VERTEX_FLOATS = 3;
const TRIANGLE_CORNERS = 3;
const INPUTS = ["pointerdown", "pointerup", "pointermove", "wheel", "keydown"] as const;

function after(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export type ShaderSample = Mesh | LineSegments;

interface CompileRestore {
  outputRenderTarget: unknown;
  outputMRT: unknown;
}

function isCompileRestore(state: unknown): state is CompileRestore {
  return (
    typeof state === "object" &&
    state !== null &&
    "outputRenderTarget" in state &&
    "outputMRT" in state
  );
}

function compileOffscreen(
  renderer: WebGPURenderer,
  mesh: ShaderSample,
  camera: Camera,
  scene: Scene,
  pass: PassNode | null,
): Promise<void> {
  if (pass && !("_precompilationState" in renderer)) return Promise.resolve();
  const target = renderer.getRenderTarget();
  const outputs = renderer.getMRT();
  const { backgroundNode } = scene;
  const before = mesh.onBeforeRender;
  let queued = false;
  mesh.onBeforeRender = () => {
    const state: unknown = Reflect.get(renderer, "_precompilationState");
    if (!isCompileRestore(state)) return;
    state.outputRenderTarget = target;
    state.outputMRT = outputs;
    queued = true;
  };
  if (pass) {
    renderer.setRenderTarget(pass.renderTarget);
    renderer.setMRT(pass.getMRT());
  }
  scene.backgroundNode = null;
  try {
    return renderer.compileAsync(mesh, camera, scene);
  } finally {
    mesh.onBeforeRender = before;
    scene.backgroundNode = backgroundNode;
    if (pass && !queued) {
      renderer.setRenderTarget(target);
      renderer.setMRT(outputs);
    }
  }
}

function corners(itemSize: number): BufferAttribute {
  return new BufferAttribute(new Float32Array(TRIANGLE_CORNERS * itemSize), itemSize);
}

function triangle(colored: boolean): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute("position", corners(VERTEX_FLOATS));
  geometry.setAttribute("normal", corners(VERTEX_FLOATS));
  if (colored) geometry.setAttribute("color", corners(COLOR_CHANNELS));
  geometry.setIndex(new BufferAttribute(Uint32Array.of(0, 1, 2), 1));
  return geometry;
}

function oneInstance(itemSize: number): InstancedBufferAttribute {
  return new InstancedBufferAttribute(new Float32Array(itemSize), itemSize);
}

function oneIndex(): InstancedBufferAttribute {
  return new InstancedBufferAttribute(new Uint32Array(1), 1);
}

function samplePart(
  geometry: BufferGeometry,
  material: MeshStandardNodeMaterial,
  colored: boolean,
): Mesh {
  const mesh = new ColorIndexedMesh(geometry, material, 1, oneIndex());
  mesh.instanceMatrix = oneInstance(MATRIX4_FLOATS);
  if (colored) mesh.instanceColor = oneInstance(COLOR_CHANNELS);
  return mesh;
}

function sampleStud(geometry: BufferGeometry, material: MeshStandardNodeMaterial): Mesh {
  const translations = oneInstance(TRANSLATION_FLOATS);
  const basisAndColorIndex = oneIndex();
  return new StudMesh(
    studGeometry(geometry, translations, basisAndColorIndex),
    material,
    translations,
    basisAndColorIndex,
    new StudBasisTable(),
  );
}

function shaderOf({ alpha, finish, glow }: MaterialLook): string {
  const { metalness, roughness, clearcoat, environmentIntensity } = finishLookAt(finish);
  return [
    alpha < OPAQUE_ALPHA,
    metalness > 0,
    roughness !== 0,
    clearcoat,
    environmentIntensity !== 1,
    glow,
  ].join();
}

interface GhostShaderHost {
  readonly renderer: WebGPURenderer;
  readonly scene: Scene;
  readonly input: Pick<EventTarget, "addEventListener">;
  busy(): boolean;
  lost(): boolean;
  passFor(camera: Camera): PassNode | null | undefined;
}

class ViewSamples {
  readonly samples: ShaderSample[] = [];
  compiled = 0;

  get owes(): boolean {
    return this.compiled < this.samples.length;
  }
}

export class GhostShaders {
  private readonly body = triangle(false);
  private readonly fixed = triangle(true);
  private readonly samples: Mesh[] = [];
  private readonly sampled = new Set<string>();
  private readonly sampledFixed = new Set<boolean>();
  private readonly overlays = new Map<Camera | null, ShaderSample[]>();
  private readonly views = new Map<Camera, ViewSamples>();
  private shown: Camera | null = null;
  private stirredAt = 0;
  private running = false;
  private failed = false;

  constructor(
    private readonly host: GhostShaderHost,
    private readonly materials: PlasticMaterials,
  ) {
    const stirred = (): void => {
      this.stirredAt = performance.now();
    };
    for (const input of INPUTS) host.input.addEventListener(input, stirred, { passive: true });
  }

  get stirred(): boolean {
    return performance.now() - this.stirredAt < QUIET_MS;
  }

  prepare(looks: ReadonlyArray<MaterialLook>): void {
    for (const look of looks) {
      const shader = shaderOf(look);
      if (this.sampled.has(shader)) continue;
      this.sampled.add(shader);
      this.sample(samplePart(this.body, this.materials.instanceColored(look), true));
      const glass = look.alpha < OPAQUE_ALPHA;
      if (!this.sampledFixed.has(glass)) {
        this.sampledFixed.add(glass);
        this.sample(samplePart(this.fixed, this.materials.vertexColored(look.alpha), false));
      }
      this.sample(sampleStud(this.body, this.materials.basisInstanced(look)));
    }
  }

  prepareOverlay(sample: ShaderSample, only: Camera | null = null): void {
    sample.frustumCulled = false;
    sample.visible = true;
    const overlays = this.overlays.get(only) ?? [];
    overlays.push(sample);
    this.overlays.set(only, overlays);
    for (const [camera, view] of this.views) {
      if (only === null || only === camera) view.samples.push(sample);
    }
  }

  drew(camera: Camera): void {
    this.shown = camera;
    this.stirredAt = performance.now();
    if (!this.views.has(camera) && this.host.passFor(camera) !== undefined) {
      const view = new ViewSamples();
      view.samples.push(
        ...(this.overlays.get(camera) ?? []),
        ...(this.overlays.get(null) ?? []),
        ...this.samples,
      );
      this.views.set(camera, view);
    }
    if (!this.running && this.next() !== null) void this.run();
  }

  private sample(mesh: Mesh): void {
    mesh.frustumCulled = false;
    showPieceStageAmber(mesh, oneInstance(1));
    this.samples.push(mesh);
    for (const view of this.views.values()) view.samples.push(mesh);
  }

  private next(): Camera | null {
    const { shown } = this;
    if (this.failed || this.host.lost()) return null;
    if (shown !== null && this.views.get(shown)?.owes) return shown;
    for (const [camera, view] of this.views) if (view.owes) return camera;
    return null;
  }

  private async run(): Promise<void> {
    this.running = true;
    try {
      while (this.next() !== null) {
        await this.quiet();
        const camera = this.next();
        if (camera === null) break;
        const view = this.views.get(camera);
        const mesh = view?.samples[view.compiled];
        const pass = this.host.passFor(camera);
        if (!view || !mesh || pass === undefined) continue;
        view.compiled++;
        await compileOffscreen(this.host.renderer, mesh, camera, this.host.scene, pass);
      }
    } catch {
      this.failed = true;
    } finally {
      this.running = false;
    }
  }

  private async quiet(): Promise<void> {
    await after(GAP_MS);
    while (!this.host.lost() && (this.host.busy() || this.stirred)) {
      await after(QUIET_MS);
    }
  }
}
