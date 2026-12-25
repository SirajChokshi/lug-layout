import {
  ShadowNode,
  type DepthTexture,
  type DirectionalLight,
  type NodeFrame,
  type RenderTarget,
} from "three/webgpu";
import { EVERYTHING, LIVE, STILL, type ShadowCasters } from "./drawn-parts.ts";

export class StillShadowNode extends ShadowNode {
  declare private readonly shadowMap: RenderTarget;
  private kept: DepthTexture | undefined;
  private keptOf: DepthTexture | undefined;
  private stillChanged = true;
  private vehiclesMove = false;

  constructor(
    private readonly sun: DirectionalLight,
    private readonly casters: ShadowCasters,
  ) {
    super(sun, sun.shadow);
  }

  drawNext(stillChanged: boolean, vehiclesMove: boolean): void {
    this.stillChanged ||= stillChanged;
    this.vehiclesMove = vehiclesMove;
  }

  renderShadow(frame: NodeFrame): void {
    const { renderer } = frame;
    const shown = this.shadowMap.depthTexture;
    if (!this.vehiclesMove || !renderer || !shown) {
      this.drawCasters(frame, EVERYTHING);
      this.stillChanged = true;
      return;
    }
    const kept = this.keptFor(shown);
    if (this.stillChanged) {
      this.drawCasters(frame, STILL);
      renderer.copyTextureToTexture(shown, kept);
      this.stillChanged = false;
    } else renderer.copyTextureToTexture(kept, shown);
    this.drawCasters(frame, LIVE);
  }

  override dispose(): void {
    super.dispose();
    this.kept?.dispose();
    this.kept = undefined;
    this.keptOf = undefined;
  }

  private keptFor(shown: DepthTexture): DepthTexture {
    if (this.kept && this.keptOf === shown) return this.kept;
    this.kept?.dispose();
    this.kept = shown.clone();
    this.keptOf = shown;
    this.stillChanged = true;
    return this.kept;
  }

  private drawCasters({ renderer, scene }: NodeFrame, drawn: number): void {
    if (!renderer || !scene) return;
    const { sun, shadowMap, casters } = this;
    const { shadow } = sun;
    shadow.updateMatrices(sun);
    shadowMap.setSize(shadow.mapSize.width, shadow.mapSize.height);
    const { autoClear } = renderer;
    renderer.autoClear = drawn !== LIVE;
    casters.drawn = drawn;
    try {
      renderer.render(scene, shadow.camera);
    } finally {
      casters.drawn = EVERYTHING;
      renderer.autoClear = autoClear;
    }
  }
}
