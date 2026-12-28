import {
  BufferAttribute,
  BufferGeometry,
  InstancedBufferAttribute,
  InstancedBufferGeometry,
  InstancedMesh,
  Light,
  Line,
  LineSegments,
  LinearSRGBColorSpace,
  Mesh,
  RenderTarget,
  StandardDrawingPipeline,
  type Camera,
  type Material,
  type Object3D,
  type Scene,
  type WebGPURenderer,
} from "three/webgpu";

const DRAWS_PER_STEP = 16;
const TARGET_SIDE_PX = 1;

type ProjectArguments = Parameters<StandardDrawingPipeline["project"]>;
type PlanDraw = (Mesh | Line) & { readonly material: Material };

function isPlanDraw(object: Object3D): object is PlanDraw {
  return (
    (object instanceof Mesh || object instanceof Line) &&
    !Array.isArray(object.material) &&
    object.material.visible
  );
}

function shaderKeyOf(draw: PlanDraw): string {
  const { geometry, material } = draw;
  return [material.id, draw instanceof InstancedMesh, ...Object.keys(geometry.attributes)].join();
}

function smallAttribute(attribute: BufferAttribute): BufferAttribute {
  const { array, itemSize, normalized } = attribute;
  const first = array.slice(0, itemSize);
  return attribute instanceof InstancedBufferAttribute
    ? new InstancedBufferAttribute(first, itemSize, normalized)
    : new BufferAttribute(first, itemSize, normalized);
}

function smallGeometry(geometry: BufferGeometry): BufferGeometry {
  const small =
    geometry instanceof InstancedBufferGeometry
      ? new InstancedBufferGeometry()
      : new BufferGeometry();
  if (small instanceof InstancedBufferGeometry) small.instanceCount = 1;
  if (geometry.index) small.setIndex(smallAttribute(geometry.index));
  for (const [name, attribute] of Object.entries(geometry.attributes)) {
    if (attribute instanceof BufferAttribute) small.setAttribute(name, smallAttribute(attribute));
  }
  return small;
}

function keeperOf(draw: PlanDraw): PlanDraw {
  const geometry = smallGeometry(draw.geometry);
  const { material } = draw;
  if (draw instanceof InstancedMesh) {
    const keeper = new InstancedMesh(geometry, material, 1);
    const color = draw.instanceColor;
    if (color) {
      keeper.instanceColor = new InstancedBufferAttribute(
        color.array.slice(0, color.itemSize),
        color.itemSize,
        color.normalized,
      );
    }
    return keeper;
  }
  return draw instanceof Line ? new LineSegments(geometry, material) : new Mesh(geometry, material);
}

class ListedDraws extends StandardDrawingPipeline {
  readonly draws: PlanDraw[] = [];

  override project(...[object, camera, groupOrder, list, clipping]: ProjectArguments): void {
    for (const child of object.children) {
      if (child instanceof Light) super.project(child, camera, groupOrder, list, clipping);
    }
    for (const draw of this.draws) {
      this.pushRenderItem(list, draw, draw.geometry, draw.material, groupOrder, 0, null, clipping);
    }
  }
}

export class PlanWarmUp {
  private built = new WeakMap<Object3D, Material>();
  private readonly builtShaders = new Set<string>();
  private readonly waiting: PlanDraw[] = [];
  private readonly keepers = new Map<string, PlanDraw>();
  private readonly listed = new ListedDraws();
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

  list(scene: Object3D, plan: Object3D, sample: Object3D): void {
    this.builtShaders.clear();
    for (const keeper of this.keepers.values()) {
      if (this.built.get(keeper) !== keeper.material) this.waiting.push(keeper);
    }
    this.listUnder(scene, plan, false);
    this.listUnder(sample, plan, false);
  }

  drawSome(renderer: WebGPURenderer, scene: Scene, camera: Camera): void {
    const usual = renderer.drawingPipeline;
    this.takeStep(this.listed.draws);
    renderer.drawingPipeline = this.listed;
    renderer.setRenderTarget(this.targetFor(renderer));
    try {
      renderer.render(scene, camera);
    } finally {
      renderer.setRenderTarget(null);
      renderer.drawingPipeline = usual;
      this.listed.draws.length = 0;
    }
  }

  private listUnder(root: Object3D, plan: Object3D, inPlan: boolean): void {
    if (!root.visible) return;
    const kept = inPlan || root === plan;
    if (isPlanDraw(root) && this.built.get(root) !== root.material) {
      this.waiting.push(root);
      if (kept) this.keep(root);
    }
    for (const child of root.children) this.listUnder(child, plan, kept);
  }

  private keep(draw: PlanDraw): void {
    const shader = shaderKeyOf(draw);
    if (this.keepers.has(shader)) return;
    const keeper = keeperOf(draw);
    this.keepers.set(shader, keeper);
    this.waiting.push(keeper);
  }

  private takeStep(draws: PlanDraw[]): void {
    while (draws.length < DRAWS_PER_STEP) {
      const draw = this.waiting.pop();
      if (!draw) return;
      draws.push(draw);
      this.built.set(draw, draw.material);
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
