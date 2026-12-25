import type { PartVehicle } from "@brr/catalog";
import type { VehicleSpec } from "@brr/sim";
import { inject, injectable } from "inversify";
import { vehicleSpec } from "../sim/consist.ts";
import { RUNNING_GEAR_OVERRIDES } from "../tokens.ts";
import {
  detectedBogies,
  effectiveVehicle,
  inVehicleFrame,
  toModelFrame,
  type EffectiveVehicle,
} from "./override.ts";
import {
  RUNNING_GEAR_OVERRIDE_VERSION,
  type BogieOverride,
  type CouplerOverride,
  type RunningGearOverride,
  type Vec3,
  type VehicleOverride,
} from "@brr/schema/bundle";
import type { IRunningGearOverrideStore } from "./override-store.ts";
import { BOX_FLOATS } from "../edit/local-box.ts";

export interface GearModelSource {
  readonly name: string;
  readonly sha256: string;
  readonly vehicles: ReadonlyArray<PartVehicle>;
  readonly instanceBoxes: Float64Array;
  readonly instanceCorners: Float64Array;
  readonly obsoleteMagnets: ReadonlyArray<ReadonlyArray<string>>;
}

export interface GearBox {
  readonly instance: number;
  readonly minX: number;
  readonly maxX: number;
  readonly minY: number;
  readonly maxY: number;
  readonly minZ: number;
  readonly maxZ: number;
  readonly bogie: number | null;
  readonly wheelset: boolean;
  readonly coupler: boolean;
}

export type CouplerEnd = "front" | "rear";

export interface GearCoupler {
  readonly end: CouplerEnd;
  readonly instance: number;
  readonly face: Vec3;
  readonly bogie: number | null;
  readonly obsoleteSources: ReadonlyArray<string>;
}

export type RunningGearSource = "detected" | "override" | "override refused";

export interface GearView {
  readonly model: string;
  readonly sha256: string;
  readonly vehicle: number;
  readonly source: "detected" | "override";
  readonly savedOverrideRefused: ReadonlyArray<string> | null;
  readonly boxes: ReadonlyArray<GearBox>;
  readonly pivots: ReadonlyArray<Vec3>;
  readonly axles: ReadonlyArray<Vec3>;
  readonly couplers: ReadonlyArray<GearCoupler>;
  readonly obsoleteMagnets: ReadonlyArray<string>;
  readonly spec: VehicleSpec | null;
  readonly detectedSpec: VehicleSpec;
  readonly issues: ReadonlyArray<string>;
}

export interface GearModelView {
  readonly name: string;
  readonly sha256: string;
  readonly vehicles: number;
  readonly sources: ReadonlyArray<RunningGearSource>;
}

export interface GearSnapshot {
  readonly models: ReadonlyArray<GearModelView>;
  readonly selected: { readonly model: string; readonly vehicle: number } | null;
  readonly view: GearView | null;
  readonly dirty: boolean;
  readonly busy: boolean;
  readonly error: string | null;
  readonly storeProblem: string | null;
}

export interface IRunningGear {
  subscribe(listener: () => void): () => void;
  snapshot(): GearSnapshot;
  setModels(models: ReadonlyArray<GearModelSource>): Promise<void>;
  effectiveVehicles(model: string): ReadonlyArray<PartVehicle>;
  gearSource(model: string, vehicle: number): RunningGearSource;
  select(model: string, vehicle: number): void;
  assignPart(instance: number, bogie: number | null): void;
  setPivot(bogie: number, xLdu: number, zLdu: number): void;
  setCouplerFace(instance: number, xLdu: number, zLdu: number): void;
  addBogie(): void;
  removeBogie(bogie: number): void;
  save(): Promise<void>;
  reset(): Promise<void>;
}

const EMPTY: GearSnapshot = {
  models: [],
  selected: null,
  view: null,
  dirty: false,
  busy: false,
  error: null,
  storeProblem: null,
};

function detectedFace(vehicle: PartVehicle, instance: number): Vec3 | null {
  for (const coupler of [vehicle.frontCoupler, vehicle.rearCoupler]) {
    if (coupler?.instance === instance) return coupler.face;
  }
  return null;
}

export function exactLduText(value: number): string {
  return String(value);
}

function toDetected(vehicle: PartVehicle, model: Vec3): Vec3 {
  const cos = Math.cos(vehicle.yaw);
  const sin = Math.sin(vehicle.yaw);
  const dx = model[0] - vehicle.origin[0];
  const dz = model[2] - vehicle.origin[1];
  return [dx * cos + dz * sin, model[1], -dx * sin + dz * cos];
}

@injectable()
export class RunningGearEditor implements IRunningGear {
  private readonly listeners = new Set<() => void>();
  private models: ReadonlyArray<GearModelSource> = [];
  private readonly stored = new Map<string, RunningGearOverride>();
  private readonly loaded = new Set<string>();
  private selected: { model: string; vehicle: number } | null = null;
  private draft: VehicleOverride | null = null;
  private dirty = false;
  private busy = false;
  private error: string | null = null;
  private storeProblem: string | null = null;
  private current: GearSnapshot = EMPTY;

  constructor(@inject(RUNNING_GEAR_OVERRIDES) private readonly store: IRunningGearOverrideStore) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): GearSnapshot {
    return this.current;
  }

  async setModels(models: ReadonlyArray<GearModelSource>): Promise<void> {
    this.models = models;
    this.stored.clear();
    this.loaded.clear();
    this.storeProblem = null;
    for (const model of models) {
      try {
        await this.load(model);
      } catch (e) {
        this.storeProblem = `saved running gear could not be read, so every vehicle runs its detected gear: ${String(e)}`;
      }
    }
    this.publish();
  }

  effectiveVehicles(model: string): ReadonlyArray<PartVehicle> {
    const source = this.source(model);
    if (!source) throw new Error(`model ${model} has no running gear source`);
    return source.vehicles.map(
      (vehicle, v) => this.savedResult(source.sha256, vehicle, v)?.vehicle ?? vehicle,
    );
  }

  gearSource(model: string, vehicle: number): RunningGearSource {
    const source = this.source(model);
    const baked = source?.vehicles[vehicle];
    if (!source || !baked) throw new Error(`model ${model} has no vehicle ${vehicle}`);
    const result = this.savedResult(source.sha256, baked, vehicle);
    if (!result) return "detected";
    return result.vehicle ? "override" : "override refused";
  }

  select(model: string, vehicle: number): void {
    const source = this.source(model);
    if (!source || !source.vehicles[vehicle]) return;
    this.selected = { model, vehicle };
    this.draft = this.storedVehicle(source.sha256, vehicle) ?? null;
    this.dirty = false;
    this.error = null;
    this.publish();
  }

  assignPart(instance: number, bogie: number | null): void {
    this.edit((draft) => {
      const bogies = (draft.bogies ?? []).map((b, i) => ({
        ...b,
        instances:
          i === bogie
            ? [...b.instances.filter((x) => x !== instance), instance]
            : b.instances.filter((x) => x !== instance),
      }));
      return { ...draft, bogies };
    });
  }

  setPivot(bogie: number, xLdu: number, zLdu: number): void {
    this.edit((draft) => ({
      ...draft,
      bogies: (draft.bogies ?? []).map((b, i) =>
        i === bogie ? { ...b, pivot: [xLdu, b.pivot[1], zLdu] } : b,
      ),
    }));
  }

  setCouplerFace(instance: number, xLdu: number, zLdu: number): void {
    this.edit((draft, vehicle) => {
      const existing = draft.couplers?.find((c) => c.instance === instance)?.face;
      const base = existing ?? detectedFace(vehicle, instance);
      if (!base) return draft;
      const others = (draft.couplers ?? []).filter((c) => c.instance !== instance);
      const moved: CouplerOverride = { instance, face: [xLdu, base[1], zLdu] };
      return { ...draft, couplers: [...others, moved] };
    });
  }

  addBogie(): void {
    this.edit((draft) => {
      const bogie: BogieOverride = { instances: [], pivot: [0, 0, 0] };
      return { ...draft, bogies: [...(draft.bogies ?? []), bogie] };
    });
  }

  removeBogie(bogie: number): void {
    this.edit((draft) => ({
      ...draft,
      bogies: (draft.bogies ?? []).filter((_, i) => i !== bogie),
    }));
  }

  async save(): Promise<void> {
    const source = this.selectedSource();
    const selected = this.selected;
    const baked = selected ? source?.vehicles[selected.vehicle] : undefined;
    const draft = this.draft;
    if (!source || !selected || !baked || !draft) return;
    const { issues } = effectiveVehicle(baked, draft, source.instanceBoxes, source.instanceCorners);
    if (issues.length > 0) {
      this.error = `not saved, this running gear cannot run: ${issues.join("; ")}`;
      this.publish();
      return;
    }
    await this.persist(source, selected.vehicle, draft);
  }

  async reset(): Promise<void> {
    const source = this.selectedSource();
    const selected = this.selected;
    if (!source || !selected) return;
    await this.persist(source, selected.vehicle, null);
  }

  private async load(source: GearModelSource): Promise<void> {
    const override = await this.store.load(source.sha256);
    if (override) this.stored.set(source.sha256, inVehicleFrame(override, source.vehicles));
    this.loaded.add(source.sha256);
  }

  private async loadedForWrite(source: GearModelSource, refusal: string): Promise<boolean> {
    if (this.loaded.has(source.sha256)) return true;
    try {
      await this.load(source);
    } catch (e) {
      this.error = `${refusal}, any running gear already saved for ${source.name} could not be read and would be lost: ${String(e)}`;
      return false;
    }
    if (this.models.every((model) => this.loaded.has(model.sha256))) this.storeProblem = null;
    return true;
  }

  private otherVehicles(sha256: string, vehicle: number): ReadonlyArray<VehicleOverride> {
    return (this.stored.get(sha256)?.vehicles ?? []).filter((v) => v.vehicle !== vehicle);
  }

  private async write(
    source: GearModelSource,
    vehicles: ReadonlyArray<VehicleOverride>,
  ): Promise<void> {
    if (vehicles.length === 0) {
      await this.store.remove(source.sha256);
      this.stored.delete(source.sha256);
    } else {
      const override: RunningGearOverride = {
        version: RUNNING_GEAR_OVERRIDE_VERSION,
        modelSha256: source.sha256,
        model: source.name,
        vehicles: vehicles.toSorted((a, b) => a.vehicle - b.vehicle),
      };
      await this.store.save(override);
      this.stored.set(source.sha256, override);
    }
  }

  private showStored(
    source: GearModelSource,
    vehicle: number,
    replaced: VehicleOverride | null,
  ): void {
    if (this.selected?.model !== source.name || this.selected.vehicle !== vehicle) return;
    if (this.dirty && this.draft !== replaced) return;
    this.draft = this.storedVehicle(source.sha256, vehicle) ?? null;
    this.dirty = false;
  }

  private savedResult(
    sha256: string,
    baked: PartVehicle,
    vehicle: number,
  ): EffectiveVehicle | null {
    const saved = this.storedVehicle(sha256, vehicle);
    if (!saved) return null;
    const source = this.sourceBySha(sha256);
    return effectiveVehicle(baked, saved, source.instanceBoxes, source.instanceCorners);
  }

  private async persist(
    source: GearModelSource,
    vehicle: number,
    draft: VehicleOverride | null,
  ): Promise<void> {
    const replaced = this.draft;
    this.busy = true;
    this.error = null;
    this.publish();
    try {
      if (await this.loadedForWrite(source, draft ? "not saved" : "not reset")) {
        const others = this.otherVehicles(source.sha256, vehicle);
        await this.write(source, draft ? [...others, draft] : others);
        this.showStored(source, vehicle, replaced);
      }
    } catch (e) {
      this.error = String(e);
    } finally {
      this.busy = false;
      this.publish();
    }
  }

  private sourceBySha(sha256: string): GearModelSource {
    const source = this.models.find((m) => m.sha256 === sha256);
    if (!source) throw new Error(`no model with sha256 ${sha256} is loaded`);
    return source;
  }

  private source(model: string): GearModelSource | undefined {
    return this.models.find((m) => m.name === model);
  }

  private selectedSource(): GearModelSource | undefined {
    return this.selected ? this.source(this.selected.model) : undefined;
  }

  private storedVehicle(sha256: string, vehicle: number): VehicleOverride | undefined {
    return this.stored.get(sha256)?.vehicles.find((v) => v.vehicle === vehicle);
  }

  private edit(change: (draft: VehicleOverride, vehicle: PartVehicle) => VehicleOverride): void {
    const source = this.selectedSource();
    const selected = this.selected;
    const vehicle = selected ? source?.vehicles[selected.vehicle] : undefined;
    if (!vehicle || !selected) return;
    const draft: VehicleOverride = this.draft ?? {
      vehicle: selected.vehicle,
      bogies: detectedBogies(vehicle),
      couplers: [],
    };
    this.draft = change({ ...draft, bogies: draft.bogies ?? detectedBogies(vehicle) }, vehicle);
    this.dirty = true;
    this.publish();
  }

  private publish(): void {
    this.current = {
      models: this.models.map((m) => ({
        name: m.name,
        sha256: m.sha256,
        vehicles: m.vehicles.length,
        sources: m.vehicles.map((_, v) => this.gearSource(m.name, v)),
      })),
      selected: this.selected,
      view: this.view(),
      dirty: this.dirty,
      busy: this.busy,
      error: this.error,
      storeProblem: this.storeProblem,
    };
    for (const listener of this.listeners) listener();
  }

  private view(): GearView | null {
    const source = this.selectedSource();
    const selected = this.selected;
    const detected = selected ? source?.vehicles[selected.vehicle] : undefined;
    if (!source || !selected || !detected) return null;
    const result = effectiveVehicle(
      detected,
      this.draft ?? undefined,
      source.instanceBoxes,
      source.instanceCorners,
    );
    const saved = this.savedResult(source.sha256, detected, selected.vehicle);
    const shown = result.vehicle;
    const local = (p: Vec3): Vec3 => (shown ? toDetected(detected, toModelFrame(shown, p)) : p);
    const draftBogies = this.draft?.bogies ?? detectedBogies(detected);
    const owner = new Map<number, number>();
    draftBogies.forEach((bogie, b) => {
      for (const instance of bogie.instances) owner.set(instance, b);
    });
    const wheelsets = new Set(detected.wheelsets.map((w) => w.instance));
    const couplerInstances = new Set(
      [detected.frontCoupler, detected.rearCoupler].flatMap((c) => (c ? [c.instance] : [])),
    );
    const members = [...detected.body, ...detected.bogies.flatMap((b) => [...b.instances])];
    const boxes = members.map((instance) =>
      this.box(source, detected, instance, owner, wheelsets, couplerInstances),
    );
    const draftFaces = new Map((this.draft?.couplers ?? []).map((c) => [c.instance, c.face]));
    const ends: ReadonlyArray<readonly [CouplerEnd, PartVehicle["frontCoupler"]]> = [
      ["front", detected.frontCoupler],
      ["rear", detected.rearCoupler],
    ];
    const couplers: GearCoupler[] = ends.flatMap(([end, c]) => {
      if (!c) return [];
      return [
        {
          end,
          instance: c.instance,
          face: draftFaces.get(c.instance) ?? c.face,
          bogie: owner.get(c.instance) ?? null,
          obsoleteSources: c.obsoleteSources,
        },
      ];
    });
    const axles = shown
      ? [...shown.bogies.flatMap((bogie) => bogie.axles), ...shown.fixedAxles].map(local)
      : detected.wheelsets.map((w) => w.centre);
    let spec: VehicleSpec | null = null;
    const issues = [...result.issues];
    if (result.vehicle) {
      try {
        spec = vehicleSpec(result.vehicle, false);
      } catch (e) {
        issues.push(String(e));
      }
    }
    return {
      model: source.name,
      sha256: source.sha256,
      vehicle: selected.vehicle,
      source: this.draft ? "override" : "detected",
      savedOverrideRefused: saved && !saved.vehicle ? saved.issues : null,
      boxes,
      pivots: draftBogies.map((bogie) => bogie.pivot),
      axles,
      couplers,
      obsoleteMagnets: source.obsoleteMagnets[selected.vehicle] ?? [],
      spec,
      detectedSpec: vehicleSpec(detected, false),
      issues,
    };
  }

  private box(
    source: GearModelSource,
    detected: PartVehicle,
    instance: number,
    owner: ReadonlyMap<number, number>,
    wheelsets: ReadonlySet<number>,
    couplers: ReadonlySet<number>,
  ): GearBox {
    const b = source.instanceBoxes;
    const o = instance * BOX_FLOATS;
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minZ = Number.POSITIVE_INFINITY;
    let maxZ = Number.NEGATIVE_INFINITY;
    for (const x of [b[o] ?? 0, b[o + 3] ?? 0]) {
      for (const z of [b[o + 2] ?? 0, b[o + 5] ?? 0]) {
        const p = toDetected(detected, [x, 0, z]);
        minX = Math.min(minX, p[0]);
        maxX = Math.max(maxX, p[0]);
        minZ = Math.min(minZ, p[2]);
        maxZ = Math.max(maxZ, p[2]);
      }
    }
    return {
      instance,
      minX,
      maxX,
      minY: b[o + 1] ?? 0,
      maxY: b[o + 4] ?? 0,
      minZ,
      maxZ,
      bogie: owner.get(instance) ?? null,
      wheelset: wheelsets.has(instance),
      coupler: couplers.has(instance),
    };
  }
}
