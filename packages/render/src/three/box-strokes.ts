import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineSegments2 } from "three/addons/lines/webgpu/LineSegments2.js";
import { BoxGeometry, EdgesGeometry, Group, Line2NodeMaterial, type Color } from "three/webgpu";

export interface HaloedStrokeStyle {
  readonly haloSrgb: number;
  readonly coreSrgb: number;
  readonly haloPx: number;
  readonly corePx: number;
}

export interface CoreStrokeStyle {
  readonly coreSrgb: number;
  readonly corePx: number;
  readonly haloPx?: undefined;
}

export type StrokeStyle = HaloedStrokeStyle | CoreStrokeStyle;

export type StrokedShape = "box" | "footprint";

const CORE_ORDER_STEP = 1 / 64;
const HALF = 0.5;
const UNIT_SQUARE = [
  -HALF,
  0,
  -HALF,
  HALF,
  0,
  -HALF,
  HALF,
  0,
  -HALF,
  HALF,
  0,
  HALF,
  HALF,
  0,
  HALF,
  -HALF,
  0,
  HALF,
  -HALF,
  0,
  HALF,
  -HALF,
  0,
  -HALF,
];

function unitBoxEdges(): LineSegmentsGeometry {
  const box = new BoxGeometry(1, 1, 1);
  const edges = new EdgesGeometry(box);
  const strokes = new LineSegmentsGeometry().fromEdgesGeometry(edges);
  edges.dispose();
  box.dispose();
  return strokes;
}

function unitSquareEdges(): LineSegmentsGeometry {
  return new LineSegmentsGeometry().setPositions(UNIT_SQUARE);
}

export class BoxStrokes {
  private readonly edges: LineSegmentsGeometry;
  private readonly halo: Line2NodeMaterial | undefined;
  private readonly haloPx: number;
  private readonly core: Line2NodeMaterial;

  constructor(
    private readonly style: StrokeStyle,
    private renderOrder: number,
    shape: StrokedShape = "box",
  ) {
    this.edges = shape === "box" ? unitBoxEdges() : unitSquareEdges();
    this.haloPx = style.haloPx ?? 0;
    if (style.haloPx !== undefined) {
      this.halo = new Line2NodeMaterial({
        color: style.haloSrgb,
        linewidth: style.haloPx,
        depthTest: false,
        depthWrite: false,
        transparent: true,
      });
    }
    this.core = new Line2NodeMaterial({
      color: style.coreSrgb,
      linewidth: style.corePx,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
  }

  get coreSrgb(): number {
    return this.core.color.getHex();
  }

  setCoreColor(color: Color): void {
    this.core.color.copy(color);
  }

  setPixelRatio(pixelRatio: number): void {
    if (this.halo) this.halo.linewidth = this.haloPx * pixelRatio;
    this.core.linewidth = this.style.corePx * pixelRatio;
  }

  box(): Group {
    const holder = new Group();
    holder.matrixAutoUpdate = false;
    if (this.halo) holder.add(this.stroke(this.halo, this.renderOrder));
    holder.add(this.stroke(this.core, this.renderOrder + CORE_ORDER_STEP));
    return holder;
  }

  reorder(group: Group, renderOrder: number): void {
    if (renderOrder === this.renderOrder) return;
    this.renderOrder = renderOrder;
    for (let i = 0; i < group.children.length; i++) {
      const holder = group.children[i];
      if (!holder) continue;
      const count = holder.children.length;
      for (let j = 0; j < count; j++) {
        const stroke = holder.children[j];
        if (stroke)
          stroke.renderOrder = j === count - 1 ? renderOrder + CORE_ORDER_STEP : renderOrder;
      }
    }
  }

  private stroke(material: Line2NodeMaterial, renderOrder: number): LineSegments2 {
    const stroke = new LineSegments2(this.edges, material);
    stroke.renderOrder = renderOrder;
    stroke.matrixAutoUpdate = false;
    stroke.frustumCulled = false;
    return stroke;
  }
}
