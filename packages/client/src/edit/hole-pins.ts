import {
  LIBRARY_PART_CATALOG,
  PART_BUNDLE_LOADER,
  type ILibraryPartCatalog,
  type IPartBundleLoader,
  type PartConnectors,
} from "@brr/catalog";
import {
  AXIS_FREE,
  BridgeShafts,
  ConnectorTable,
  NO_SHAFT,
  ROTATION_INTS,
  axisDimension,
  shaftOf,
  type HoleBridgeReport,
  type ShaftPart,
  type SnapShapes,
} from "@brr/domain";
import { PLATE_LDU, SIXTEENTHS_PER_LDU, STUD_LDU } from "@brr/math";
import type { BundleLod } from "@brr/schema/bundle";
import { inject, injectable } from "inversify";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import { PLACEABLE_CATALOG, SNAP_SHAPES, WORLD_SESSION } from "../tokens.ts";
import { producedColors } from "./produced-colors.ts";
import type { IWorldSession, ModelFileInput } from "./world-session.ts";

const PIN_PARTS_LOD: BundleLod = "standard";
const LDRAW_PART_PREFIX = "ldraw:";
const VECTOR_INTS = 3;
const LATTICE_SIXTEENTHS = [
  STUD_LDU * SIXTEENTHS_PER_LDU,
  PLATE_LDU * SIXTEENTHS_PER_LDU,
  STUD_LDU * SIXTEENTHS_PER_LDU,
] as const;
const LDRAW_FLIP = [1, -1, -1] as const;

export interface PinShaft {
  readonly part: string;
  readonly title: string;
  readonly color: number;
}

export interface PinPlacement {
  readonly key: string;
  readonly shaft: number;
  readonly file: ModelFileInput;
  readonly origin: ReadonlyArray<number>;
}

export type StudsChecked = (item: string) => Promise<void>;

export type PinRef =
  | { readonly kind: "ready"; readonly refId: number }
  | { readonly kind: "pending" }
  | { readonly kind: "refused" };

const PENDING: PinRef = { kind: "pending" };
const REFUSED: PinRef = { kind: "refused" };

export interface IHolePins {
  shafts(): Promise<BridgeShafts>;
  shaft(index: number): PinShaft | null;
  placement(report: HoleBridgeReport, bridge: number): PinPlacement | null;
  ref(placement: PinPlacement): PinRef;
  prepare(placements: ReadonlyArray<PinPlacement>, studsChecked: StudsChecked): Promise<void>;
}

interface PinPool {
  readonly shafts: BridgeShafts;
  readonly views: ReadonlyArray<PinShaft>;
}

function collinear(columns: PartConnectors): boolean {
  if (columns.count === 0 || columns.freeFace.length > 0) return false;
  const first = columns.axis[0] ?? AXIS_FREE;
  if (first === AXIS_FREE) return false;
  const dimension = axisDimension(first);
  for (let c = 0; c < columns.count; c++) {
    const axis = columns.axis[c] ?? AXIS_FREE;
    if (axis === AXIS_FREE || axisDimension(axis) !== dimension) return false;
    for (let side = 1; side < VECTOR_INTS; side++) {
      const across = (dimension + side) % VECTOR_INTS;
      if (columns.origin[c * VECTOR_INTS + across] !== columns.origin[across]) return false;
    }
  }
  return true;
}

function lduText(sixteenths: number): string {
  return String(sixteenths / SIXTEENTHS_PER_LDU + 0);
}

function floorTo(value: number, step: number): number {
  return Math.floor(value / step) * step;
}

export function pinPlacement(
  shaft: PinShaft,
  index: number,
  pin: ArrayLike<number>,
  rotation: ArrayLike<number>,
): PinPlacement {
  const offset: number[] = [];
  for (let d = 0; d < VECTOR_INTS; d++) {
    const at = pin[d] ?? 0;
    offset.push(at - floorTo(at, LATTICE_SIXTEENTHS[d] ?? 1));
  }
  const matrix: number[] = [];
  for (let row = 0; row < VECTOR_INTS; row++) {
    for (let column = 0; column < VECTOR_INTS; column++) {
      const turned = rotation[row * VECTOR_INTS + column] ?? 0;
      matrix.push(turned * (LDRAW_FLIP[row] ?? 1) * (LDRAW_FLIP[column] ?? 1) + 0);
    }
  }
  const at = offset.map((value, d) => lduText(value * (LDRAW_FLIP[d] ?? 1)));
  const number = shaft.part.replace(LDRAW_PART_PREFIX, "");
  const shown = offset.map(lduText).join(" ");
  const name = `${number} ${shaft.title} at ${shown}.ldr`;
  const line = `1 ${shaft.color} ${at.join(" ")} ${matrix.join(" ")} ${number}.dat`;
  const text = [`0 ${shaft.title}`, `0 Name: ${name}`, "0 Author: Brick Railroad", line, ""];
  return {
    key: `${shaft.part}@${shaft.color} ${matrix.join(",")} ${offset.join(",")}`,
    shaft: index,
    file: { name, bytes: new TextEncoder().encode(text.join("\n")) },
    origin: Array.from(pin),
  };
}

@injectable()
export class HolePins implements IHolePins {
  private pool: Promise<PinPool> | null = null;
  private views: ReadonlyArray<PinShaft> = [];
  private readonly refs = new Map<string, number>();
  private readonly refused = new Set<string>();
  private readonly preparing = new Map<string, Promise<void>>();

  constructor(
    @inject(WORLD_SESSION) private readonly session: IWorldSession,
    @inject(PLACEABLE_CATALOG) private readonly catalog: IPlaceableCatalog,
    @inject(PART_BUNDLE_LOADER) private readonly loader: IPartBundleLoader,
    @inject(LIBRARY_PART_CATALOG) private readonly library: ILibraryPartCatalog,
    @inject(SNAP_SHAPES) private readonly shapes: SnapShapes,
  ) {}

  async shafts(): Promise<BridgeShafts> {
    this.pool ??= this.measurePool().catch((error: unknown) => {
      this.pool = null;
      throw error;
    });
    const pool = await this.pool;
    this.views = pool.views;
    return pool.shafts;
  }

  shaft(index: number): PinShaft | null {
    return this.views[index] ?? null;
  }

  placement(report: HoleBridgeReport, bridge: number): PinPlacement | null {
    const index = report.shaft[bridge] ?? NO_SHAFT;
    const shaft = this.shaft(index);
    if (!shaft) return null;
    return pinPlacement(
      shaft,
      index,
      report.pin.subarray(bridge * VECTOR_INTS, (bridge + 1) * VECTOR_INTS),
      report.rotation.subarray(bridge * ROTATION_INTS, (bridge + 1) * ROTATION_INTS),
    );
  }

  ref(placement: PinPlacement): PinRef {
    const refId = this.refs.get(placement.key);
    if (refId !== undefined) return { kind: "ready", refId };
    return this.refused.has(placement.key) ? REFUSED : PENDING;
  }

  async prepare(
    placements: ReadonlyArray<PinPlacement>,
    studsChecked: StudsChecked,
  ): Promise<void> {
    await Promise.all(placements.map((placement) => this.prepared(placement, studsChecked)));
  }

  private prepared(placement: PinPlacement, studsChecked: StudsChecked): Promise<void> {
    if (this.refs.has(placement.key) || this.refused.has(placement.key)) return Promise.resolve();
    let preparing = this.preparing.get(placement.key);
    if (!preparing) {
      preparing = this.importPin(placement, studsChecked).finally(() =>
        this.preparing.delete(placement.key),
      );
      this.preparing.set(placement.key, preparing);
    }
    return preparing;
  }

  private async importPin(placement: PinPlacement, studsChecked: StudsChecked): Promise<void> {
    const added = await this.session.addModelFile(placement.file, "quiet");
    if (added.kind === "refused") {
      this.refused.add(placement.key);
      return;
    }
    await studsChecked(added.item);
    const refId = this.catalog.itemRefId(added.item);
    if (refId === null) this.refused.add(placement.key);
    else this.refs.set(placement.key, refId);
  }

  private async measurePool(): Promise<PinPool> {
    const [manifest, crosswalk, library] = await Promise.all([
      this.loader.loadManifest(PIN_PARTS_LOD),
      this.loader.loadCrosswalk(PIN_PARTS_LOD),
      this.library.load(),
    ]);
    const colors = library
      ? producedColors(library.file, crosswalk)
      : new Map<string, ReadonlyArray<number>>();
    const listed = new Set(library?.file.parts.id ?? []);
    const offered = manifest.parts.filter(
      (part) =>
        listed.has(part.id.replace(LDRAW_PART_PREFIX, "")) &&
        (colors.get(part.id) ?? []).length > 0,
    );
    const measured = await Promise.all(
      offered.map(async (part) => {
        const loaded = await this.loader.readPartConnectors(PIN_PARTS_LOD, part.id);
        if (loaded.kind !== "loaded" || !collinear(loaded.connectors)) return null;
        const table = ConnectorTable.fromColumns(loaded.connectors, this.shapes, part.id);
        const shaft = shaftOf(table, this.shapes);
        const [color] = colors.get(part.id) ?? [];
        if (!shaft || color === undefined) return null;
        return { shaftPart: { table, shaft }, view: { part: part.id, title: part.title, color } };
      }),
    );
    const shafts = measured
      .filter((entry) => entry !== null)
      .toSorted((a, b) => (a.view.part < b.view.part ? -1 : a.view.part > b.view.part ? 1 : 0));
    const parts: ShaftPart[] = shafts.map((entry) => entry.shaftPart);
    return { shafts: new BridgeShafts(parts), views: shafts.map((entry) => entry.view) };
  }
}
