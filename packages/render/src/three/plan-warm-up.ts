import {
  InstancedMesh,
  Light,
  Line,
  LinearSRGBColorSpace,
  Mesh,
  RenderTarget,
  StandardDrawingPipeline,
  type BufferGeometry,
  type Camera,
  type Material,
  type Object3D,
  type Scene,
  type WebGPURenderer,
} from "three/webgpu";

const DRAWS_PER_STEP = 16;
const TARGET_SIDE_PX = 1;

type ProjectArguments = Parameters<StandardDrawingPipeline["project"]>;

interface PlanDraw {
  readonly object: Object3D;
  readonly geometry: BufferGeometry;
  readonly material: Material;
}

class ListedDraws extends StandardDrawingPipeline {
  readonly draws: PlanDraw[] = [];

  override project(...[object, camera, groupOrder, list, clipping]: ProjectArguments): void {
    for (const child of object.children) {
      if (child instanceof Light) super.project(child, camera, groupOrder, list, clipping);
    }
    for (const { object: drawn, geometry, material } of this.draws) {
      this.pushRenderItem(list, drawn, geometry, material, groupOrder, 0, null, clipping);
    }
  }
}

function shaderKeyOf({ object, geometry, material }: PlanDraw): string {
  return [material.id, object instanceof InstancedMesh, ...Object.keys(geometry.attributes)].join();
}

function drawOf(object: Object3D): PlanDraw | null {
  if (!(object instanceof Mesh || object instanceof Line)) return null;
  const { geometry, material } = object;
  return Array.isArray(material) || !material.visible ? null : { object, geometry, material };
}

export class PlanWarmUp {
  private built = new WeakMap<Object3D, Material>();
  private readonly builtShaders = new Set<string>();
  private readonly waiting: PlanDraw[] = [];
  private target: RenderTarget | undefined;

  get waits(): boolean {
    return this.waiting.length > 0;
  }

  forget(): void {
    this.waiting.length = 0;
  }

  lightsChanged(): void {
    this.built = new WeakMap();
  }

  list(...roots: ReadonlyArray<Object3D>): void {
    this.builtShaders.clear();
    for (const root of roots) this.listUnder(root);
  }

  drawSome(renderer: WebGPURenderer, scene: Scene, camera: Camera): void {
    const usual = renderer.drawingPipeline;
    const listed = new ListedDraws();
    this.takeStep(listed.draws);
    renderer.drawingPipeline = listed;
    renderer.setRenderTarget(this.targetFor(renderer));
    try {
      renderer.render(scene, camera);
    } finally {
      renderer.setRenderTarget(null);
      renderer.drawingPipeline = usual;
    }
  }

  private listUnder(root: Object3D): void {
    if (!root.visible) return;
    const draw = drawOf(root);
    if (draw && this.built.get(root) !== draw.material) this.waiting.push(draw);
    for (const child of root.children) this.listUnder(child);
  }

  private takeStep(draws: PlanDraw[]): void {
    while (draws.length < DRAWS_PER_STEP) {
      const draw = this.waiting.pop();
      if (!draw) return;
      draws.push(draw);
      this.built.set(draw.object, draw.material);
      const shader = shaderKeyOf(draw);
      if (this.builtShaders.has(shader)) continue;
      this.builtShaders.add(shader);
      return;
    }
  }

  private targetFor(renderer: WebGPURenderer): RenderTarget {
    return (this.target ??= new RenderTarget(TARGET_SIDE_PX, TARGET_SIDE_PX, {
      type: renderer.getOutputBufferType(),
      colorSpace: LinearSRGBColorSpace,
      samples: renderer.samples,
      stencilBuffer: renderer.stencil,
    }));
  }
}
