import type { ServiceIdentifier } from "inversify";
import type { IPlanSceneBackend } from "./plan-scene.ts";
import type { ISceneBackend, IShowcaseRenderer, IThumbnailRenderer } from "./scene-backend.ts";
import type { ThreeSceneBackend } from "./three/three-scene-backend.ts";

export const SCENE_BACKEND: ServiceIdentifier<ISceneBackend> =
  Symbol.for("brr.render.SceneBackend");
export const PLAN_SCENE_BACKEND: ServiceIdentifier<IPlanSceneBackend> = Symbol.for(
  "brr.render.PlanSceneBackend",
);
export const THUMBNAIL_RENDERER: ServiceIdentifier<IThumbnailRenderer> = Symbol.for(
  "brr.render.ThumbnailRenderer",
);
export const SHOWCASE_RENDERER: ServiceIdentifier<IShowcaseRenderer> = Symbol.for(
  "brr.render.ShowcaseRenderer",
);
export const THREE_SCENE_BACKEND: ServiceIdentifier<ThreeSceneBackend> = Symbol.for(
  "brr.render.ThreeSceneBackend",
);
