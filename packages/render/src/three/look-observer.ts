import { NodeMaterialObserver, type NodeBuilder, type Object3D, type Texture } from "three/webgpu";
import { edgeIdOf } from "./edge-ids.ts";

interface LookDraw {
  readonly object: Object3D;
}

interface DrawnLast {
  edgeId?: number;
  colorIndices?: InstanceValues | null;
  colorIndicesVersion?: number;
  lookupsVersion?: number;
}

export interface InstanceValues {
  readonly version: number;
}

export interface LookInputs {
  readonly textures: ReadonlyArray<{ readonly value: Texture }>;
  readonly pitch: { readonly value: number };
  readonly colorIndicesOf: (object: Object3D) => InstanceValues | null;
}

interface WatchingObserver extends NodeMaterialObserver {
  getRenderObjectData(draw: LookDraw): DrawnLast;
  equals(draw: LookDraw, lights: unknown, renderId: number): boolean;
}

type WatchingObserverClass = new (builder: NodeBuilder) => WatchingObserver;

function watches(
  observer: typeof NodeMaterialObserver,
): observer is WatchingObserverClass & typeof NodeMaterialObserver {
  const { prototype } = observer;
  return "equals" in prototype && "getRenderObjectData" in prototype;
}

function watchingObserver(): WatchingObserverClass {
  if (watches(NodeMaterialObserver)) return NodeMaterialObserver;
  throw new Error("this three.js observer has no equals to add a look's inputs to");
}

export class LookObserver extends watchingObserver() {
  private readonly textures: Array<Texture | null>;
  private readonly textureVersions: Float64Array;
  private pitch = 0;
  private lookupsRenderId = -1;
  private lookupsVersion = 0;

  constructor(
    builder: NodeBuilder,
    private readonly inputs: LookInputs,
  ) {
    super(builder);
    this.textures = inputs.textures.map(() => null);
    this.textureVersions = new Float64Array(inputs.textures.length);
    this.hasNode = false;
  }

  override equals(draw: LookDraw, lights: unknown, renderId: number): boolean {
    const same = super.equals(draw, lights, renderId);
    return this.sameLook(draw, renderId) && same;
  }

  private sameLook(draw: LookDraw, renderId: number): boolean {
    this.readLookups(renderId);
    const last = this.getRenderObjectData(draw);
    const { object } = draw;
    const edgeId = edgeIdOf(object);
    const colorIndices = this.inputs.colorIndicesOf(object);
    const colorIndicesVersion = colorIndices === null ? 0 : colorIndices.version;
    if (
      last.edgeId === edgeId &&
      last.colorIndices === colorIndices &&
      last.colorIndicesVersion === colorIndicesVersion &&
      last.lookupsVersion === this.lookupsVersion
    ) {
      return true;
    }
    last.edgeId = edgeId;
    last.colorIndices = colorIndices;
    last.colorIndicesVersion = colorIndicesVersion;
    last.lookupsVersion = this.lookupsVersion;
    return false;
  }

  private readLookups(renderId: number): void {
    if (this.lookupsRenderId === renderId) return;
    this.lookupsRenderId = renderId;
    const { inputs, textures, textureVersions } = this;
    let changed = this.pitch !== inputs.pitch.value;
    this.pitch = inputs.pitch.value;
    for (let i = 0; i < inputs.textures.length; i++) {
      const texture = inputs.textures[i]?.value ?? null;
      const version = texture === null ? 0 : texture.version;
      if (textures[i] === texture && textureVersions[i] === version) continue;
      textures[i] = texture;
      textureVersions[i] = version;
      changed = true;
    }
    if (changed) this.lookupsVersion++;
  }
}
