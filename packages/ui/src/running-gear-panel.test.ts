import type { GearSnapshot, GearView, IRunningGear } from "@brr/client";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { RunningGearPanel } from "./running-gear-panel.tsx";

afterEach(cleanup);

const LOG_TRAIN_SHA256 = "0de2f2be42c8df2921acab04c2646cd2b6f69858669c7bbdd50215da1edd896e";
const MAGNET_FILES = [
  "parts/73092.dat",
  "parts/2959c01.dat",
  "parts/4106.dat",
  "parts/2959.dat",
  "parts/70023.dat",
];
const SPEC = { lengthLdu: 630, frontBogieLdu: 175, rearBogieLdu: 455 };

function view(obsoleteMagnets: ReadonlyArray<string>): GearView {
  return {
    model: "my-log-train.ldr",
    sha256: LOG_TRAIN_SHA256,
    vehicle: 0,
    source: "detected",
    savedOverrideRefused: null,
    boxes: [
      {
        instance: 5,
        minX: -315,
        maxX: 315,
        minY: 0,
        maxY: 40,
        minZ: -60,
        maxZ: 60,
        bogie: null,
        wheelset: false,
        coupler: true,
      },
    ],
    pivots: [],
    axles: [],
    couplers: [
      { end: "front", instance: 5, face: [315, 8, 0], bogie: null, obsoleteSources: MAGNET_FILES },
      { end: "rear", instance: 9, face: [-315, 8, 0], bogie: 0, obsoleteSources: MAGNET_FILES },
    ],
    obsoleteMagnets,
    spec: SPEC,
    detectedSpec: SPEC,
    issues: [],
  };
}

function panel(shown: GearView, dirty = false, edits: Partial<IRunningGear> = {}) {
  const snapshot: GearSnapshot = {
    models: [{ label: shown.model, sha256: shown.sha256, vehicles: 1, sources: ["detected"] }],
    selected: { sha256: shown.sha256, vehicle: 0 },
    view: shown,
    dirty,
    busy: false,
    error: null,
    storeProblem: null,
  };
  const gear: IRunningGear = {
    subscribe: () => () => {},
    snapshot: () => snapshot,
    setModels: async () => {},
    effectiveVehicles: () => [],
    select: () => {},
    assignPart: () => {},
    setPivot: () => {},
    setCouplerFace: () => {},
    addBogie: () => {},
    removeBogie: () => {},
    save: async () => {},
    reset: async () => {},
    ...edits,
  };
  return createElement(RunningGearPanel, { gear });
}

function showPanel(shown: GearView, dirty = false) {
  return render(panel(shown, dirty)).container;
}

function panelText(shown: GearView): string {
  return showPanel(shown).textContent ?? "";
}

it("gives lengths in studs, names couplings by end, and shows no hash, part index or magnet file", () => {
  const text = panelText(view(["73092"]));

  expect(text).toContain("31.5 studs long, guides at 8.75 and 22.75 studs");
  expect(text).toContain("Front coupling face (body)");
  expect(text).toContain("Rear coupling face (bogie 1)");
  expect(text).toContain("Obsolete magnets: 73092");
  expect(text).not.toContain(LOG_TRAIN_SHA256.slice(0, 10));
  expect(text).not.toMatch(/\bpart \d/u);
  expect(text).not.toContain("parts/");
});

it("leaves out the obsolete magnets line when the vehicle places none, whatever its couplers are drawn from", () => {
  expect(panelText(view([]))).not.toContain("Obsolete magnets");
});

function resetDisabled(dirty: boolean): boolean {
  showPanel(view([]), dirty);
  const disabled = screen
    .getByRole("button", { name: "Reset to detected" })
    .hasAttribute("disabled");
  cleanup();
  return disabled;
}

it("offers Reset to detected for an unsaved edit of a vehicle with no saved override, and not once nothing differs from detected", () => {
  expect({ edited: resetDisabled(true), untouched: resetDisabled(false) }).toEqual({
    edited: false,
    untouched: true,
  });
});

it("puts back the pivot a field showed when its number is deleted a digit at a time and the field is left empty", () => {
  let pivotX = -156;
  const shown = (): GearView => ({ ...view([]), pivots: [[pivotX, 8, 0]] });
  const setPivot = (_: number, x: number) => {
    pivotX = x;
  };
  const { rerender } = render(panel(shown(), true, { setPivot }));
  const field = screen.getAllByRole("spinbutton")[0];
  if (!field) throw new Error("the pivot has no field");
  fireEvent.focus(field);
  for (const text of ["-15", "-1", ""]) {
    fireEvent.change(field, { target: { value: text } });
    rerender(panel(shown(), true, { setPivot }));
  }
  fireEvent.blur(field);

  expect(pivotX).toBe(-156);
});
