import { LineSegmentsGeometry } from "three/addons/lines/LineSegmentsGeometry.js";
import { LineSegments2 } from "three/addons/lines/webgpu/LineSegments2.js";
import { BoxGeometry, EdgesGeometry, Group, Line2NodeMaterial, type Color } from "three/webgpu";

export interface StrokeStyle {
  readonly haloSrgb: number;
  readonly coreSrgb: number;
  readonly haloPx: number;
  readonly corePx: number;
}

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
  private readonly halo: Line2NodeMaterial;
  private readonly core: Line2NodeMaterial;

  constructor(
    private readonly style: StrokeStyle,
    private readonly renderOrder: number,
    shape: StrokedShape = "box",
  ) {
    this.edges = shape === "box" ? unitBoxEdges() : unitSquareEdges();
    this.halo = new Line2NodeMaterial({
      color: style.haloSrgb,
      linewidth: style.haloPx,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
    this.core = new Line2NodeMaterial({
      color: style.coreSrgb,
      linewidth: style.corePx,
      depthTest: false,
      depthWrite: false,
      transparent: true,
    });
  }

  get widthsPx(): readonly [number, number] {
    return [this.halo.linewidth, this.core.linewidth];
  }

  get coreSrgb(): number {
    return this.core.color.getHex();
  }

  setCoreColor(color: Color): void {
    this.core.color.copy(color);
  }

  setPixelRatio(pixelRatio: number): void {
    this.halo.linewidth = this.style.haloPx * pixelRatio;
    this.core.linewidth = this.style.corePx * pixelRatio;
  }

  box(): Group {
    const holder = new Group();
    holder.matrixAutoUpdate = false;
    const halo = new LineSegments2(this.edges, this.halo);
    const core = new LineSegments2(this.edges, this.core);
    halo.renderOrder = this.renderOrder;
    core.renderOrder = this.renderOrder + CORE_ORDER_STEP;
    for (const stroke of [halo, core]) {
      stroke.matrixAutoUpdate = false;
      stroke.frustumCulled = false;
    }
    holder.add(halo, core);
    return holder;
  }
}
