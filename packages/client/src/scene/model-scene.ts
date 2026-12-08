import type { BundleLod, NotDrawnSection } from "@brr/schema/bundle";
import { PART_BUNDLE_LOADER, type IPartBundleLoader } from "@brr/catalog";
import {
  INSTANCE_MATRIX_FLOATS,
  SCENE_BACKEND,
  VIEW_FLOATS,
  writePerspectiveView,
  type ISceneBackend,
} from "@brr/render";
import { BomCounter } from "@brr/domain";
import { inject, injectable } from "inversify";
import { chunkKey } from "@brr/math";
import {
  NO_PART_NAMES,
  notDrawnItems,
  sceneRegion,
  type BomInput,
  type BomScope,
  type IBomSource,
} from "../bom/bom-service.ts";
import { ColorTable, showChunks, type IViewerScene, type SceneSummary } from "./viewer-scene.ts";
import { withStuds } from "./stud-stream.ts";

export type ModelView = "orbit" | "top" | "below";

export interface ModelCamera {
  readonly distanceLdu: number | null;
  readonly zoom: boolean;
}

export interface IModelScene extends IViewerScene, IBomSource {
  selectModel(name: string, view: ModelView): void;
  configureCamera(camera: ModelCamera): void;
}

const ORBIT_DISTANCE_FACTOR = 2.8;
const ORBIT_ELEVATION_FACTOR = 0.9;
const ELEVATION_PER_DISTANCE = ORBIT_ELEVATION_FACTOR / ORBIT_DISTANCE_FACTOR;
const MIN_ORBIT_RADIUS_LDU = 200;
const TOP_VIEW_DISTANCE_FACTOR = 3.2;
const TOP_VIEW_TILT_LDU = 0.001;
const ZOOM_NEAREST_RADIUS_FACTOR = 1.2;
const ZOOM_FARTHEST_LDU = 40_000;
const ZOOM_TURNS_PER_PERIOD = 0.25;
const MODEL_ORIGIN = Float32Array.of(1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0);
const FAR_MODEL_INDEX = 0;
const FAR_MODEL_ID = 0;

const MODEL_ORIGIN_LDU = 0;

interface LoadedModel {
  readonly lod: BundleLod;
  readonly partIds: ReadonlyArray<string>;
  readonly ldrawColors: ReadonlyArray<number>;
  readonly instanceCount: number;
  readonly partIndex: Uint16Array;
  readonly ldrawColor: Uint32Array;
  readonly notDrawn: ReadonlyArray<NotDrawnSection>;
}

@injectable()
export class ModelScene implements IModelScene {
  private readonly cameraView = new Float64Array(VIEW_FLOATS);
  private modelName = "";
  private view: ModelView = "orbit";
  private camera: ModelCamera = { distanceLdu: null, zoom: false };
  private centreX = 0;
  private centreY = 0;
  private centreZ = 0;
  private radius = MIN_ORBIT_RADIUS_LDU;
  private loaded: LoadedModel | null = null;

  constructor(
    @inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader,
    @inject(SCENE_BACKEND) readonly backend: ISceneBackend,
  ) {}

  selectModel(name: string, view: ModelView): void {
    this.modelName = name;
    this.view = view;
  }

  configureCamera(camera: ModelCamera): void {
    this.camera = camera;
  }

  async load(lod: BundleLod): Promise<SceneSummary> {
    const [{ bundle, entry, model }, far] = await Promise.all([
      this.loader.loadModel(lod, this.modelName),
      this.loader.loadModel("far", this.modelName),
    ]);
    const farMesh = far.farMesh;
    const colors = new ColorTable(bundle);
    this.loaded = {
      lod,
      partIds: bundle.parts.map((part) => part.id),
      ldrawColors: bundle.colors.map((color) => color.code),
      instanceCount: model.instanceCount,
      partIndex: model.partIndex,
      ldrawColor: model.ldrawColor,
      notDrawn: entry.notDrawn ?? [],
    };
    const colorIndex = new Uint16Array(model.instanceCount);
    for (let i = 0; i < model.instanceCount; i++) {
      colorIndex[i] = colors.indexOfCode(model.ldrawColor[i] ?? 0);
    }
    this.frame(model.matrices, model.instanceCount);
    const chunk = withStuds(
      {
        originX: 0,
        originZ: 0,
        count: model.instanceCount,
        partIndex: model.partIndex,
        colorIndex,
        matrices: model.matrices,
      },
      bundle.parts,
      colors,
      model.studCover,
    );
    const key = chunkKey(0, 0);
    const summary = showChunks(
      this.backend,
      bundle,
      far.bundle,
      colors,
      [
        {
          key,
          instances: farMesh
            ? { ...chunk, voxelized: new Uint8Array(model.instanceCount).fill(1) }
            : chunk,
        },
      ],
      {
        name: entry.name,
        source: entry.source,
        sections: model.sections,
      },
      farMesh,
    );
    if (!farMesh) return summary;
    this.backend.setFarModel(FAR_MODEL_ID, {
      modelIndex: FAR_MODEL_INDEX,
      originX: 0,
      originZ: 0,
      matrix: MODEL_ORIGIN,
      chunkKeys: [key],
    });
    return summary;
  }

  bomRevision(): number {
    return 0;
  }

  bomInput(scope: BomScope): BomInput {
    const loaded = this.loaded;
    if (!loaded) throw new Error("the model scene has not loaded a model");
    const counter = new BomCounter(loaded.partIds, loaded.ldrawColors);
    const region = sceneRegion(scope);
    const included =
      region === null ||
      (MODEL_ORIGIN_LDU >= region.minX &&
        MODEL_ORIGIN_LDU < region.maxX &&
        MODEL_ORIGIN_LDU >= region.minZ &&
        MODEL_ORIGIN_LDU < region.maxZ);
    if (included) {
      counter.addInstances(loaded.partIndex, loaded.ldrawColor, loaded.instanceCount, 1);
    }
    const placements = included ? 1 : 0;
    return {
      name: this.modelName,
      lod: loaded.lod,
      placements,
      vehicles: 0,
      counter,
      uncounted: notDrawnItems(this.modelName, loaded.notDrawn, placements),
      lsynth: [],
      unloaded: [],
      leftOut: [],
      shopping: null,
      tables: null,
      names: NO_PART_NAMES,
    };
  }

  private frame(matrices: Float32Array, count: number): void {
    const min = [Infinity, Infinity, Infinity];
    const max = [-Infinity, -Infinity, -Infinity];
    for (let i = 0; i < count; i++) {
      for (let axis = 0; axis < 3; axis++) {
        const value = matrices[i * INSTANCE_MATRIX_FLOATS + 3 + axis * 4] ?? 0;
        min[axis] = Math.min(min[axis] ?? value, value);
        max[axis] = Math.max(max[axis] ?? value, value);
      }
    }
    const centre = (axis: number): number =>
      count > 0 ? ((min[axis] ?? 0) + (max[axis] ?? 0)) / 2 : 0;
    this.centreX = centre(0);
    this.centreY = centre(1);
    this.centreZ = centre(2);
    let furthest = 0;
    for (let i = 0; i < count; i++) {
      const dx = (matrices[i * INSTANCE_MATRIX_FLOATS + 3] ?? 0) - this.centreX;
      const dy = (matrices[i * INSTANCE_MATRIX_FLOATS + 7] ?? 0) - this.centreY;
      const dz = (matrices[i * INSTANCE_MATRIX_FLOATS + 11] ?? 0) - this.centreZ;
      furthest = Math.max(furthest, Math.hypot(dx, dy, dz));
    }
    this.radius = Math.max(furthest, MIN_ORBIT_RADIUS_LDU);
  }

  private zoomDistance(t: number): number {
    const nearest = this.radius * ZOOM_NEAREST_RADIUS_FACTOR;
    const outward = 0.5 - 0.5 * Math.cos(t * 2 * Math.PI);
    return nearest * (ZOOM_FARTHEST_LDU / nearest) ** outward;
  }

  setCamera(t: number): void {
    if (this.view === "top") {
      this.backend.setView(
        writePerspectiveView(
          this.cameraView,
          this.centreX,
          this.centreY + this.radius * TOP_VIEW_DISTANCE_FACTOR,
          this.centreZ + TOP_VIEW_TILT_LDU,
          this.centreX,
          this.centreY,
          this.centreZ,
        ),
      );
      return;
    }
    const turns = this.camera.zoom ? t * ZOOM_TURNS_PER_PERIOD : t;
    const angle = turns * 2 * Math.PI;
    const distance = this.camera.zoom
      ? this.zoomDistance(t)
      : (this.camera.distanceLdu ?? this.radius * ORBIT_DISTANCE_FACTOR);
    this.backend.setView(
      writePerspectiveView(
        this.cameraView,
        this.centreX + distance * Math.cos(angle),
        this.centreY + (this.view === "below" ? -1 : 1) * distance * ELEVATION_PER_DISTANCE,
        this.centreZ + distance * Math.sin(angle),
        this.centreX,
        this.centreY,
        this.centreZ,
      ),
    );
  }
}
