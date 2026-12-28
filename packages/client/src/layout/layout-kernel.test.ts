import {
  FOOTPRINT_SEGMENT_FLOATS,
  FootprintColumns,
  VersionChanges,
  LAYOUT_IMPORTS,
  LAYOUT_PROTOCOL,
  LayoutKernel,
  SnapShapes,
} from "@brr/domain";
import { engineModuleBytes } from "@brr/test-fixtures/engine-module-bytes";
import { Container } from "inversify";
import { describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import { EngineModuleUnreachable, type EngineModuleSources } from "../engine/engine-modules.ts";
import { ENGINE_MODULES, LAYOUT_MODULE, LAYOUT_WORKER } from "../tokens.ts";
import { layoutExportsOf, layoutKernelOf, loopbackLayout } from "./layout-module.test-support.ts";

const NO_SUCH_SOLVER = 99;
const SPARSE_PART = 3;
const TWO_CONNECTORS = 2;
const ORIGIN_INTS = 3;
const ALL_VOTES = 0;
const ORIGIN = { x: 0, z: 0, yPlates: 0, rot: 0 };
const REST_PART = 5;
const PAST_REACH_LDU = 2 ** 30;
const ONE_PLATE_TOP_AND_BLOCK = Uint32Array.of(0, 0, 128, 0, 0, 0, 0, 320, 320, 0, 128);
const NO_FACES = { count: 0, shape: [], gender: [], origin: [], axis: [] };
const ROUND = 0;
const PIN_RADIUS_LDU = 6;
const PIN_LENGTH_LDU = 20;

function oneRoundShape(): SnapShapes {
  const shapes = new SnapShapes();
  shapes.intern(0, false, [ROUND], [PIN_RADIUS_LDU], [PIN_LENGTH_LDU]);
  return shapes;
}

function twoConnectorsStarting(starts: readonly number[]) {
  return {
    count: TWO_CONNECTORS,
    origin: new Int32Array(TWO_CONNECTORS * ORIGIN_INTS),
    axis: new Int8Array(TWO_CONNECTORS),
    gender: new Uint8Array(TWO_CONNECTORS),
    source: new Uint8Array(TWO_CONNECTORS),
    status: new Uint8Array(TWO_CONNECTORS),
    instance: new Uint32Array(TWO_CONNECTORS),
    shape: new Uint16Array(TWO_CONNECTORS),
    instanceStart: Int32Array.from(starts),
    transient: false,
  };
}

async function kernel() {
  return layoutKernelOf(new WebAssembly.Module(await engineModuleBytes("layout")));
}

function installer(engine?: EngineModuleSources) {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startLayoutWorker: loopbackLayout().start,
      ...(engine ? { engine } : {}),
    }),
  );
  return container.get(LAYOUT_MODULE);
}

describe("the brick-layout module through its driver", () => {
  it("lists the plugins the module registers", async () => {
    const layout = await kernel();
    expect(layout.plugins).toEqual([
      { id: "pins", format: 1 },
      { id: "roads", format: 1 },
      { id: "track", format: 1 },
    ]);
  });

  it("refuses a part key past 2^53 - 1 before the module sees it", async () => {
    const layout = await kernel();
    const shapes = new SnapShapes();
    expect(() => layout.partLoad(2 ** 53, NO_FACES, shapes)).toThrow(RangeError);
    expect(() => layout.partLoad(-1, NO_FACES, shapes)).toThrow(RangeError);
    expect(() => layout.partUnload(-1)).toThrow(RangeError);
    expect(layout.partLoad(2 ** 53 - 1, NO_FACES, shapes)).toEqual({ kind: "loaded", faces: 0 });
  });

  it("names a volume world it has dropped or never made, rather than a stud lattice status", async () => {
    const layout = await kernel();
    const dropped = layout.volumesNew();
    const neverMade = dropped + 1;
    layout.volumesDrop(dropped);
    expect(() => layout.volumesClear(dropped)).toThrow(
      "the layout module has no such volume world",
    );
    expect(() => layout.volumesRemove(neverMade, 1)).toThrow(
      "the layout module has no such volume world",
    );
  });

  it("refuses a module that speaks another protocol, naming both", async () => {
    const { instance } = await WebAssembly.instantiate(
      await engineModuleBytes("layout"),
      LAYOUT_IMPORTS,
    );
    const speaksNext = {
      ...layoutExportsOf(instance),
      brr_layout_protocol: () => LAYOUT_PROTOCOL + 1,
    };
    expect(() => new LayoutKernel(speaksNext)).toThrow(
      `the layout module speaks protocol ${LAYOUT_PROTOCOL + 1}, but this app speaks protocol ${LAYOUT_PROTOCOL}`,
    );
  });

  it("refuses a connection solver it never made", async () => {
    const layout = await kernel();
    layout.solverNew(["studs", "sparse"]);

    expect(() => layout.solverVotes(NO_SUCH_SOLVER, SPARSE_PART, ORIGIN, ALL_VOTES)).toThrow(
      "the layout module has no such connection solver",
    );
  });

  it("refuses a sparse part whose instance starts don't run from 0 forwards to its connectors, naming the start, and loads it once they end at its connectors", async () => {
    const layout = await kernel();
    const solver = layout.solverNew(["sparse"]);
    layout.mirror(oneRoundShape());
    const load = (starts: readonly number[]) => () =>
      layout.solverLoad(solver, SPARSE_PART, twoConnectorsStarting(starts));

    expect(load([0, 1, 3])).toThrow("instance start 2 breaks the run");
    expect(load([0, 2, 1])).toThrow("instance start 2 breaks the run");
    expect(load([1, 2])).toThrow("instance start 0 breaks the run");
    expect(() => layout.solverVotes(solver, SPARSE_PART, ORIGIN, ALL_VOTES)).toThrow(
      "the layout module's sparse finder has no such part",
    );
    load([0, 1, 2])();
    expect(layout.solverVotes(solver, SPARSE_PART, ORIGIN, ALL_VOTES)).toBe(0);
  });

  it("refuses a rest pose past the module's reach, where a part at the origin is placed and rested on", async () => {
    const layout = await kernel();
    const index = layout.restNew();
    const far = { x: PAST_REACH_LDU, z: 0, yPlates: 1, rot: 0 };
    const refusal = "the layout module's rest faces refused a pose past their reach";
    layout.restLoad(index, REST_PART, ONE_PLATE_TOP_AND_BLOCK, 1, 1);

    expect(() => layout.restInsert(index, 1, REST_PART, far)).toThrow(refusal);
    expect(() => layout.restQuery(index, REST_PART, far, -1)).toThrow(refusal);
    layout.restInsert(index, 1, REST_PART, ORIGIN);
    expect(layout.restQuery(index, REST_PART, { ...ORIGIN, yPlates: 1 }, -1)).toBe(1);
  });

  it("hides the tops of withheld placements until the next group is withheld, without taking them out", async () => {
    const layout = await kernel();
    const index = layout.restNew();
    layout.restLoad(index, REST_PART, ONE_PLATE_TOP_AND_BLOCK, 1, 1);
    layout.restInsert(index, 1, REST_PART, ORIGIN);
    const onTop = () => layout.restQuery(index, REST_PART, { ...ORIGIN, yPlates: 1 }, -1);

    expect(onTop()).toBe(1);
    layout.restWithhold(index, Uint32Array.of(1, 7), 2);
    expect(onTop()).toBe(0);
    expect(() => layout.restInsert(index, 1, REST_PART, ORIGIN)).toThrow(
      "a placement is already in the layout module's rest faces",
    );
    layout.restWithhold(index, Uint32Array.of(7, 1), 1);
    expect(onTop()).toBe(1);
  });

  it("instantiates the module the composition root passes, and none when it passes none", async () => {
    const bytes = await engineModuleBytes("layout");
    expect(await installer({ layout: { bytes }, compiler: null, sim: null }).install()).toEqual({
      state: "loaded",
      protocol: LAYOUT_PROTOCOL,
      plugins: [
        { id: "pins", format: 1 },
        { id: "roads", format: 1 },
        { id: "track", format: 1 },
      ],
    });
    expect(await installer().install()).toEqual({ state: "absent" });
  });

  it("loads the module again on the next install after a load that couldn't reach it, and keeps it once loaded", async () => {
    const container = new Container();
    const loopback = loopbackLayout();
    let starts = 0;
    container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
    container.rebind(LAYOUT_WORKER).toConstantValue(() => {
      starts++;
      return loopback.start();
    });
    const module = new WebAssembly.Module(await engineModuleBytes("layout"));
    let loads = 0;
    container.rebind(ENGINE_MODULES).toConstantValue({
      module: async () => {
        loads++;
        if (loads === 1) {
          throw new EngineModuleUnreachable("layout", "/assets/brick-layout.wasm", "offline");
        }
        return module;
      },
      digest: async () => null,
    });
    const engine = container.get(LAYOUT_MODULE);
    const states = [];
    for (let attempt = 0; attempt < 3; attempt++) states.push((await engine.install()).state);

    expect({ states, loads, starts }).toEqual({
      states: ["unreachable", "loaded", "loaded"],
      loads: 2,
      starts: 1,
    });
  });

  it("compares a held layout with the current one, marking a turned and moved model, a removed field piece and an added model", async () => {
    const layout = await kernel();
    const side = new FootprintColumns();
    side.reset();
    side.lattice(1, 0, 0, 0, 0, -10, -20, 10, 20);
    side.field(9, [4n, 0n, 0n, 0n, 0n, 0n, 0n, 0n], 4, 0, 0, 1_000_000, [
      [
        [-60_000_000, 0],
        [60_000_000, 0],
        [60_000_000, 320_000_000],
      ],
    ]);
    layout.holdFootprints(side);
    side.reset();
    side.lattice(1, 120, 0, 0, 1, -10, -20, 10, 20);
    side.lattice(2, 0, 200, 0, 0, -10, -20, 10, 20);
    const changes = new VersionChanges();
    layout.compareFootprints(side, -4, changes);
    expect([changes.added, changes.removed, changes.moved]).toEqual([1, 1, 1]);
    const segments = Array.from({ length: changes.segmentCount }, (_, k) =>
      Array.from(
        changes.segments.slice(FOOTPRINT_SEGMENT_FLOATS * k, FOOTPRINT_SEGMENT_FLOATS * (k + 1)),
      ).map((value) => Math.round(value)),
    );
    expect(segments.filter(([kind]) => kind === 1)).toEqual([
      [1, 80, -4, -60, 80, -4, 60],
      [1, 80, -4, 60, -240, -4, 60],
      [1, -240, -4, 60, 80, -4, -60],
    ]);
    expect(segments.filter(([kind]) => kind === 2).at(-1)).toEqual([2, 0, -4, 0, 120, -4, 0]);
    side.reset();
    side.lattice(1, 120, 0, 0, 1, -10, -20, 10, 20);
    side.lattice(1, 140, 0, 0, 0, -10, -20, 10, 20);
    const twins = new VersionChanges();
    layout.compareFootprints(side, -4, twins);
    expect([twins.added, twins.removed, twins.moved]).toEqual([2, 2, 0]);
    layout.releaseFootprints();
  });
});
