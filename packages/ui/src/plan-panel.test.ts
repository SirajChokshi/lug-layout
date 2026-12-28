import {
  CHUNK_LDU,
  CONTRIBUTOR_ROSTER,
  EDITOR,
  EDITOR_CAMERA,
  lduFromMm,
  mainThreadModules,
  PLAN_SERVICE,
  PLAN_SHEET_SERVICE,
  roomOriginCentredOn,
  SHEET_SETS,
  UNDERLAY_SERVICE,
  UNCHECKED_PLAN_RULES,
  UNSTATED_OBSTACLE_KIND,
  type HeldItemView,
  type IPlanService,
  type PlanIssue,
} from "@brr/client";
import { preloadedLayoutEngine } from "@brr/client/layout-engine-testing";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { Container } from "inversify";
import { createElement, createRef, Fragment, useState, type ReactNode } from "react";
import { afterEach, expect, it, onTestFinished, vi } from "vitest";
import { keepFocusOnRemoval } from "./keep-focus.ts";
import { LayoutChecks } from "./layout-checks.tsx";
import { IssueRows, PlanPanel } from "./plan-panel.tsx";
import { PrintRequestContext } from "./print-request.ts";
import { focusedByPointer, focusLayout } from "./use-editor-input.ts";

const CHECKS_NOT_MADE = `${UNCHECKED_PLAN_RULES.length} ${UNCHECKED_PLAN_RULES.length === 1 ? "check" : "checks"} not made yet`;

afterEach(cleanup);

function field(label: string): HTMLInputElement {
  const input = screen.getByLabelText(label);
  if (!(input instanceof HTMLInputElement)) throw new Error(`${label} is not an input`);
  return input;
}

const useTestEngine = await preloadedLayoutEngine();

function clientContainer(): Container {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  useTestEngine(container);
  return container;
}

function namedField(name: string): HTMLInputElement {
  const input = document.querySelector(`input[name="${name}"]`);
  if (!(input instanceof HTMLInputElement)) throw new Error(`no field ${name}`);
  return input;
}

function openNewTableType(): void {
  const opener = screen.queryByRole("button", { name: "New table type…" });
  if (opener) fireEvent.click(opener);
}

function addTableType(values: Readonly<Record<string, string>>): void {
  openNewTableType();
  for (const [key, value] of Object.entries(values)) {
    fireEvent.change(namedField(`new-table-type-${key}`), { target: { value } });
  }
  fireEvent.submit(screen.getByRole("form", { name: "New table type" }));
}

function inGroup(group: string, role: string, name: string): boolean {
  return within(screen.getByRole("group", { name: group })).queryByRole(role, { name }) !== null;
}

function shownFields(role: string, name: string): number {
  return screen.queryAllByRole(role, { name }).length;
}

function planChecks(): HTMLElement {
  return screen.getByRole("region", { name: / checks$/u });
}

function statusOf(name: string): string | null {
  return within(screen.getByRole("region", { name: `${name} checks` })).getByRole("status")
    .textContent;
}

function verdictText(): string | null | undefined {
  return document.querySelector("[data-plan-verdict-text]")?.textContent;
}

async function focusAfterPressing(button: HTMLElement): Promise<string | null | undefined> {
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(document.activeElement).not.toBe(document.body));
  return document.activeElement?.textContent;
}

function renderPanel(
  container: Container,
  held: HeldItemView | null = null,
  readOnly = false,
): void {
  render(
    createElement(
      Fragment,
      null,
      createElement(LayoutChecks, {
        camera: container.get(EDITOR_CAMERA),
        editor: container.get(EDITOR),
        plans: container.get(PLAN_SERVICE),
        ready: true,
        readOnly,
        compact: false,
        onShowPlan: () => undefined,
      }),
      createElement(PlanPanel, {
        camera: container.get(EDITOR_CAMERA),
        editor: container.get(EDITOR),
        drawing: false,
        drawingAisles: false,
        held,
        fillGridStuds: 8,
        plans: container.get(PLAN_SERVICE),
        roster: container.get(CONTRIBUTOR_ROSTER),
        sheets: container.get(PLAN_SHEET_SERVICE),
        sheetSets: container.get(SHEET_SETS),
        underlay: container.get(UNDERLAY_SERVICE),
        ready: true,
        readOnly,
        armedType: null,
      }),
    ),
  );
}

it("opens the Plan section in a world with no plan yet, so New plan here and the table library are in view", () => {
  renderPanel(clientContainer());

  const section = document.querySelector("details.plan-panel");
  if (!(section instanceof HTMLDetailsElement)) throw new Error("the Plan section isn't a details");
  expect({
    open: section.open,
    newPlan: section.contains(screen.getByRole("button", { name: "New plan here" })),
    tableLibrary: section.contains(screen.getByRole("region", { name: "Table library" })),
  }).toEqual({ open: true, newPlan: true, tableLibrary: true });
});

it("keeps a read-only world's marked track ends as they are, with every mark button disabled", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  plans.markEnd(planId, { x: 137, z: 211 }, "continues");
  const before = plans.markedEnds(planId);
  renderPanel(container, null, true);

  const marks = [...document.querySelectorAll<HTMLButtonElement>("[data-marked-end] button")];
  marks.forEach((button) => fireEvent.click(button));

  expect(marks.map((button) => button.matches(":disabled"))).toEqual([true, true]);
  expect(plans.markedEnds(planId)).toEqual(before);
});

it("commits a typed table size on Enter or blur, keeps the typed text while the size changes underneath, and Escape puts it back", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const { planId, tableId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  let edits = 0;
  plans.onEdit(() => edits++);
  renderPanel(container);
  const table = () => plans.plans()[0]?.footprint.tables[0];
  const seen = () => ({
    edits,
    widthMm: table()?.rect.width,
    depthMm: table()?.rect.depth,
    heightMm: table()?.heightMm,
    fields: ["Width in studs", "Width in cm", "Depth in cm", "Height in cm"].map(
      (label) => field(label).value,
    ),
  });
  const steps = [seen()];

  fireEvent.change(field("Width in studs"), { target: { value: "80" } });
  act(() => plans.placeTable(planId, tableId, { minX: 0, minZ: 0, maxX: 960, maxZ: 640 }));
  steps.push(seen());
  fireEvent.keyDown(field("Width in studs"), { key: "Enter" });
  steps.push(seen());
  fireEvent.change(field("Depth in cm"), { target: { value: "99" } });
  fireEvent.keyDown(field("Depth in cm"), { key: "Escape" });
  fireEvent.blur(field("Depth in cm"));
  steps.push(seen());
  fireEvent.change(field("Height in cm"), { target: { value: "90" } });
  fireEvent.blur(field("Height in cm"));
  fireEvent.blur(field("Width in cm"));
  steps.push(seen());

  expect(steps).toEqual([
    { edits: 0, widthMm: 512, depthMm: 256, heightMm: 750, fields: ["64", "51.2", "25.6", "75"] },
    { edits: 1, widthMm: 384, depthMm: 256, heightMm: 750, fields: ["80", "38.4", "25.6", "75"] },
    { edits: 2, widthMm: 640, depthMm: 256, heightMm: 750, fields: ["80", "64", "25.6", "75"] },
    { edits: 2, widthMm: 640, depthMm: 256, heightMm: 750, fields: ["80", "64", "25.6", "75"] },
    { edits: 3, widthMm: 640, depthMm: 256, heightMm: 900, fields: ["80", "64", "25.6", "90"] },
  ]);
});

it("shows and takes a table's distance from the left and back walls by the plan's rooms, so a table dropped past the walls and put back reads as it did, a typed distance reads back as typed with no other table moved; a plan with no rooms reads from its own edges", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Hall",
    roomWidthMm: 4096,
    roomDepthMm: 4096,
    originChunkX: 0,
    originChunkZ: 0,
  });
  const hall = { x: 0, z: 0, width: 4096, depth: 4096 };
  const roomId = plans.addVenueItem(planId, "rooms", { name: "Room 1", rect: hall });
  const tableId = plans.addTable(planId, {
    name: "Table 1",
    rect: { x: 64, z: 64, width: 1024, depth: 512 },
    heightMm: 750,
  });
  const beside = plans.addTable(planId, {
    name: "Table 2",
    rect: { x: 2048, z: 1024, width: 1024, depth: 512 },
    heightMm: 750,
  });
  renderPanel(container);
  const from = (wall: string, id = tableId) => namedField(`${id}-${wall}-cm`).value;
  const read = () => [from("x"), from("z"), from("x", beside), from("z", beside)];
  const inWorld = () => plans.regionView(planId).tables.map(({ surface }) => surface);
  const [start, besideStart] = inWorld();
  if (!start) throw new Error("the plan has no table");

  const seen = { drawn: read(), past: [""], putBack: [""], typed: [""], noRooms: [""] };
  act(() =>
    plans.placeTable(planId, tableId, {
      minX: start.minX - 320,
      minZ: start.minZ - 320,
      maxX: start.maxX - 320,
      maxZ: start.maxZ - 320,
    }),
  );
  seen.past = read();
  act(() => plans.placeTable(planId, tableId, start));
  seen.putBack = read();
  expect(inWorld()).toEqual([start, besideStart]);
  for (const [name, value] of [
    [`${tableId}-x-cm`, "100"],
    [`${tableId}-z-studs`, "25"],
  ] as const) {
    fireEvent.change(namedField(name), { target: { value } });
    fireEvent.keyDown(namedField(name), { key: "Enter" });
  }
  seen.typed = read();
  const [typed, besideTyped] = inWorld();
  act(() => plans.removeVenueItem(planId, "rooms", roomId));
  seen.noRooms = read();

  expect(seen).toEqual({
    drawn: ["6.4", "6.4", "204.8", "102.4"],
    past: ["-6.4", "-6.4", "204.8", "102.4"],
    putBack: ["6.4", "6.4", "204.8", "102.4"],
    typed: ["100", "20", "204.8", "102.4"],
    noRooms: ["125.6", "45.6", "230.4", "128"],
  });
  expect([typed?.minX, typed?.minZ, besideTyped]).toEqual([
    lduFromMm(1000),
    lduFromMm(200),
    besideStart,
  ]);
});

it("names the field a new table type is refused for, and keeps a library table's size and height to its type while it still moves", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  renderPanel(container);

  addTableType({ name: "Club 6ft", widthMm: "1830", depthMm: "760.5" });
  const refused = { alert: screen.getByRole("alert").textContent, types: plans.tableTypes() };
  addTableType({ depthMm: "760" });
  const typeId = plans.tableTypes()[0]?.id ?? -1;
  act(() => {
    plans.drawTable({ minX: 0, minZ: 0, maxX: 4575, maxZ: 1900 }, typeId);
  });

  expect(refused).toEqual({ alert: "Depth mm must be an integer", types: [] });
  expect(screen.queryByRole("alert")).toBeNull();
  expect(
    ["Width in studs", "Depth in cm", "Height in cm", "From left wall in studs"].map(
      (label) => field(label).closest("fieldset[disabled]") !== null,
    ),
  ).toEqual([true, true, true, false]);
});

function fillTables() {
  const button = screen.getByRole("button", { name: /^Fill tables/u });
  if (!(button instanceof HTMLButtonElement)) throw new Error("Fill tables is not a button");
  return { disabled: button.disabled, label: button.textContent, tooltip: button.title };
}

function centredWithin(minLdu: number, lengthMm: number, targetLdu: number): boolean {
  return Math.abs(targetLdu - minLdu - (minLdu + lduFromMm(lengthMm) - targetLdu)) <= CHUNK_LDU;
}

it("New plan here puts the middle of the view at the middle of its room, to the nearest chunk", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const rooms = [
    { x: 5000, z: -3000, width: "4000", depth: "3000" },
    { x: -12345, z: 777, width: "1800", depth: "6000" },
  ].map(({ x, z, width, depth }) => {
    container.get(EDITOR_CAMERA).lookAt(x, z, false);
    renderPanel(container);
    for (const [name, value] of [
      ["room-width", width],
      ["room-depth", depth],
    ] as const) {
      fireEvent.change(namedField(name), { target: { value } });
      fireEvent.blur(namedField(name));
    }
    fireEvent.click(screen.getByRole("button", { name: "New plan here" }));
    cleanup();
    const plan = plans.plans().at(-1);
    if (!plan) throw new Error("no plan was made");
    plans.removePlan(plan.id);
    return [
      centredWithin(plan.originChunkX * CHUNK_LDU, plan.footprint.roomWidthMm, x),
      centredWithin(plan.originChunkZ * CHUNK_LDU, plan.footprint.roomDepthMm, z),
      plan.footprint.roomWidthMm,
      plan.footprint.roomDepthMm,
    ];
  });

  expect(rooms).toEqual([
    [true, true, 4000, 3000],
    [true, true, 1800, 6000],
  ]);
});

it("reads a plan with only a table as buildable as planned, still lists the aisle width as not checked, and says its other rules have nothing to check rather than ok", () => {
  const container = clientContainer();
  container.get(PLAN_SERVICE).drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  renderPanel(container);

  const rules = Array.from(document.querySelectorAll(".plan-checks > li[data-check]"));
  const ruleKinds = (kind: string) =>
    rules
      .filter((row) => row.getAttribute("data-coverage") === kind)
      .map((row) => row.getAttribute("data-check"));
  const notMade = document.querySelector("details.plan-not-made");
  if (!(notMade instanceof HTMLDetailsElement)) throw new Error("no list of checks not made yet");
  const notMadeRows = Array.from(notMade.querySelectorAll("li[data-not-made-check]"));
  expect({
    verdict: verdictText(),
    ok: ruleKinds("ok"),
    nothingToCheck: ruleKinds("nothingToCheck").length,
    listed: { open: notMade.open, rows: notMadeRows.length },
    folded: quietFold(),
    applying: notMadeRows
      .filter((row) => row.getAttribute("data-applies") === "true")
      .map((row) => row.textContent),
  }).toEqual({
    verdict: "Buildable as planned",
    ok: ["footprint"],
    nothingToCheck: rules.length - 1,
    listed: { open: false, rows: UNCHECKED_PLAN_RULES.length },
    folded: {
      open: false,
      summary: `1 check passes · ${rules.length - 1} have nothing to check`,
      listedOutside: [],
    },
    applying: [
      'not checked Aisle width · 1 tableOpen floor of any width beside a table counts as somewhere to stand: no minimum aisle width is set, so this doesn\'t hold back "Buildable as planned".',
    ],
  });
});

function quietFold() {
  const fold = document.querySelector("details.plan-quiet");
  if (!(fold instanceof HTMLDetailsElement)) throw new Error("no fold of passing checks");
  return {
    open: fold.open,
    summary: fold.querySelector(":scope > summary")?.textContent,
    listedOutside: Array.from(
      document.querySelectorAll(".plan-section > .plan-checks > li[data-check]"),
      (row) => row.getAttribute("data-check"),
    ),
  };
}

function withPlacementsLeftToMeasure(plans: IPlanService, unmeasured: number): IPlanService {
  return new Proxy(plans, {
    get: (target, key) =>
      key === "unmeasuredCount" ? () => unmeasured : Reflect.get(target, key, target),
  });
}

function rulesNotRunYet(plans: IPlanService): IPlanService {
  return new Proxy(plans, {
    get: (target, key) => (key === "contents" ? () => null : Reflect.get(target, key, target)),
  });
}

it("counts no check not made yet as applying while the plan's rules haven't run, so an empty plan just opened lists them without saying any apply", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  container.rebind(PLAN_SERVICE).toConstantValue(rulesNotRunYet(plans));
  renderPanel(container);

  const notMade = document.querySelector("details.plan-not-made");
  if (!(notMade instanceof HTMLDetailsElement)) throw new Error("no list of checks not made yet");
  expect({
    summary: notMade.querySelector(":scope > summary")?.textContent,
    applying: notMade.querySelectorAll('li[data-applies="true"]').length,
  }).toEqual({
    summary: CHECKS_NOT_MADE,
    applying: 0,
  });
});

const MY_SPUR = { chunkKey: 7, slot: 0 };
const MY_LOOP_PIECES = [[0, 0, 0, 320, 8, 160]] as const;

function trackIssue(found: Pick<PlanIssue, "rule" | "end" | "loop">): PlanIssue {
  return {
    severity: "error",
    placements: [MY_SPUR],
    message: `my yard has a ${found.rule}`,
    overhangMm: 0,
    overhangShownMm: 0,
    nearestTableMm: 0,
    entirelyOffTables: false,
    offTableMm2: 0,
    ...found,
  };
}

function withTrackFound(plans: IPlanService): IPlanService {
  const found = [
    trackIssue({ rule: "trackOpenEnd", end: { x: 640, z: 320 } }),
    trackIssue({ rule: "trackReversing", loop: { pieces: MY_LOOP_PIECES, isolated: false } }),
  ];
  return new Proxy(plans, {
    get: (target, key) => (key === "issues" ? () => found : Reflect.get(target, key, target)),
  });
}

it.each([
  { readOnly: true, marked: 0, selectable: 2 },
  { readOnly: false, marked: 6, selectable: 2 },
])(
  "changes track-end and loop marks from the plan's rows only in a world it can edit, and selects a row's placements in either (read-only: $readOnly)",
  ({ readOnly, marked, selectable }) => {
    const container = clientContainer();
    const plans = container.get(PLAN_SERVICE);
    const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
    plans.markEnd(planId, { x: 160, z: 160 }, "continues");
    plans.markLoopIsolated(planId, [[640, 0, 0, 960, 8, 160]], true);
    container.rebind(PLAN_SERVICE).toConstantValue(withTrackFound(plans));
    renderPanel(container, null, readOnly);
    const rows = planChecks();
    const buttons = [...rows.querySelectorAll<HTMLButtonElement>(".plan-end-actions button")];
    const usable = buttons.filter((button) => !button.disabled);
    const frames = within(rows)
      .getAllByRole<HTMLButtonElement>("button", { name: /my yard/u })
      .filter((button) => !button.disabled);

    expect({ offered: buttons.length, usable: usable.length, frames: frames.length }).toEqual({
      offered: 6,
      usable: marked,
      frames: selectable,
    });
  },
);

function addRoom(): void {
  fireEvent.click(screen.getByRole("button", { name: "Add room" }));
}

it("numbers a room added after another was removed with the lowest number no room has", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  renderPanel(container);
  addRoom();
  addRoom();
  const [first] = plans.plans()[0]?.footprint.rooms ?? [];
  act(() => plans.removeVenueItem(plans.activePlanId() ?? "", "rooms", first?.id ?? ""));
  addRoom();

  expect(plans.plans()[0]?.footprint.rooms.map((room) => room.name)).toEqual(["Room 2", "Room 1"]);
});

it("writes on the Fill tables button itself why it is greyed out, and the fill size once a baseplate is held", () => {
  const container = clientContainer();
  container.get(PLAN_SERVICE).drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  renderPanel(container);
  const empty = fillTables();
  cleanup();
  renderPanel(container, { item: "ldraw:3811@2", tables: "ready", queued: null });

  expect({ empty, holding: fillTables() }).toEqual({
    empty: { disabled: true, label: "Fill tables: hold a baseplate", tooltip: "Hold a baseplate" },
    holding: { disabled: false, label: expect.stringMatching(/^Fill tables \(/u), tooltip: "" },
  });
});

it("renames the plan in place on Enter or blur, and keeps its name on Escape or a blank", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  renderPanel(container);
  const named = () => ({
    plan: plans.plans()[0]?.name,
    field: field("Plan name").value,
    glance: document.querySelector(".plan-glance")?.textContent?.split(" · ")[0],
  });
  const steps = [named()];

  fireEvent.change(field("Plan name"), { target: { value: "Winter show" } });
  fireEvent.keyDown(field("Plan name"), { key: "Escape" });
  fireEvent.blur(field("Plan name"));
  steps.push(named());
  fireEvent.change(field("Plan name"), { target: { value: "   " } });
  fireEvent.blur(field("Plan name"));
  steps.push(named());
  fireEvent.change(field("Plan name"), { target: { value: "Winter show" } });
  fireEvent.keyDown(field("Plan name"), { key: "Enter" });
  steps.push(named());
  fireEvent.change(field("Plan name"), { target: { value: " Winter show hall " } });
  fireEvent.blur(field("Plan name"));
  steps.push(named());

  const kept = { plan: "Plan 1", field: "Plan 1", glance: "Plan 1" };
  expect(steps).toEqual([
    kept,
    kept,
    kept,
    { plan: "Winter show", field: "Winter show", glance: "Winter show" },
    { plan: "Winter show hall", field: "Winter show hall", glance: "Winter show hall" },
  ]);
});

function addTableHint(): string | null | undefined {
  return document.querySelector("[data-add-table-hint]")?.textContent;
}

function addTableRefused(): string | null | undefined {
  return document.querySelector("[data-add-table-hint]")?.getAttribute("data-refused");
}

it("says the room's floor has no free spot when Add table can't place a table inside its walls, and goes back to its usual line once the plan's tables change", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  plans.addVenueItem(planId, "rooms", {
    name: "Room 1",
    rect: { x: 0, z: 0, width: 512, depth: 256 },
  });
  renderPanel(container);
  const tables = () => plans.plans()[0]?.footprint.tables.length;
  const before = { hint: addTableHint(), tables: tables() };
  fireEvent.click(screen.getByRole("button", { name: "Add table" }));
  const pressed = { hint: addTableHint(), tables: tables() };
  act(() => {
    plans.drawTable({ minX: 1280, minZ: 0, maxX: 2560, maxZ: 640 });
  });

  expect({ before, pressed, drawn: { hint: addTableHint(), tables: tables() } }).toEqual({
    before: {
      hint: "Adds one the size of the last, beside it in the room. Or draw tables on the plan (B).",
      tables: 1,
    },
    pressed: {
      hint: "No free spot on the room's floor for a table this size. Add a room, or draw tables on the plan (B).",
      tables: 1,
    },
    drawn: {
      hint: "Adds one the size of the last, beside it in the room. Or draw tables on the plan (B).",
      tables: 2,
    },
  });
});

function pressPlace(type: string, clicks: number, signals: object = {}): string | null {
  const row = within(screen.getByRole("group", { name: type }));
  const click = new MouseEvent("click", { bubbles: true, cancelable: true, detail: clicks });
  fireEvent(row.getByRole("button", { name: "Place" }), Object.assign(click, signals));
  return screen.queryByRole("alert")?.textContent ?? null;
}

it("adds the chosen table type at its own size beside the last table when Place is pressed from the keyboard or by assistive technology, leaves a click to the table tool, and says what to do with no plan or no free floor", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const trestles = { depthMm: 600, heightMm: 750, owned: 1, color: "#b58b5a" };
  plans.addTableType({ ...trestles, name: "Trestle A", widthMm: 1200 });
  plans.addTableType({ ...trestles, name: "Trestle B", widthMm: 1800 });
  renderPanel(container);
  const withNoPlan = pressPlace("Trestle B", 0);
  let planId = "";
  act(() => {
    planId = plans.createPlan({
      name: "Hall",
      roomWidthMm: 4000,
      roomDepthMm: 1000,
      originChunkX: 0,
      originChunkZ: 0,
    });
  });
  const placed = [
    pressPlace("Trestle A", 1, { pointerType: "" }),
    pressPlace("Trestle B", 1, { pointerType: "mouse", sourceCapabilities: null }),
    pressPlace("Trestle B", 1, { pointerType: "mouse", sourceCapabilities: {} }),
  ];
  const tables = plans
    .plans()[0]
    ?.footprint.tables.map(({ typeId, rect }) => [typeId, rect.x, rect.width]);
  act(() => {
    plans.addVenueItem(planId, "rooms", {
      name: "Room 1",
      rect: { x: 0, z: 0, width: 4000, depth: 1000 },
    });
  });
  const floorFull = pressPlace("Trestle B", 0);
  const trestleB = within(screen.getByRole("group", { name: "Trestle B" }));
  fireEvent.click(trestleB.getByRole("button", { name: "Edit…" }));
  fireEvent.input(trestleB.getByLabelText("Width mm"), { target: { value: "900" } });
  const whileResizing = screen.queryByRole("alert");
  pressPlace("Trestle B", 0);
  act(() => {
    plans.addVenueItem(planId, "rooms", {
      name: "Room 2",
      rect: { x: 4000, z: 0, width: 4000, depth: 1000 },
    });
  });

  expect({ withNoPlan, placed, tables, floorFull, whileResizing }).toEqual({
    withNoPlan: "This world has no plan yet. Choose New plan here, then Place again.",
    placed: [null, null, null],
    tables: [
      [0, 0, 1200],
      [1, 1200, 1800],
    ],
    floorFull:
      "No free spot on the room's floor for a table this size. Add a room, or draw tables on the plan (B).",
    whileResizing: null,
  });
  expect(screen.queryByRole("alert")).toBeNull();
});

it("puts each new obstacle on the first free floor from the back wall, clear of the tables, the aisles and the obstacles already there, and at the room's corner only when no floor is free", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "Hall",
    originChunkX: 0,
    originChunkZ: 0,
    roomWidthMm: 3200,
    roomDepthMm: 1280,
  });
  plans.addTable(planId, {
    name: "Table 1",
    rect: { x: 0, z: 0, width: 1829, depth: 762 },
    heightMm: 740,
  });
  renderPanel(container);
  const obstacles = () =>
    plans.plans()[0]?.footprint.obstacles.map(({ rect }) => [rect.x, rect.z, rect.width]);
  const addObstacle = screen.getByRole("button", { name: "Add obstacle" });
  fireEvent.click(addObstacle);
  fireEvent.click(addObstacle);
  const onOpenFloor = obstacles();
  act(() => {
    plans.updatePlan(planId, { roomWidthMm: 1829, roomDepthMm: 762 });
  });
  fireEvent.click(addObstacle);

  expect({ onOpenFloor, crowded: obstacles()?.at(-1) }).toEqual({
    onOpenFloor: [
      [1856, 0, 400],
      [2304, 0, 400],
    ],
    crowded: [0, 0, 400],
  });
});

it("drops the note that the room's floor has no free spot once a room is added, as it asks, or a table is made smaller, though the number of tables is the same", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const { planId, tableId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  plans.addVenueItem(planId, "rooms", {
    name: "Room 1",
    rect: { x: 0, z: 0, width: 512, depth: 256 },
  });
  renderPanel(container);
  const pressedThen = (edit: () => void) => {
    fireEvent.click(screen.getByRole("button", { name: "Add table" }));
    const pressed = addTableRefused();
    act(edit);
    return {
      pressed,
      edited: addTableRefused(),
      tables: plans.plans()[0]?.footprint.tables.length,
    };
  };

  const smallerTable = pressedThen(() =>
    plans.updateTable(planId, tableId, { rect: { x: 0, z: 0, width: 256, depth: 256 } }),
  );
  act(() => plans.updateTable(planId, tableId, { rect: { x: 0, z: 0, width: 512, depth: 256 } }));
  const roomAdded = pressedThen(() =>
    plans.addVenueItem(planId, "rooms", {
      name: "Room 2",
      rect: { x: 512, z: 0, width: 4000, depth: 3000 },
    }),
  );
  fireEvent.click(screen.getByRole("button", { name: "Add table" }));

  expect({
    smallerTable,
    roomAdded,
    hint: addTableHint(),
    tables: plans.plans()[0]?.footprint.tables.length,
  }).toEqual({
    smallerTable: { pressed: "true", edited: "false", tables: 1 },
    roomAdded: { pressed: "true", edited: "false", tables: 1 },
    hint: "Adds one the size of the last, beside it in the room. Or draw tables on the plan (B).",
    tables: 2,
  });
});

it("moves focus to the Plan section's summary, naming the new plan, after New plan here, and not again on switching back to it", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  renderPanel(container);

  fireEvent.click(screen.getByRole("button", { name: "New plan here" }));
  const afterFirst = {
    tag: document.activeElement?.tagName,
    glance: document.activeElement?.querySelector(".plan-glance")?.textContent?.split(" · ")[0],
  };
  fireEvent.click(screen.getByRole("button", { name: "New plan here" }));
  const afterSecond = document.activeElement
    ?.querySelector(".plan-glance")
    ?.textContent?.split(" · ")[0];
  const [first] = plans.plans();
  screen.getByRole("button", { name: "New plan here" }).focus();
  act(() => plans.activatePlan(first?.id ?? ""));

  expect({
    afterFirst,
    afterSecond,
    afterSwitch: document.activeElement?.textContent,
  }).toEqual({
    afterFirst: { tag: "SUMMARY", glance: "Plan 1" },
    afterSecond: "Plan 2",
    afterSwitch: "New plan here",
  });
});

it("names each table, table type, obstacle and aisle's group after its own heading, so a field is that item's and not just the first one's", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  plans.drawTable({ minX: 0, minZ: 1280, maxX: 640, maxZ: 1920 });
  const rect = { x: 0, z: 0, width: 400, depth: 400 };
  plans.addVenueItem(planId, "obstacles", { name: "Pillar", rect, kind: UNSTATED_OBSTACLE_KIND });
  plans.addVenueItem(planId, "aisles", { name: "Crew", rect, side: "crew" });
  renderPanel(container);
  addTableType({ name: "Club 6ft", widthMm: "1830", depthMm: "760" });
  fireEvent.click(
    within(screen.getByRole("group", { name: "Club 6ft" })).getByRole("button", { name: "Edit…" }),
  );

  expect({
    secondTableWidth: inGroup("2 · Table 2", "spinbutton", "Width in studs"),
    pillarKind: inGroup("Pillar", "combobox", "Kind"),
    crewSide: inGroup("Crew", "combobox", "Side"),
    clubTableOwned: inGroup("Club 6ft", "spinbutton", "Owned"),
  }).toEqual({
    secondTableWidth: true,
    pillarKind: true,
    crewSide: true,
    clubTableOwned: true,
  });
});

it("says under each table how many whole studs on the lattice it holds, so two tables of one size drawn back to back off the stud grid don't read as two sizes", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const wide = lduFromMm(1828);
  const deep = lduFromMm(762);
  plans.drawTable({ minX: 0, minZ: 0, maxX: wide, maxZ: deep });
  plans.drawTable({ minX: 0, minZ: deep, maxX: wide, maxZ: 2 * deep });
  renderPanel(container);

  expect(
    ["1 · Table 1", "2 · Table 2"].map(
      (table) =>
        within(screen.getByRole("group", { name: table })).getByText(/ studs\b/u).textContent,
    ),
  ).toEqual(["228 × 95 studs on the lattice", "228 × 94 studs on the lattice"]);
});

it("names the plan picker that appears once there are two plans", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  for (const [name, x] of [
    ["Hall", 0],
    ["Annex", 100_000],
  ] as const) {
    plans.createPlan({
      name,
      roomWidthMm: 4000,
      roomDepthMm: 3000,
      ...roomOriginCentredOn(x, 0, 4000, 3000),
    });
  }
  renderPanel(container);

  expect(
    Array.from(
      screen.getByRole("combobox", { name: "Active plan" }).querySelectorAll("option"),
      (option) => option.textContent,
    ),
  ).toEqual(plans.plans().map((plan) => plan.name));
});

it("turns an issue about a table, room, obstacle or aisle into a button that focuses that item's group, and leaves an issue about the plan's own fields as text", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  plans.addVenueItem(planId, "aisles", {
    name: "Crew",
    rect: { x: 0, z: 0, width: 400, depth: 400 },
    side: "crew",
  });
  const flat = { x: 0, z: 0, width: 0, depth: 400 };
  plans.addVenueItem(planId, "obstacles", {
    name: "Pillar",
    rect: flat,
    kind: UNSTATED_OBSTACLE_KIND,
  });
  plans.addVenueItem(planId, "rooms", { name: "Annex", rect: flat });
  plans.updatePlan(planId, { roomWidthMm: 100, maxReachMm: 0.5 });
  renderPanel(container);
  const checks = planChecks();
  const focusedBy = (message: string) => {
    fireEvent.click(within(checks).getByRole("button", { name: message }));
    return document.activeElement?.getAttribute("aria-labelledby")
      ? document.getElementById(document.activeElement.getAttribute("aria-labelledby") ?? "")
          ?.textContent
      : null;
  };

  expect({
    table: focusedBy('Error Table "Table 1" is not inside the room.'),
    aisle: focusedBy('Error Aisle "Crew" is not inside the room.'),
    obstacle: focusedBy('Error Obstacle "Pillar" has no area.'),
    room: focusedBy('Error Room "Annex" has no area.'),
    reachLimit: within(checks).queryByRole("button", {
      name: "Error The reach limit must be zero or more whole mm.",
    }),
  }).toEqual({
    table: "1 · Table 1",
    aisle: "Crew",
    obstacle: "Pillar",
    room: "Annex",
    reachLimit: null,
  });
});

it("folds a plan list of more than 8 behind its count, keeps a list of up to 8 open, and opens a folded one on demand", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  const rect = { x: 0, z: 0, width: 400, depth: 400 };
  for (let i = 0; i < 8; i += 1) {
    plans.addTable(planId, { name: `Table ${i + 2}`, rect, heightMm: 750 });
    plans.addVenueItem(planId, "aisles", { name: `Aisle ${i + 1}`, rect, side: "crew" });
  }
  renderPanel(container);
  const folded = {
    widths: shownFields("spinbutton", "Width in studs"),
    aisles: shownFields("combobox", "Side"),
  };
  fireEvent.click(screen.getByText("9 tables"));

  expect({
    summaries: Array.from(document.querySelectorAll(".plan-items > summary"), (s) => s.textContent),
    folded,
    opened: shownFields("spinbutton", "Width in studs"),
  }).toEqual({
    summaries: ["9 tables", "8 aisles"],
    folded: { widths: 0, aisles: 8 },
    opened: 9,
  });
});

it("opens a folded list of tables to focus the one an issue names", async () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  for (let i = 0; i < 8; i += 1) {
    plans.addTable(planId, {
      name: `Table ${i + 2}`,
      rect: { x: 0, z: 0, width: 400, depth: 400 },
      heightMm: 750,
    });
  }
  plans.updatePlan(planId, { roomWidthMm: 100 });
  renderPanel(container);
  const folded = shownFields("spinbutton", "Width in studs");
  fireEvent.click(
    within(planChecks()).getByRole("button", {
      name: 'Error Table "Table 9" is not inside the room.',
    }),
  );

  await waitFor(() => expect(document.activeElement?.getAttribute("data-table")).not.toBeNull());
  expect({
    folded,
    focused: document.getElementById(document.activeElement?.getAttribute("aria-labelledby") ?? "")
      ?.textContent,
    opened: shownFields("spinbutton", "Width in studs"),
  }).toEqual({ folded: 0, focused: "9 · Table 9", opened: 9 });
});

it("repeats a changed verdict line as polite status once it has held for a second, and not before", () => {
  vi.useFakeTimers();
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  renderPanel(container);
  const checks = planChecks();
  const heard = () => within(checks).getByRole("status").textContent;
  const opened = heard();
  act(() => plans.updatePlan(planId, { roomWidthMm: 100 }));
  const shown = `Plan 1 rules: ${verdictText()}`;
  const atOnce = heard();
  act(() => vi.advanceTimersByTime(999));
  const justBefore = heard();
  act(() => vi.advanceTimersByTime(1));
  const held = heard();
  vi.useRealTimers();

  expect({ opened, shown, atOnce, justBefore, held }).toEqual({
    opened: "Plan 1 rules: Buildable as planned",
    shown: "Plan 1 rules: 1 error",
    atOnce: "Plan 1 rules: Buildable as planned",
    justBefore: "Plan 1 rules: Buildable as planned",
    held: "Plan 1 rules: 1 error",
  });
});

it("lists a plan's checks in Checks and not again in the Plan panel, which goes from its actions to the table library, the tables, the venue and the sheets", () => {
  const container = clientContainer();
  container.get(PLAN_SERVICE).drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  renderPanel(container);

  expect({
    inChecks: document.querySelector("details.layout-checks .plan-checks") !== null,
    inPlan: document.querySelector("details.plan-panel .plan-checks") !== null,
    order: Array.from(
      document.querySelectorAll(
        "details.plan-panel h3, details.plan-panel .inspector-section-body > .plan-actions button",
      ),
      (element) => (element.textContent ?? "").split(":")[0],
    ),
  }).toEqual({
    inChecks: true,
    inPlan: false,
    order: [
      "View from above",
      "Print sheets",
      "Delete plan",
      "Table library",
      "Tables",
      "Rooms",
      "Obstacles",
      "Aisles",
      "Print sheets",
      "Floor plan underlay",
    ],
  });
});

it("keeps a plan's verdict amber while placements are still to be measured, so waiting on a measurement never reads as a pass", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  container.rebind(PLAN_SERVICE).toConstantValue(withPlacementsLeftToMeasure(plans, 2));
  renderPanel(container);

  const verdict = document.querySelector("span[data-plan-verdict]");
  expect({ text: verdictText(), tone: verdict?.className }).toEqual({
    text: "2 placements not measured yet",
    tone: "plan-warnings",
  });
});

it.each([
  { action: "add-rooms", list: "rooms", names: ["Room 2", "Room 1"] },
  { action: "add-obstacles", list: "obstacles", names: ["Obstacle 2", "Obstacle 1"] },
] as const)(
  "names a new item in the plan's $list after the lowest number not in use, so removing one never leaves two of one name",
  ({ action, list, names }) => {
    const container = clientContainer();
    const plans = container.get(PLAN_SERVICE);
    const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
    renderPanel(container);
    const add = () => {
      const button = document.querySelector(`[data-action="${action}"]`);
      if (!button) throw new Error(`no ${action} button`);
      fireEvent.click(button);
    };
    add();
    add();
    act(() => plans.removeVenueItem(planId, list, plans.plans()[0]?.footprint[list][0]?.id ?? ""));
    add();

    expect(plans.plans()[0]?.footprint[list].map((item) => item.name)).toEqual(names);
  },
);

function cannotPress(button: HTMLButtonElement): boolean {
  return button.disabled || button.closest("fieldset")?.disabled === true;
}

const ON_TABLES = {
  overhangMm: 0,
  overhangShownMm: 0,
  nearestTableMm: 0,
  entirelyOffTables: false,
  offTableMm2: 0,
} as const;
const OPEN_END: PlanIssue = {
  ...ON_TABLES,
  rule: "trackOpenEnd",
  severity: "error",
  placements: [{ chunkKey: 0, slot: 0 }],
  message: "Open track end",
  end: { x: 100, z: 100 },
};
const REVERSING_LOOP: PlanIssue = {
  ...ON_TABLES,
  rule: "trackReversing",
  severity: "warning",
  placements: [{ chunkKey: 0, slot: 1 }],
  message: "Reversing loop",
  loop: { pieces: [[0, 0, 0, 20, 8, 20]], isolated: false },
};

it.each([{ readOnly: false }, { readOnly: true }])(
  "lets a plan's track ends and loops be marked and unmarked only when the world can be edited, and its issues always be shown: read-only $readOnly",
  ({ readOnly }) => {
    const container = clientContainer();
    const plans = container.get(PLAN_SERVICE);
    const { planId } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
    plans.markEnd(planId, { x: 0, z: 0 }, "dead-end");
    vi.spyOn(plans, "issues").mockReturnValue([OPEN_END, REVERSING_LOOP]);
    vi.spyOn(plans, "isolatedLoops").mockReturnValue([
      { pieces: [[40, 0, 0, 60, 8, 20]], stale: true },
    ]);
    renderPanel(container, null, readOnly);

    const buttons = [
      ...document.querySelectorAll<HTMLButtonElement>(
        ".plan-checks .plan-end-actions button, .plan-checks button.plan-issue",
      ),
    ];
    expect(buttons.map((button) => [button.textContent, cannotPress(button)])).toEqual([
      ["Continues to the next module", readOnly],
      ["Unmark", readOnly],
      ["Error Open track end", false],
      ["Continues to the next module", readOnly],
      ["Dead end by design", readOnly],
      ["Unmark", readOnly],
      ["Warning Reversing loop", false],
      ["Mark as isolated (insulated section or auto-reverser)", readOnly],
    ]);
  },
);

function PrintRequests({ children }: { readonly children: ReactNode }) {
  const [count, setCount] = useState(0);
  return createElement(
    PrintRequestContext.Provider,
    { value: { count, request: () => setCount((n) => n + 1) } },
    children,
  );
}

it.each([
  { state: "with its sheet picker focused", loading: false, focused: "sheet-set" },
  { state: "while the world's stored sheets are still loading", loading: true, focused: null },
])(
  "takes the plan heading's Print sheets button to the Print sheets section, scrolled into view $state",
  ({ loading, focused }) => {
    const container = clientContainer();
    container.get(PLAN_SERVICE).drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
    if (loading) {
      container.get(SHEET_SETS).showWorld({
        load: () => new Promise<unknown>(() => undefined),
        save: () => undefined,
        refused: () => undefined,
      });
    }
    const scrolled: Element[] = [];
    const scrollIntoView = vi
      .spyOn(Element.prototype, "scrollIntoView")
      .mockImplementation(function (this: Element) {
        scrolled.push(this);
      });
    render(
      createElement(
        PrintRequests,
        null,
        createElement(PlanPanel, {
          camera: container.get(EDITOR_CAMERA),
          editor: container.get(EDITOR),
          drawing: false,
          drawingAisles: false,
          held: null,
          fillGridStuds: 8,
          plans: container.get(PLAN_SERVICE),
          roster: container.get(CONTRIBUTOR_ROSTER),
          sheets: container.get(PLAN_SHEET_SERVICE),
          sheetSets: container.get(SHEET_SETS),
          underlay: container.get(UNDERLAY_SERVICE),
          ready: true,
          readOnly: false,
          armedType: null,
        }),
      ),
    );
    const before = scrolled.length;
    fireEvent.click(screen.getByRole("button", { name: "Print sheets" }));
    scrollIntoView.mockRestore();

    expect({
      before,
      scrolled: scrolled.map((element) => element.getAttribute("aria-label")),
      focused: document.activeElement?.getAttribute("name"),
    }).toEqual({ before: 0, scrolled: ["Print sheets"], focused });
  },
);

it("counts a table type the club owns too few of among the plan's warnings in the panel's glance and its Plan rules, as the plan's sheet counts it", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const added = plans.addTableType({
    name: "My club's trestle",
    widthMm: 1830,
    depthMm: 610,
    heightMm: 720,
    color: "#8b5a2b",
    owned: 1,
  });
  if (!added.ok) throw new Error("the table type was refused");
  plans.drawTable({ minX: 0, minZ: 0, maxX: 4575, maxZ: 1525 }, added.value);
  plans.drawTable({ minX: 4800, minZ: 0, maxX: 9375, maxZ: 1525 }, added.value);
  renderPanel(container);

  expect({
    glance: document.querySelector(".plan-glance")?.textContent?.split(" · ").at(-1),
    planRules: document.querySelector("[data-plan-warnings]")?.getAttribute("data-plan-warnings"),
  }).toEqual({ glance: "1 warning", planRules: "1" });
});

function FindsPrintSheets({ children }: { readonly children: ReactNode }) {
  const [count, setCount] = useState(0);
  const request = () => setCount((n) => n + 1);
  return createElement(
    PrintRequestContext.Provider,
    { value: { count, request } },
    createElement("button", { type: "button", onClick: request }, "Find: Print sheets"),
    children,
  );
}

it("opens the folded Plan section when Print sheets is chosen in Find, scrolled to Print sheets with its sheet picker focused", () => {
  const container = clientContainer();
  container.get(PLAN_SERVICE).drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  const scrolled: Element[] = [];
  const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
    this: Element,
  ) {
    scrolled.push(this);
  });
  render(
    createElement(
      FindsPrintSheets,
      null,
      createElement(PlanPanel, {
        camera: container.get(EDITOR_CAMERA),
        editor: container.get(EDITOR),
        drawing: false,
        drawingAisles: false,
        held: null,
        fillGridStuds: 8,
        plans: container.get(PLAN_SERVICE),
        roster: container.get(CONTRIBUTOR_ROSTER),
        sheets: container.get(PLAN_SHEET_SERVICE),
        sheetSets: container.get(SHEET_SETS),
        underlay: container.get(UNDERLAY_SERVICE),
        ready: true,
        readOnly: false,
        armedType: null,
      }),
    ),
  );
  const plan = document.querySelector("details.plan-panel");
  if (!(plan instanceof HTMLDetailsElement)) throw new Error("no Plan section");
  act(() => {
    plan.open = false;
    plan.dispatchEvent(new Event("toggle"));
  });
  const folded = plan.open;
  fireEvent.click(screen.getByRole("button", { name: "Find: Print sheets" }));
  scrollIntoView.mockRestore();

  expect({
    folded,
    open: plan.open,
    scrolled: scrolled.map((element) => element.getAttribute("aria-label")),
    focused: document.activeElement?.getAttribute("name"),
  }).toEqual({ folded: false, open: true, scrolled: ["Print sheets"], focused: "sheet-set" });
});

it("drops a Print sheets request from an empty layout, so a table drawn later leaves the builder where they are", () => {
  const container = clientContainer();
  const scrolled: Element[] = [];
  const scrollIntoView = vi.spyOn(Element.prototype, "scrollIntoView").mockImplementation(function (
    this: Element,
  ) {
    scrolled.push(this);
  });
  render(
    createElement(
      FindsPrintSheets,
      null,
      createElement(PlanPanel, {
        camera: container.get(EDITOR_CAMERA),
        editor: container.get(EDITOR),
        drawing: false,
        drawingAisles: false,
        held: null,
        fillGridStuds: 8,
        plans: container.get(PLAN_SERVICE),
        roster: container.get(CONTRIBUTOR_ROSTER),
        sheets: container.get(PLAN_SHEET_SERVICE),
        sheetSets: container.get(SHEET_SETS),
        underlay: container.get(UNDERLAY_SERVICE),
        ready: true,
        readOnly: false,
        armedType: null,
      }),
    ),
  );
  const find = screen.getByRole("button", { name: "Find: Print sheets" });
  find.focus();
  fireEvent.click(find);
  act(() => {
    container.get(PLAN_SERVICE).drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  });
  scrollIntoView.mockRestore();

  expect(screen.getByRole("region", { name: "Print sheets" })).toBeTruthy();
  expect({
    scrolled: scrolled.map((element) => element.getAttribute("aria-label")),
    focused: document.activeElement,
  }).toEqual({ scrolled: [], focused: find });
});

function underlayProblemShown(): boolean {
  return document.querySelector("[data-underlay-problem]") !== null;
}

it("leaves a refused floor plan's problem behind when another world opens", async () => {
  const container = clientContainer();
  const editor = container.get(EDITOR);
  const atRest = editor.snapshot();
  const inWorld = (id: string) => () => ({
    ...atRest,
    world: {
      id,
      name: id,
      placements: 0,
      track: 0,
      shards: 0,
      save: "saved" as const,
      pinnedBundleVersion: "test",
      openMs: 0,
      newerStations: false,
    },
  });
  const snapshot = vi.spyOn(editor, "snapshot").mockImplementation(inWorld("spring"));
  const panel = () =>
    createElement(PlanPanel, {
      camera: container.get(EDITOR_CAMERA),
      editor,
      drawing: false,
      drawingAisles: false,
      held: null,
      fillGridStuds: 8,
      plans: container.get(PLAN_SERVICE),
      roster: container.get(CONTRIBUTOR_ROSTER),
      sheets: container.get(PLAN_SHEET_SERVICE),
      sheetSets: container.get(SHEET_SETS),
      underlay: container.get(UNDERLAY_SERVICE),
      ready: true,
      readOnly: false,
      armedType: null,
    });
  const { rerender } = render(panel());
  const notes = new File([], "notes.txt");
  Object.defineProperty(notes, "arrayBuffer", { value: async () => new ArrayBuffer(0) });
  fireEvent.change(screen.getByLabelText("Choose a PNG or JPEG floor plan"), {
    target: { files: [notes] },
  });
  await waitFor(() => expect(underlayProblemShown()).toBe(true));

  snapshot.mockImplementation(inWorld("autumn"));
  rerender(panel());
  expect(underlayProblemShown()).toBe(false);
});

function tablesOwnedRow(): Element | null {
  return document.querySelector('[data-check="tablesOwned"]');
}

it("warns under Tables to get for a library table placed more often than the club owns it, and reads ok under Tables owned once it owns enough", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const added = plans.addTableType({
    name: "Show table",
    widthMm: 1800,
    depthMm: 760,
    heightMm: 750,
    color: "#a0522d",
    owned: 2,
  });
  if (!added.ok) throw new Error("the table type was refused");
  for (const x of [0, 4800, 9600]) {
    plans.drawTable({ minX: x, minZ: 0, maxX: x + 4500, maxZ: 1900 }, added.value);
  }
  renderPanel(container);
  const over = {
    warnings: tablesOwnedRow()?.getAttribute("data-check-warnings"),
    text: tablesOwnedRow()?.textContent,
  };
  act(() => {
    plans.updateTableType(added.value, { owned: 3 });
  });

  expect({ over, enough: tablesOwnedRow()?.textContent }).toEqual({
    over: {
      warnings: "1",
      text: "1 warning Tables to getWarning Show table: 3 placed, 2 owned, 1 to get",
    },
    enough: "ok Tables owned",
  });
});

it("names each plan in its own Checks status", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const { planId: crowded } = plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  plans.updatePlan(crowded, { roomWidthMm: 100 });
  const annex = plans.createPlan({
    name: "Annex",
    roomWidthMm: 4000,
    roomDepthMm: 3000,
    originChunkX: 40,
    originChunkZ: 40,
  });
  plans.activatePlan(annex);
  renderPanel(container);

  const both = {
    annex: "Annex rules: Buildable as planned",
    plan1: "Plan 1 rules: 1 error",
  };
  expect({ annex: statusOf("Annex"), plan1: statusOf("Plan 1") }).toEqual(both);
});

function offTheTables(slot: number, entirely: boolean): PlanIssue {
  return {
    rule: "fit",
    severity: "error",
    placements: [{ chunkKey: 0, slot }],
    message: `Baseplate ${slot} overhangs the tables.`,
    overhangMm: 256,
    overhangShownMm: 256,
    nearestTableMm: entirely ? 64 : 0,
    entirelyOffTables: entirely,
    offTableMm2: 65536,
  };
}

function shownIssueRows(issues: ReadonlyArray<PlanIssue>) {
  const shown: Array<ReadonlyArray<number>> = [];
  const { container, unmount } = render(
    createElement(IssueRows, {
      issues,
      selection: [],
      currentRow: createRef<HTMLButtonElement>(),
      onShow: (placements) => shown.push(placements.map((key) => key.slot)),
    }),
  );
  const rows = () =>
    [...container.querySelectorAll(".plan-issues > li")].map(
      (row) => row.querySelector("summary, .plan-issue")?.textContent,
    );
  const folded = rows();
  const fold = container.querySelector("details");
  if (fold) {
    fold.open = true;
    fireEvent(fold, new Event("toggle"));
    fireEvent.click(within(fold).getByRole("button", { name: /^Select and frame all/u }));
  }
  const unfolded = rows();
  unmount();
  return { folded, unfolded, shown };
}

it("folds the placements standing entirely off the tables into one row that selects them all, leaving one that only overhangs, and a lone one off the tables, as rows of their own", () => {
  const member = shownIssueRows([
    offTheTables(1, true),
    offTheTables(2, false),
    offTheTables(3, true),
    offTheTables(4, true),
  ]);
  const lone = shownIssueRows([offTheTables(1, true), offTheTables(2, false)]);

  expect(member).toEqual({
    folded: [
      "Error Baseplate 2 overhangs the tables.",
      "Error Entirely off the tables · 3 placements",
    ],
    unfolded: [
      "Error Baseplate 2 overhangs the tables.",
      "Error Entirely off the tables · 3 placements",
      "Error Baseplate 1 overhangs the tables.",
      "Error Baseplate 3 overhangs the tables.",
      "Error Baseplate 4 overhangs the tables.",
    ],
    shown: [[1, 3, 4]],
  });
  expect(lone).toEqual({
    folded: ["Error Baseplate 1 overhangs the tables.", "Error Baseplate 2 overhangs the tables."],
    unfolded: [
      "Error Baseplate 1 overhangs the tables.",
      "Error Baseplate 2 overhangs the tables.",
    ],
    shown: [],
  });
});

it("moves focus to what is left of the Plan section when a pressed Remove or Delete plan goes, instead of dropping it", async () => {
  onTestFinished(keepFocusOnRemoval(focusedByPointer, focusLayout));
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  plans.drawTable({ minX: 0, minZ: 0, maxX: 1280, maxZ: 640 });
  renderPanel(container);
  fireEvent.click(screen.getByRole("button", { name: "Add room" }));
  const room = await focusAfterPressing(
    within(screen.getByRole("group", { name: "Room 1" })).getByRole("button", { name: "Remove" }),
  );
  const table = await focusAfterPressing(
    within(screen.getByRole("group", { name: /Table 1$/u })).getByRole("button", {
      name: "Remove",
    }),
  );
  const plan = await focusAfterPressing(screen.getByRole("button", { name: "Delete plan" }));

  expect({ room, table, plan }).toEqual({
    room: "Add room",
    table: "Add table",
    plan: "Plan",
  });
});

it("adds an aisle inside the room without drawing it", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  renderPanel(container);
  fireEvent.click(screen.getByRole("button", { name: "New plan here" }));
  fireEvent.click(screen.getByRole("button", { name: "Add aisle" }));

  expect(
    plans.plans()[0]?.footprint.aisles.map(({ name, side, rect }) => ({ name, side, rect })),
  ).toEqual([
    {
      name: "Aisle 1",
      side: "crew",
      rect: { x: 0, z: 2000, width: 4000, depth: 1000 },
    },
  ]);
  expect(screen.getByRole("button", { name: "Draw aisles" })).toBeTruthy();
});

it("adds an aisle along the front of a plan's largest room, not across the corner an L-shaped hall leaves out", () => {
  const container = clientContainer();
  const plans = container.get(PLAN_SERVICE);
  const planId = plans.createPlan({
    name: "L hall",
    roomWidthMm: 10_000,
    roomDepthMm: 8000,
    originChunkX: 0,
    originChunkZ: 0,
  });
  for (const rect of [
    { x: 6000, z: 4000, width: 4000, depth: 4000 },
    { x: 0, z: 0, width: 10_000, depth: 4000 },
  ]) {
    plans.addVenueItem(planId, "rooms", { name: "Room", rect });
  }
  renderPanel(container);
  fireEvent.click(screen.getByRole("button", { name: "Add aisle" }));

  expect(plans.plans()[0]?.footprint.aisles.map(({ rect }) => rect)).toEqual([
    { x: 0, z: 3000, width: 10_000, depth: 1000 },
  ]);
});
