type Vec3 = readonly [number, number, number];

export interface LayoutFieldPose {
  readonly position: ReadonlyArray<string>;
  readonly heading: number;
}

export type LayoutPoseInput =
  | {
      readonly kind: "lattice";
      readonly x: number;
      readonly z: number;
      readonly yPlates: number;
      readonly turn: number;
      readonly shift: Vec3;
    }
  | {
      readonly kind: "field";
      readonly pose: LayoutFieldPose;
      readonly frame: readonly [number, number];
      readonly frameHalfSteps: number;
      readonly y: number;
      readonly shear?: {
        readonly low: LayoutFieldPose;
        readonly high: LayoutFieldPose;
        readonly risePlates: number;
      };
    };

export type LayoutTargetInput =
  | { readonly kind: "part"; readonly path: string }
  | { readonly kind: "model"; readonly key: string };

export interface LayoutPlacementInput {
  readonly color: number;
  readonly target: LayoutTargetInput;
  readonly pose: LayoutPoseInput;
}

export interface LayoutGroupInput {
  readonly name: string;
  readonly notes: ReadonlyArray<string>;
  readonly placements: ReadonlyArray<LayoutPlacementInput>;
}

export type LayoutModelInput =
  | {
      readonly kind: "original";
      readonly key: string;
      readonly name: string;
      readonly text: string;
    }
  | {
      readonly kind: "drawn";
      readonly key: string;
      readonly name: string;
      readonly notes: ReadonlyArray<string>;
      readonly parts: ReadonlyArray<{
        readonly color: number;
        readonly reference: string;
        readonly matrix: ReadonlyArray<number>;
      }>;
      readonly source: string | null;
      readonly inline: ReadonlyArray<string>;
    };

type Rgb = readonly [number, number, number];

export interface LayoutColourInput {
  readonly code: number;
  readonly name: string;
  readonly rgb: Rgb;
  readonly alpha: number;
  readonly edge: Rgb;
  readonly finish: string | null;
  readonly luminance: number | null;
  readonly material: {
    readonly kind: string;
    readonly fabric?: string;
    readonly rgb?: Rgb;
    readonly alpha?: number;
    readonly luminance?: number;
    readonly fraction?: number;
    readonly vfraction?: number;
    readonly size?: number;
    readonly minSize?: number;
    readonly maxSize?: number;
  } | null;
}

export interface LayoutFileInput {
  readonly name: string;
  readonly title: string;
  readonly notes: ReadonlyArray<string>;
  readonly groups: ReadonlyArray<LayoutGroupInput>;
  readonly models: ReadonlyArray<LayoutModelInput>;
  readonly colours: ReadonlyArray<LayoutColourInput>;
}
