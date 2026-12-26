import {
  ASSET_FETCHER,
  catalogModule,
  PART_BUNDLE_LOADER,
  BUNDLE_BASE_URL,
  BUNDLE_MANIFEST_FILE,
  DEFAULT_BUNDLE_MANIFEST_FILE,
  type PartVehicle,
  type IAssetFetcher,
} from "@brr/catalog";
import { IDBFactory } from "fake-indexeddb";
import { Container } from "inversify";
import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";
import { vehicleSpec } from "../sim/consist.ts";
import {
  detectedBogies,
  effectiveVehicle,
  parseRunningGearOverride,
  toModelFrame,
  vehicleInstances,
} from "./override.ts";
import {
  RUNNING_GEAR_OVERRIDE_VERSION,
  type BogieOverride,
  type RunningGearOverride,
  type Vec3,
} from "@brr/schema/bundle";
import { IndexedDbRunningGearOverrideStore } from "./override-store.ts";
import {
  CORNER_FLOATS,
  instanceBoxes,
  instanceCorners,
  studPrimitiveBoxes,
} from "./instance-boxes.ts";
import { obsoleteMagnets } from "./obsolete-magnets.ts";
import { exactLduText, RunningGearEditor, type GearModelSource } from "./running-gear-editor.ts";
import { MemoryOverrideStore } from "./memory-override-store.test-support.ts";
import { fixtureBundleLoader } from "../edit/fixture-model.test-support.ts";

const bundleRoot = new URL("../../../../tools/asset-pipeline/dist/bundle/", import.meta.url);
const BAKED_GEAR_TIMEOUT_MS = 60_000;
const PIVOT_SIDESTEP_LDU = 4;

class BundleDirectoryFetcher implements IAssetFetcher {
  async bytes(path: string): Promise<ArrayBuffer> {
    const buffer = await readFile(new URL(path, bundleRoot));
    return buffer.buffer.slice(buffer.byteOffset, buffer.byteOffset + buffer.byteLength);
  }
  async text(path: string): Promise<string> {
    return readFile(new URL(path, bundleRoot), "utf8");
  }
}

function bundleLoader() {
  const container = new Container();
  container.load(catalogModule);
  container.bind(BUNDLE_BASE_URL).toConstantValue("unused/");
  container.bind(BUNDLE_MANIFEST_FILE).toConstantValue(DEFAULT_BUNDLE_MANIFEST_FILE);
  container.bind(ASSET_FETCHER).toConstantValue(new BundleDirectoryFetcher());
  return container.get(PART_BUNDLE_LOADER);
}

async function gearSource(name: string, loader = bundleLoader()): Promise<GearModelSource> {
  const loaded = await loader.loadModel("standard", name);
  const studBoxes = studPrimitiveBoxes(await loader.loadStudPrimitives("standard"));
  return {
    name,
    label: name,
    sha256: loaded.entry.sha256,
    vehicles: loaded.model.vehicles,
    instanceBoxes: instanceBoxes(loaded.model, loaded.bundle),
    instanceCorners: instanceCorners(loaded.model, loaded.bundle, studBoxes),
    obsoleteMagnets: obsoleteMagnets(loaded.model, loaded.bundle),
  };
}

async function gp38(): Promise<{
  vehicle: PartVehicle;
  sha256: string;
  boxes: Float64Array;
  corners: Float64Array;
}> {
  const source = await gearSource("10133-1");
  const vehicle = source.vehicles[0];
  if (!vehicle) throw new Error("10133-1 has no vehicle");
  return {
    vehicle,
    sha256: source.sha256,
    boxes: source.instanceBoxes,
    corners: source.instanceCorners,
  };
}

function extentAlong(
  vehicle: PartVehicle,
  corners: Float64Array,
  members: ReadonlyArray<number>,
): readonly [number, number] {
  const cos = Math.cos(vehicle.yaw);
  const sin = Math.sin(vehicle.yaw);
  const along = members.flatMap((instance) =>
    Array.from({ length: CORNER_FLOATS / 3 }, (_, corner) => {
      const at = instance * CORNER_FLOATS + corner * 3;
      const x = (corners[at] ?? 0) - vehicle.origin[0];
      const z = (corners[at + 2] ?? 0) - vehicle.origin[1];
      return x * cos + z * sin;
    }),
  );
  return [Math.max(...along), Math.min(...along)];
}

function frontFace(vehicle: PartVehicle): { instance: number; x: number; z: number } {
  const coupler = vehicle.frontCoupler;
  if (!coupler) throw new Error("the vehicle has a front coupler");
  return { instance: coupler.instance, x: coupler.face[0], z: coupler.face[2] };
}

function shownFaceX(editor: RunningGearEditor, instance: number): number | undefined {
  return editor.snapshot().view?.couplers.find((c) => c.instance === instance)?.face[0];
}

class FailingReadStore extends MemoryOverrideStore {
  failingReads = 0;

  override async load(modelSha256: string): Promise<RunningGearOverride | null> {
    if (this.failingReads === 0) return super.load(modelSha256);
    this.failingReads--;
    throw new Error("the read failed");
  }
}

async function firstVehicleSaved(source: GearModelSource, store: MemoryOverrideStore) {
  const [vehicle] = source.vehicles;
  if (!vehicle) throw new Error(`${source.name} has no vehicle`);
  const front = frontFace(vehicle);
  const editor = new RunningGearEditor(store);
  await editor.setModels([source]);
  editor.select(source.sha256, 0);
  editor.setCouplerFace(front.instance, front.x - 0.5, front.z);
  await editor.save();
  const saved = store.records.get(source.sha256);
  if (!saved) throw new Error(`${source.name}'s first vehicle was not saved`);
  return structuredClone(saved);
}

function outsideBox(instance: number): RegExp {
  return new RegExp(
    `^the coupling face of part ${instance} lies [\\d.]+ LDU outside that part's box$`,
  );
}

function lengths(vehicles: ReadonlyArray<PartVehicle>): ReadonlyArray<number> {
  return vehicles.map((vehicle) => vehicleSpec(vehicle, false).lengthLdu);
}

function typed(value: number): number {
  return Number(exactLduText(value));
}

async function turnedFrame(source: GearModelSource) {
  const vehicle = source.vehicles[0];
  if (!vehicle) throw new Error(`${source.name} has no vehicle`);
  const [front, rear] = detectedBogies(vehicle);
  if (!front || !rear) throw new Error(`${source.name} rides on two bogies`);
  const turned = [
    { ...front, pivot: [front.pivot[0], front.pivot[1], front.pivot[2] + PIVOT_SIDESTEP_LDU] },
    rear,
  ] satisfies ReadonlyArray<BogieOverride>;
  const override = { vehicle: 0, bogies: turned };
  const { instanceBoxes: boxes, instanceCorners: corners } = source;
  const result = effectiveVehicle(vehicle, override, boxes, corners);
  const plain = effectiveVehicle({ ...vehicle, frontCoupler: null }, override, boxes, corners);
  const effective = result.vehicle;
  const spaced = plain.vehicle;
  if (!effective || !spaced)
    throw new Error(`the override was refused: ${result.issues.join("; ")}`);
  const [trueFront, trueRear] = extentAlong(effective, corners, vehicleInstances(vehicle));
  return {
    turned: effective.yaw !== vehicle.yaw,
    ends: effective.ends,
    trueEnds: [trueFront, trueRear],
    lengthGain: trueFront - trueRear - (vehicle.ends[0] - vehicle.ends[1]),
    plainNosedLength: vehicleSpec(spaced, false).lengthLdu,
    trueLength: trueFront - (spaced.rearCoupler?.face[0] ?? Number.NaN),
  };
}

describe("Running gear overrides that turn a vehicle's frame", () => {
  it.each([
    ["10133-1", () => gearSource("10133-1")],
    ["a user's own flatbed wagon", () => gearSource("my-flatbed-wagon", fixtureBundleLoader())],
  ])(
    "measures the length of %s from every corner of its parts when an override turns its frame, and spaces it by that length with a plain nose",
    async (_, load) => {
      const measured = await turnedFrame(await load());

      expect(measured.turned).toBe(true);
      expect(measured.ends[0]).toBeCloseTo(measured.trueEnds[0] ?? Number.NaN, 9);
      expect(measured.ends[1]).toBeCloseTo(measured.trueEnds[1] ?? Number.NaN, 9);
      expect(measured.lengthGain).toBeGreaterThan(0);
      expect(measured.plainNosedLength).toBeCloseTo(measured.trueLength, 9);
    },
  );
});

describe("Running gear overrides on 10133-1", () => {
  it("moves a bogie-mounted coupling to the body, and a coupling face, as the override says", async () => {
    const { vehicle, sha256, boxes, corners } = await gp38();
    const front = vehicle.frontCoupler;
    if (!front || front.bogie === null)
      throw new Error("10133-1's front coupler hangs from a bogie");
    const bogies = detectedBogies(vehicle).map((bogie, b) =>
      b === front.bogie
        ? { ...bogie, instances: bogie.instances.filter((i) => i !== front.instance) }
        : bogie,
    );
    const movedFace: Vec3 = [front.face[0] - 0.75, front.face[1], front.face[2]];
    const override: RunningGearOverride = {
      version: RUNNING_GEAR_OVERRIDE_VERSION,
      modelSha256: sha256,
      model: "10133-1",
      vehicles: [{ vehicle: 0, bogies, couplers: [{ instance: front.instance, face: movedFace }] }],
    };
    const restored = parseRunningGearOverride(JSON.parse(JSON.stringify(override)));
    expect(restored).toEqual(override);
    const result = effectiveVehicle(vehicle, restored?.vehicles[0], boxes, corners);
    expect(result.issues).toEqual([]);
    const effective = result.vehicle;
    if (!effective) throw new Error("override was rejected");
    expect(effective.frontCoupler?.bogie).toBeNull();
    expect(effective.body).toContain(front.instance);
    const before = vehicleSpec(vehicle, false);
    const after = vehicleSpec(effective, false);
    expect(after.lengthLdu - before.lengthLdu).toBeCloseTo(-0.75, 9);
    expect(after.frontBogieLdu - before.frontBogieLdu).toBeCloseTo(-0.75, 9);
    expect(after.rearBogieLdu - before.rearBogieLdu).toBeCloseTo(-0.75, 9);
  });

  it("refuses running gear that can't run and says why, instead of guessing", async () => {
    const { vehicle, sha256, boxes, corners } = await gp38();
    const [first, second] = detectedBogies(vehicle);
    if (!first || !second) throw new Error("10133-1 has two bogies");
    const front = frontFace(vehicle);
    const rear = vehicle.rearCoupler;
    if (!rear) throw new Error("10133-1 has a rear coupler");
    const pivotAt = (x: number): Vec3 => [x, first.pivot[1], 0];
    const faceAt = (instance: number, x: number) => ({
      instance,
      face: [x, 0, front.z] satisfies Vec3,
    });
    const refusals: ReadonlyArray<
      readonly [string, Parameters<typeof effectiveVehicle>[1], ReadonlyArray<RegExp>]
    > = [
      [
        "a bogie without wheels",
        { vehicle: 0, bogies: [first, { ...second, instances: [] }] },
        [/^bogie 2 carries no wheelset$/],
      ],
      [
        "a part in two bogies",
        {
          vehicle: 0,
          bogies: [first, { ...second, instances: [...second.instances, first.instances[0] ?? 0] }],
        },
        [/is in two bogies/],
      ],
      [
        "a coupling face inboard of its bogie pivot",
        { vehicle: 0, couplers: [faceAt(front.instance, 10)] },
        [outsideBox(front.instance)],
      ],
      [
        "both faces pushed out to 1500 LDU, where a reverse used to throw",
        { vehicle: 0, couplers: [faceAt(front.instance, 1500), faceAt(rear.instance, -1500)] },
        [outsideBox(front.instance), outsideBox(rear.instance)],
      ],
      [
        "a face at 20000 LDU, which used to stop the run from loading",
        { vehicle: 0, couplers: [faceAt(front.instance, 20000)] },
        [outsideBox(front.instance)],
      ],
      [
        "a pivot far outside the vehicle",
        { vehicle: 0, bogies: [{ ...first, pivot: pivotAt(5000) }, second] },
        [/^bogie 1's pivot lies [\d.]+ LDU outside the footprint of its parts$/],
      ],
      [
        "every wheel gathered into one bogie",
        {
          vehicle: 0,
          bogies: [{ ...first, instances: [...first.instances, ...second.instances] }],
        },
        [/it has 1 bogie and 0 fixed axles$/],
      ],
    ];
    for (const [, override, reasons] of refusals) {
      const result = effectiveVehicle(vehicle, override, boxes, corners);
      expect(result.vehicle).toBeNull();
      expect(result.issues).toHaveLength(reasons.length);
      reasons.forEach((reason, i) => expect(result.issues[i]).toMatch(reason));
    }
    expect(
      parseRunningGearOverride({ version: 3, modelSha256: sha256, model: "x", vehicles: [] }),
    ).toBeNull();
  });

  it(
    "accepts every baked vehicle's own detected gear restated as an override",
    async () => {
      const loader = bundleLoader();
      const manifest = await loader.loadManifest("standard");
      let checked = 0;
      for (const { name } of manifest.models) {
        const source = await gearSource(name);
        source.vehicles.forEach((vehicle, v) => {
          checked++;
          const couplers = [vehicle.frontCoupler, vehicle.rearCoupler].flatMap((c) =>
            c ? [{ instance: c.instance, face: c.face }] : [],
          );
          const result = effectiveVehicle(
            vehicle,
            { vehicle: v, bogies: detectedBogies(vehicle), couplers },
            source.instanceBoxes,
            source.instanceCorners,
          );
          expect({ name, v, issues: result.issues }).toEqual({ name, v, issues: [] });
        });
      }
      expect(checked).toBeGreaterThanOrEqual(10);
    },
    BAKED_GEAR_TIMEOUT_MS,
  );
});

describe("Running gear editor", () => {
  it("names the obsolete magnets a vehicle places itself, not the files they're drawn from, and tells its front coupling from its rear", async () => {
    const loaded = await bundleLoader().loadModel("standard", "10133-1");
    const editor = new RunningGearEditor(new MemoryOverrideStore());
    const source = await gearSource("10133-1");
    await editor.setModels([source]);
    editor.select(source.sha256, 0);
    const view = editor.snapshot().view;
    const withoutObsoleteParts = {
      parts: loaded.bundle.parts.map((part) =>
        part.id === "ldraw:73092" ? { ...part, id: "ldraw:2920" } : part,
      ),
    };

    expect({
      magnets: view?.obsoleteMagnets,
      ends: view?.couplers.map((coupler) => coupler.end),
      sources: view?.couplers.map((coupler) => coupler.obsoleteSources.length),
    }).toEqual({ magnets: ["73092"], ends: ["front", "rear"], sources: [5, 5] });
    expect(obsoleteMagnets(loaded.model, withoutObsoleteParts)).toEqual([[]]);
  });

  it("refuses to save gear the sim would refuse, and reports a refused saved override instead of hiding it", async () => {
    const source = await gearSource("10133-1");
    const vehicle = source.vehicles[0];
    if (!vehicle) throw new Error("10133-1 has no vehicle");
    const front = frontFace(vehicle);
    const store = new MemoryOverrideStore();
    const editor = new RunningGearEditor(store);
    await editor.setModels([source]);
    editor.select(source.sha256, 0);
    editor.setCouplerFace(front.instance, 10, front.z);
    await editor.save();
    expect(store.records.size).toBe(0);
    expect(editor.snapshot().error).toMatch(/^not saved, this running gear cannot run: /);

    const inboard: Vec3 = [10, 0, front.z];
    await store.save({
      version: RUNNING_GEAR_OVERRIDE_VERSION,
      modelSha256: source.sha256,
      model: "10133-1",
      vehicles: [{ vehicle: 0, couplers: [{ instance: front.instance, face: inboard }] }],
    });
    const reloaded = new RunningGearEditor(store);
    await reloaded.setModels([source]);
    expect(reloaded.effectiveVehicles(source)).toEqual([vehicle]);
    expect(reloaded.snapshot().models[0]?.sources).toEqual(["override refused"]);
    reloaded.select(source.sha256, 0);
    expect(reloaded.snapshot().view?.savedOverrideRefused?.[0]).toMatch(
      /^the coupling face of part \d+ lies [\d.]+ LDU outside that part's box$/,
    );
  });

  it(
    "accepts every pivot and coupling face typed back exactly as the panel shows it",
    async () => {
      const manifest = await bundleLoader().loadManifest("standard");
      let retyped = 0;
      for (const { name } of manifest.models) {
        const source = await gearSource(name);
        if (source.vehicles.length === 0) continue;
        const store = new MemoryOverrideStore();
        const editor = new RunningGearEditor(store);
        await editor.setModels([source]);
        for (let v = 0; v < source.vehicles.length; v++) {
          editor.select(source.sha256, v);
          const shown = editor.snapshot().view;
          if (!shown) throw new Error(`${name} vehicle ${v} has no view`);
          shown.pivots.forEach((pivot, b) => editor.setPivot(b, typed(pivot[0]), typed(pivot[2])));
          for (const coupler of shown.couplers) {
            editor.setCouplerFace(coupler.instance, typed(coupler.face[0]), typed(coupler.face[2]));
            retyped++;
          }
          const after = editor.snapshot().view;
          expect({ name, v, issues: after?.issues }).toEqual({ name, v, issues: [] });
          expect(after?.couplers.map((c) => c.face)).toEqual(shown.couplers.map((c) => c.face));
          expect(after?.pivots).toEqual(shown.pivots);
          await editor.save();
          expect(editor.snapshot().error).toBeNull();
        }
      }
      expect(retyped).toBeGreaterThanOrEqual(10);
    },
    BAKED_GEAR_TIMEOUT_MS,
  );

  it("reads a version 1 record saved in the model frame as the same gear in the vehicle frame", async () => {
    const source = await gearSource("10133-1");
    const vehicle = source.vehicles[0];
    if (!vehicle) throw new Error("10133-1 has no vehicle");
    const front = frontFace(vehicle);
    const moved: Vec3 = [front.x - 0.5, vehicle.frontCoupler?.face[1] ?? 0, front.z];
    const store = new MemoryOverrideStore();
    await store.save({
      version: 1,
      modelSha256: source.sha256,
      model: "10133-1",
      vehicles: [
        {
          vehicle: 0,
          couplers: [{ instance: front.instance, face: toModelFrame(vehicle, moved) }],
        },
      ],
    });
    const editor = new RunningGearEditor(store);
    await editor.setModels([source]);
    expect(editor.snapshot().models[0]?.sources).toEqual(["override"]);
    editor.select(source.sha256, 0);
    const face = editor.snapshot().view?.couplers.find((c) => c.instance === front.instance)?.face;
    moved.forEach((value, axis) => expect(face?.[axis]).toBeCloseTo(value, 9));
  });

  it("moves an end body's outer coupling face on articulated stock without breaking the bogie it shares", async () => {
    const source = await gearSource("my-articulated-turntable-train", fixtureBundleLoader());
    const ends = source.vehicles.flatMap((vehicle, index) => {
      const coupler = vehicle.frontCoupler ?? vehicle.rearCoupler;
      return coupler ? [{ index, vehicle, coupler }] : [];
    });
    expect(ends).toHaveLength(2);

    for (const { index, vehicle, coupler } of ends) {
      const editor = new RunningGearEditor(new MemoryOverrideStore());
      await editor.setModels([source]);
      editor.select(source.sha256, index);
      const [x, , z] = coupler.face;
      editor.setCouplerFace(coupler.instance, x - Math.sign(x), z);
      await editor.save();

      expect(editor.snapshot().error).toBeNull();
      const edited = editor.effectiveVehicles(source)[index];
      expect(edited?.guides.map((guide) => guide.articulated)).toEqual(
        vehicle.guides.map((guide) => guide.articulated),
      );
      expect((edited?.frontCoupler ?? edited?.rearCoupler)?.face[0]).toBe(x - Math.sign(x));
    }
  });

  it("resets only the selected vehicle of a model that bakes two", async () => {
    const source = await gearSource("10205-1");
    expect(source.vehicles).toHaveLength(2);
    const store = new MemoryOverrideStore();
    const editor = new RunningGearEditor(store);
    await editor.setModels([source]);
    for (const [v, vehicle] of source.vehicles.entries()) {
      const front = frontFace(vehicle);
      editor.select(source.sha256, v);
      editor.setCouplerFace(front.instance, front.x - 0.5, front.z);
      await editor.save();
    }
    expect(editor.snapshot().models[0]?.sources).toEqual(["override", "override"]);
    editor.select(source.sha256, 1);
    await editor.reset();
    expect(store.records.get(source.sha256)?.vehicles.map((v) => v.vehicle)).toEqual([0]);
    expect(editor.snapshot().models[0]?.sources).toEqual(["override", "detected"]);
    editor.select(source.sha256, 0);
    await editor.reset();
    expect(store.records.has(source.sha256)).toBe(false);
  });

  it("keeps a coupling face moved during a save as an unsaved change, and shows what was stored when the vehicle is chosen again during one", async () => {
    const source = await gearSource("10133-1");
    const [vehicle] = source.vehicles;
    if (!vehicle) throw new Error("10133-1 has no vehicle");
    const front = frontFace(vehicle);
    const store = new MemoryOverrideStore();
    const editor = new RunningGearEditor(store);
    await editor.setModels([source]);
    editor.select(source.sha256, 0);
    const storedFaceX = () => store.records.get(source.sha256)?.vehicles[0]?.couplers?.[0]?.face[0];

    editor.setCouplerFace(front.instance, front.x - 0.5, front.z);
    const saving = editor.save();
    editor.setCouplerFace(front.instance, front.x - 1, front.z);
    await saving;
    expect(storedFaceX()).toBe(front.x - 0.5);
    expect(editor.snapshot().dirty).toBe(true);

    const savingAgain = editor.save();
    editor.select(source.sha256, 0);
    await savingAgain;
    expect(storedFaceX()).toBe(front.x - 1);
    expect(shownFaceX(editor, front.instance)).toBe(front.x - 1);
    expect(editor.snapshot().dirty).toBe(false);
  });

  it("keeps showing another vehicle's saved gear, and an edit to it, when both follow a reset still in flight", async () => {
    const source = await gearSource("10205-1");
    const editor = new RunningGearEditor(new MemoryOverrideStore());
    await editor.setModels([source]);
    const fronts = source.vehicles.map(frontFace);
    for (const [v, front] of fronts.entries()) {
      editor.select(source.sha256, v);
      editor.setCouplerFace(front.instance, front.x - 0.5, front.z);
      await editor.save();
    }
    const [first, second] = fronts;
    if (!first || !second) throw new Error("10205-1 bakes two vehicles");

    const resettingSecond = editor.reset();
    editor.select(source.sha256, 0);
    await resettingSecond;
    expect(editor.snapshot().models[0]?.sources).toEqual(["override", "detected"]);
    expect(shownFaceX(editor, first.instance)).toBe(first.x - 0.5);

    const resettingFirst = editor.reset();
    editor.select(source.sha256, 1);
    editor.setCouplerFace(second.instance, second.x - 1, second.z);
    await resettingFirst;
    expect(shownFaceX(editor, second.instance)).toBe(second.x - 1);
    expect(editor.snapshot().dirty).toBe(true);
  });

  it("has no vehicle chosen once the chosen one has left the rails, and has it and its unsaved edit again when it returns", async () => {
    const locomotive = await gearSource("10133-1");
    const flatbed = await gearSource("my-flatbed-wagon", fixtureBundleLoader());
    const editor = new RunningGearEditor(new MemoryOverrideStore());
    await editor.setModels([locomotive]);
    editor.select(locomotive.sha256, 0);
    editor.removeBogie(0);
    const edited = editor.snapshot();
    await editor.setModels([flatbed]);
    const gone = editor.snapshot();
    await editor.setModels([locomotive]);

    expect({ selected: gone.selected, view: gone.view }).toEqual({ selected: null, view: null });
    expect(editor.snapshot()).toEqual(edited);
  });

  it("moves the couplings and trucks of cars that share trucks, and keeps the shared trucks and their joints", async () => {
    const source = await gearSource("my-articulated-turntable-train", fixtureBundleLoader());
    const editor = new RunningGearEditor(new MemoryOverrideStore());
    await editor.setModels([source]);
    const issues: string[] = [];
    for (const [v, vehicle] of source.vehicles.entries()) {
      editor.select(source.sha256, v);
      vehicle.bogies.forEach(({ instances, pivot }, b) => {
        if (instances.length > 0) editor.setPivot(b, pivot[0] + 0.5, pivot[2]);
      });
      const end = vehicle.frontCoupler ?? vehicle.rearCoupler;
      if (end) {
        const inboard = end.face[0] - Math.sign(end.face[0]) / 2;
        editor.setCouplerFace(end.instance, inboard, end.face[2]);
      }
      issues.push(...(editor.snapshot().view?.issues ?? []));
      await editor.save();
    }

    expect(issues).toEqual([]);
    expect(editor.snapshot().models[0]?.sources).toEqual(["override", "override", "override"]);
    expect(lengths(source.vehicles)).toEqual([615, 600, 615]);
    expect(lengths(editor.effectiveVehicles(source))).toEqual([614.5, 600, 614.5]);
  });

  it("keeps the first vehicle's saved gear when the second is saved after a read of saved gear failed once", async () => {
    const source = await gearSource("10205-1");
    const second = source.vehicles[1];
    if (!second) throw new Error("10205-1 bakes two vehicles");
    const front = frontFace(second);
    const store = new FailingReadStore();
    const saved = await firstVehicleSaved(source, store);

    store.failingReads = 1;
    const editor = new RunningGearEditor(store);
    await editor.setModels([source]);
    expect(editor.snapshot().storeProblem).toMatch(/the read failed/);
    editor.select(source.sha256, 1);
    editor.setCouplerFace(front.instance, front.x - 0.5, front.z);
    await editor.save();

    const stored = store.records.get(source.sha256)?.vehicles;
    expect(stored?.map((v) => v.vehicle)).toEqual([0, 1]);
    expect(stored?.[0]).toEqual(saved.vehicles[0]);
    expect(editor.snapshot()).toMatchObject({ error: null, storeProblem: null, dirty: false });
    expect(editor.snapshot().models[0]?.sources).toEqual(["override", "override"]);
  });

  it("refuses to save or reset a vehicle while its model's saved gear still can't be read, and leaves that gear as it was", async () => {
    const source = await gearSource("10205-1");
    const second = source.vehicles[1];
    if (!second) throw new Error("10205-1 bakes two vehicles");
    const front = frontFace(second);
    const store = new FailingReadStore();
    const saved = await firstVehicleSaved(source, store);

    store.failingReads = Number.POSITIVE_INFINITY;
    const editor = new RunningGearEditor(store);
    await editor.setModels([source]);
    editor.select(source.sha256, 1);
    editor.setCouplerFace(front.instance, front.x - 0.5, front.z);
    await editor.save();
    expect(store.records.get(source.sha256)).toEqual(saved);
    expect(editor.snapshot().error).toMatch(/^not saved, .*the read failed$/);
    expect(editor.snapshot().dirty).toBe(true);

    await editor.reset();
    expect(store.records.get(source.sha256)).toEqual(saved);
    expect(editor.snapshot().error).toMatch(/^not reset, .*the read failed$/);
    expect(editor.snapshot().dirty).toBe(true);
  });

  it("runs the detected gear and says so when IndexedDB is missing", async () => {
    expect(globalThis.indexedDB).toBeUndefined();
    const source = await gearSource("10133-1");
    const editor = new RunningGearEditor(new IndexedDbRunningGearOverrideStore());
    await editor.setModels([source]);
    expect(editor.effectiveVehicles(source)).toEqual(source.vehicles);
    expect(editor.snapshot().storeProblem).toMatch(/this browser has no IndexedDB/);
  });
});

describe("The saved running gear database", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("is let go by a tab that has read it when a newer version of the editor updates it in another tab, rather than blocking that update", async () => {
    const origin = new IDBFactory();
    vi.stubGlobal("indexedDB", origin);
    await new IndexedDbRunningGearOverrideStore().all();
    const [stored] = await origin.databases();

    const update = await new Promise<"updated" | "blocked">((resolve, reject) => {
      const newerTab = origin.open(stored?.name ?? "", (stored?.version ?? 0) + 1);
      newerTab.addEventListener("blocked", () => resolve("blocked"));
      newerTab.addEventListener("success", () => {
        newerTab.result.close();
        resolve("updated");
      });
      newerTab.addEventListener("error", () => reject(newerTab.error));
    });

    expect(update).toBe("updated");
  });
});
