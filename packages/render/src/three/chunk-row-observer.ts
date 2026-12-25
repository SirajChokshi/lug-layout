import {
  NodeMaterialObserver,
  RenderObjectRefreshType,
  type NodeBuilder,
  type NodeFrame,
} from "three/webgpu";
import { ChunkGroup } from "./chunk-group.ts";

interface RowDraw {
  readonly bundle: unknown;
}

interface RefreshingObserver {
  needsRefresh(draw: RowDraw, frame: NodeFrame): RenderObjectRefreshType;
}

function refreshes(
  observer: NodeMaterialObserver,
): observer is NodeMaterialObserver & RefreshingObserver {
  return "needsRefresh" in observer && typeof observer.needsRefresh === "function";
}

function refreshing(observer: NodeMaterialObserver): RefreshingObserver {
  if (refreshes(observer)) return observer;
  throw new Error("this three.js observer has no needsRefresh to defer to outside a bundle");
}

export class ChunkRowObserver extends NodeMaterialObserver implements RefreshingObserver {
  private readonly refreshedFor = new WeakMap<RowDraw, number>();
  private readonly outsideBundle: RefreshingObserver;

  constructor(builder: NodeBuilder) {
    super(builder);
    this.outsideBundle = refreshing(new NodeMaterialObserver(builder));
  }

  needsRefresh(draw: RowDraw, frame: NodeFrame): RenderObjectRefreshType {
    const { bundle } = draw;
    if (!(bundle instanceof ChunkGroup)) return this.outsideBundle.needsRefresh(draw, frame);
    const sharedRefreshed = this.renderId === frame.renderId;
    this.renderId = frame.renderId;
    if (this.refreshedFor.get(draw) !== bundle.refresh) {
      this.refreshedFor.set(draw, bundle.refresh);
      return RenderObjectRefreshType.FULL;
    }
    return sharedRefreshed ? RenderObjectRefreshType.NONE : RenderObjectRefreshType.SHARED;
  }
}
