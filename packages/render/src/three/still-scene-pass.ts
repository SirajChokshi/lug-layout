import {
  PassNode,
  type Camera,
  type NodeFrame,
  type PassNodeOptions,
  type RenderTarget,
  type Scene,
} from "three/webgpu";
import {
  EVERYTHING,
  LIVE,
  LIVE_AND_CLEAR,
  STILL,
  STILL_OPAQUE,
  type DrawnParts,
} from "./drawn-parts.ts";

type Renderer = NonNullable<NodeFrame["renderer"]>;

export class StillScenePass extends PassNode {
  private kept: RenderTarget | undefined;
  private keptParts = EVERYTHING;
  private keptWidth = 0;
  private keptHeight = 0;
  private stillChanged = true;
  private keepsStill = false;
  private keptDrawCalls = 0;
  private keptTriangles = 0;

  constructor(
    private readonly drawnScene: Scene,
    camera: Camera,
    options: PassNodeOptions,
    private readonly parts: DrawnParts,
  ) {
    super(PassNode.COLOR, drawnScene, camera, options);
  }

  drawNext(stillChanged: boolean, keepsStill: boolean): void {
    this.stillChanged = stillChanged;
    this.keepsStill = keepsStill;
  }

  override updateBefore(frame: NodeFrame): undefined {
    const { renderer } = frame;
    if (this.stillChanged) this.keptParts = EVERYTHING;
    if (!renderer || (this.stillChanged && !this.keepsStill)) {
      this.drawParts(frame, EVERYTHING);
      return;
    }
    const still = this.parts.liveBlendsWithClearParts() ? STILL_OPAQUE : STILL;
    const counted = renderer.info.render;
    if (this.keptParts === still) {
      this.copyKept(renderer, false);
      counted.drawCalls += this.keptDrawCalls;
      counted.triangles += this.keptTriangles;
    } else {
      const drawCalls = counted.drawCalls;
      const triangles = counted.triangles;
      this.drawParts(frame, still);
      this.keptDrawCalls = counted.drawCalls - drawCalls;
      this.keptTriangles = counted.triangles - triangles;
      this.copyKept(renderer, true);
      this.keptParts = still;
    }
    this.drawParts(frame, still === STILL ? LIVE : LIVE_AND_CLEAR);
  }

  private drawParts(frame: NodeFrame, drawn: number): void {
    const clears = drawn !== LIVE && drawn !== LIVE_AND_CLEAR;
    this.autoClear = clears;
    this.autoClearColor = clears;
    this.autoClearDepth = clears;
    this.parts.drawn = drawn;
    const { backgroundNode } = this.drawnScene;
    if (!clears) this.drawnScene.backgroundNode = null;
    try {
      super.updateBefore(frame);
    } finally {
      this.drawnScene.backgroundNode = backgroundNode;
      this.parts.drawn = EVERYTHING;
    }
  }

  override dispose(): void {
    super.dispose();
    this.kept?.dispose();
  }

  private copyKept(renderer: Renderer, keeping: boolean): void {
    const shown = this.renderTarget;
    const kept = this.keptTarget(renderer);
    const from = keeping ? shown : kept;
    const to = keeping ? kept : shown;
    for (let i = 0; i < shown.textures.length; i++) {
      const texture = from.textures[i];
      const copy = to.textures[i];
      if (texture && copy) renderer.copyTextureToTexture(texture, copy);
    }
    if (from.depthTexture && to.depthTexture) {
      renderer.copyTextureToTexture(from.depthTexture, to.depthTexture);
    }
  }

  private keptTarget(renderer: Renderer): RenderTarget {
    const { renderTarget } = this;
    const kept = (this.kept ??= renderTarget.clone());
    const { width, height } = renderTarget;
    if (this.keptWidth !== width || this.keptHeight !== height) {
      this.keptWidth = width;
      this.keptHeight = height;
      kept.setSize(width, height);
      renderer.initRenderTarget(kept);
    }
    return kept;
  }
}
