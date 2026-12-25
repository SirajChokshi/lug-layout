import { PERSPECTIVE_VIEW, VIEW_PLAN_HALF_HEIGHT, type BackendInfo } from "@brr/render";
import { AimedBackend } from "../edit/aimed-backend.test-support.ts";

export class ViewRecordingBackend extends AimedBackend {
  orthoHalfHeightLdu: number | undefined;

  override async init(): Promise<BackendInfo> {
    throw new Error("not used");
  }
  override rayThrough(): void {}
  override rayThroughNdc(): void {}
  override setView(view: Float64Array): void {
    const planHalfHeight = view[VIEW_PLAN_HALF_HEIGHT];
    this.orthoHalfHeightLdu = planHalfHeight === PERSPECTIVE_VIEW ? undefined : planHalfHeight;
  }
  override needsFrame(): boolean {
    return false;
  }
}
