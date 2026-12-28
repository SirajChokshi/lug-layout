import { Container } from "inversify";
import { describe, expect, it } from "vitest";
import { mainThreadModules } from "../client.module.ts";
import type { EditorSnapshot } from "../edit/editor.ts";
import type { TrackDragView } from "../edit/track-drag.ts";
import type { TrackPieceView, TrackView } from "../edit/track-edit-session.ts";
import { reasonText } from "../outcomes/reason-text.ts";
import type { PlaySnapshot } from "../play/train-play.ts";
import { REASON } from "../outcomes/outcome-codes.ts";
import { EDITOR } from "../tokens.ts";
import {
  COMMANDS,
  commandBlocker,
  commandEnabled,
  commandForKey,
  commandsForKey,
  playCommandEnabled,
  runsDuringPlay,
  type CommandId,
  type PlayCommandId,
} from "./editor-commands.ts";
import { chordText, type KeyInput } from "./key-chord.ts";

function press(key: string, held: Partial<Omit<KeyInput, "key">> = {}): KeyInput {
  return { key, ctrlKey: false, metaKey: false, shiftKey: false, altKey: false, ...held };
}

const anyEnabled = (): boolean => true;

function fromUntouchedField(key: string, held: Parameters<typeof press>[1] = {}): CommandId | null {
  return commandForKey(press(key, held), true, anyEnabled, true)?.id ?? null;
}
const noneEnabled = (): boolean => false;
const panOnly = (id: CommandId): boolean => id === "pan-left";

describe("shortcut map", () => {
  it("shares a chord only between a command that acts on a selection, a drag, an open track end or the keyboard cursor and the one it falls back to", () => {
    const shared = new Map<string, ReadonlyArray<CommandId>>();
    for (const spec of COMMANDS) {
      for (const chord of spec.keys) {
        const input = press(chord.key, {
          ctrlKey: chord.mod ?? false,
          shiftKey: chord.shift ?? false,
        });
        const bound = commandsForKey(input, false).map((match) => match.id);
        expect(bound).toContain(spec.id);
        if (bound.length > 1) shared.set(chordText(chord, "other"), bound);
      }
    }

    expect(Object.fromEntries(shared)).toEqual({
      A: ["extend-left", "toggle-placement-mode"],
      Enter: ["extend-preview", "close-zone", "cursor-commit"],
      Esc: ["cancel", "select-tool", "leave-showcase"],
      "←": ["nudge-left", "cursor-left", "pan-left"],
      "→": ["nudge-right", "cursor-right", "pan-right"],
      "↑": ["nudge-forward", "cursor-forward", "pan-forward"],
      "↓": ["nudge-back", "cursor-back", "pan-back"],
      "Shift+←": ["cursor-left-far", "orbit-left"],
      "Shift+→": ["cursor-right-far", "orbit-right"],
      "Shift+↑": ["cursor-forward-far", "tilt-down"],
      "Shift+↓": ["cursor-back-far", "tilt-up"],
      "]": ["select-next", "throttle-up"],
      "[": ["select-previous", "throttle-down"],
    });
  });

  it("says where each command on a shared arrow key works, except the cursor moves, which answer by default", () => {
    const arrows = COMMANDS.filter((spec) => spec.keys.some(({ key }) => key.startsWith("Arrow")));
    expect(
      arrows.filter((spec) => spec.where === undefined).every(({ id }) => id.startsWith("cursor-")),
    ).toBe(true);
  });

  it("routes a shared chord to the first command that would act, and to the first bound when none would", () => {
    expect([
      commandForKey(press("ArrowLeft"), false, anyEnabled),
      commandForKey(press("ArrowLeft"), false, panOnly),
      commandForKey(press("ArrowLeft"), false, noneEnabled),
    ]).toEqual([{ id: "nudge-left" }, { id: "pan-left" }, { id: "nudge-left" }]);
    expect(
      commandForKey(press("ArrowLeft", { shiftKey: true }), false, (id) => id === "orbit-left"),
    ).toEqual({ id: "orbit-left" });
  });

  it.each<[string, KeyInput, CommandId | null]>([
    ["Cmd+Shift+Z as macOS reports it", press("z", { metaKey: true, shiftKey: true }), "redo"],
    ["Ctrl+Shift+Z with the letter shifted", press("Z", { ctrlKey: true, shiftKey: true }), "redo"],
    ["Ctrl+Z", press("z", { ctrlKey: true }), "undo"],
    ["Cmd+Z", press("z", { metaKey: true }), "undo"],
    ["? typed with Shift", press("?", { shiftKey: true }), "show-shortcuts"],
    ["+ typed with Shift", press("+", { shiftKey: true }), "zoom-in"],
    ["R with Caps Lock", press("R"), "rotate"],
    ["Shift+R", press("R", { shiftKey: true }), "rotate-back"],
    ["Ctrl+R stays the browser's reload", press("r", { ctrlKey: true }), null],
    ["Ctrl+C", press("c", { ctrlKey: true }), "copy"],
    ["C alone", press("c"), "centre"],
    ["Cmd+V", press("v", { metaKey: true }), "paste"],
    ["Ctrl+G", press("g", { ctrlKey: true }), "group"],
    ["Cmd+Shift+G as macOS reports it", press("g", { metaKey: true, shiftKey: true }), "ungroup"],
    [
      "Ctrl+Shift+G with the letter shifted",
      press("G", { ctrlKey: true, shiftKey: true }),
      "ungroup",
    ],
    ["Shift+G", press("G", { shiftKey: true }), "cycle-fill-grid"],
    ["Alt+T", press("t", { altKey: true }), null],
    ["Arrow", press("ArrowLeft"), "nudge-left"],
    ["Shift+Arrow", press("ArrowLeft", { shiftKey: true }), "cursor-left-far"],
    ["P", press("p"), "toggle-plan-view"],
    ["Z alone draws zones", press("z"), "zone-tool"],
    ["N", press("n"), "label-tool"],
    ["Shift+U draws saved rulers", press("U", { shiftKey: true }), "ruler-tool"],
    ["U alone still measures", press("u"), "measure"],
    ["a digit", press("7"), "pick-slot"],
  ])("maps %s", (_, input, expected) => {
    expect(commandForKey(input, false, anyEnabled)?.id ?? null).toBe(expected);
  });

  it("tells the hotbar which slot a digit picks, and carries no slot for any other command", () => {
    expect(commandForKey(press("1"), false, anyEnabled)).toEqual({ id: "pick-slot", slot: 0 });
    expect(commandForKey(press("9"), false, anyEnabled)).toEqual({ id: "pick-slot", slot: 8 });
    expect(commandForKey(press("z", { ctrlKey: true }), false, anyEnabled)).toEqual({
      id: "undo",
    });
  });

  it("leaves keys alone while the user types in a field", () => {
    expect(commandForKey(press("r"), true, anyEnabled)).toBeNull();
    expect(commandForKey(press("3"), true, anyEnabled)).toBeNull();
    expect(commandForKey(press("Backspace"), true, anyEnabled)).toBeNull();
    expect(commandForKey(press("z", { ctrlKey: true }), true, anyEnabled)).toBeNull();
    expect(commandForKey(press("/"), true, anyEnabled)).toBeNull();
  });

  it("gives a field nobody has typed in undo, redo and save, and no other key", () => {
    expect([
      fromUntouchedField("z", { ctrlKey: true }),
      fromUntouchedField("z", { ctrlKey: true, shiftKey: true }),
      fromUntouchedField("y", { ctrlKey: true }),
    ]).toEqual(["undo", "redo", "redo"]);
    expect([
      fromUntouchedField("a", { ctrlKey: true }),
      fromUntouchedField("d", { ctrlKey: true }),
      fromUntouchedField("s", { ctrlKey: true }),
      fromUntouchedField("Backspace"),
      fromUntouchedField("3"),
    ]).toEqual([null, null, "save", null, null]);
  });

  it("still opens and closes the palette with Cmd+K or Ctrl+K from a field", () => {
    expect(commandForKey(press("k", { metaKey: true }), true, anyEnabled)?.id).toBe("open-palette");
    expect(commandForKey(press("k", { ctrlKey: true }), true, anyEnabled)?.id).toBe("open-palette");
  });

  it.each([
    [{ key: "z", mod: true, shift: true }, "⌘⇧Z", "Ctrl+Shift+Z"],
    [{ key: "Escape" }, "Esc", "Esc"],
    [{ key: "?" }, "?", "?"],
    [{ key: "ArrowUp", shift: true }, "⇧↑", "Shift+↑"],
    [{ key: "PageUp", shift: true }, "⇧Page Up", "Shift+Page Up"],
    [{ key: "Home" }, "Home", "Home"],
  ])("labels %o per platform", (chord, mac, other) => {
    expect(chordText(chord, "mac")).toBe(mac);
    expect(chordText(chord, "other")).toBe(other);
  });
});

const MAX_LDU_PER_S = 400;

function play(patch: Partial<PlaySnapshot>): PlaySnapshot {
  return {
    status: "running",
    missing: null,
    error: null,
    notice: null,
    refusedThrows: 0,
    trains: [],
    driven: 0,
    vehicles: 1,
    trainLengthLdu: 0,
    maxSpeedLduPerS: MAX_LDU_PER_S,
    targetLduPerS: 0,
    speedLduPerS: 0,
    direction: 1,
    derailSpeedLduPerS: 0,
    bogiesOffTrack: 0,
    heldBy: null,
    trainXLdu: 0,
    trainZLdu: 0,
    switches: [],
    stations: [],
    signals: [],
    choosingSignals: false,
    markingStations: false,
    stationsNotice: null,
    autopilot: "off",
    openEnds: 0,
    derailAtOpenEnds: false,
    camera: "follow",
    tick: 0,
    routable: false,
    ...patch,
  };
}

const PLAY_COMMANDS: ReadonlyArray<PlayCommandId> = [
  "play",
  "throttle-up",
  "throttle-down",
  "stop-train",
  "rerail",
];

describe("play commands", () => {
  it.each<[string, PlaySnapshot, ReadonlyArray<PlayCommandId>]>([
    ["idle", play({ status: "idle" }), ["play"]],
    ["loading the train", play({ status: "loading" }), ["play"]],
    ["running, stopped", play({}), ["play", "throttle-up", "throttle-down", "stop-train"]],
    [
      "running forward",
      play({ targetLduPerS: 200, speedLduPerS: 150 }),
      ["play", "throttle-up", "throttle-down", "stop-train"],
    ],
    [
      "at full throttle forward",
      play({ targetLduPerS: MAX_LDU_PER_S, speedLduPerS: MAX_LDU_PER_S }),
      ["play", "throttle-down", "stop-train"],
    ],
    [
      "at full throttle backward",
      play({ targetLduPerS: -MAX_LDU_PER_S, speedLduPerS: MAX_LDU_PER_S }),
      ["play", "throttle-up", "stop-train"],
    ],
    ["derailed", play({ derailSpeedLduPerS: 400 }), ["play", "rerail"]],
  ])("enables only the ones that would act while %s", (_, snapshot, enabled) => {
    expect(PLAY_COMMANDS.filter((id) => playCommandEnabled(id, snapshot))).toEqual(enabled);
  });

  it("leaves only camera, play, showcase, shell and tool commands live while a train runs", () => {
    expect(COMMANDS.map((spec) => spec.id).filter((id) => !runsDuringPlay(id))).toEqual([
      "cancel",
      "pick-slot",
      "cycle-fill-grid",
      "rotate",
      "rotate-back",
      "flip-switch",
      "next-connector",
      "extend-straight",
      "extend-left",
      "extend-right",
      "extend-preview",
      "close-zone",
      "cursor-commit",
      "next-track-choice",
      "previous-track-choice",
      "close-track-loop",
      "toggle-smart-track",
      "raise-track",
      "lower-track",
      "raise-track-brick",
      "lower-track-brick",
      "down-to-table",
      "delete",
      "clear-rulers",
      "select-all",
      "pick-track-only",
      "pick-models-only",
      "select-one-side",
      "throw-switch",
      "duplicate",
      "copy",
      "paste",
      "group",
      "ungroup",
      "undo",
      "redo",
      "nudge-left",
      "nudge-right",
      "nudge-forward",
      "nudge-back",
      "cursor-left",
      "cursor-right",
      "cursor-forward",
      "cursor-back",
      "cursor-left-far",
      "cursor-right-far",
      "cursor-forward-far",
      "cursor-back-far",
      "select-next",
      "select-previous",
      "toggle-placement-mode",
    ]);
  });
});

function readyEditor(): EditorSnapshot {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  return { ...container.get(EDITOR).snapshot(), status: "ready" };
}

describe("file commands", () => {
  const FILE_COMMANDS: ReadonlyArray<CommandId> = [
    "new-world",
    "open-world",
    "show-starters",
    "import-model",
    "import-layout",
    "open-club-folder",
    "import-bluebrick",
    "add-to-world",
    "import-world",
    "export-world",
    "open-plan",
    "world-versions",
    "open-plan",
  ];
  const ready: EditorSnapshot = {
    ...readyEditor(),
    world: {
      id: "w1",
      name: "World 1",
      placements: 0,
      track: 0,
      shards: 0,
      save: "saved",
      pinnedBundleVersion: "",
      openMs: 0,
      newerStations: false,
    },
  };
  const live = (snapshot: EditorSnapshot, running?: PlaySnapshot): ReadonlyArray<CommandId> =>
    FILE_COMMANDS.filter((id) => commandEnabled(id, snapshot, running));

  it("opens no other world in Play, but still exports the current world", () => {
    const allowed = ["import-model", "import-layout", "open-club-folder", "export-world"];
    expect([
      live(ready),
      live(ready, play({ status: "idle" })),
      ...(["waiting", "loading", "running", "empty", "error"] as const).map((status) =>
        live(ready, play({ status })),
      ),
    ]).toEqual([FILE_COMMANDS, FILE_COMMANDS, allowed, allowed, allowed, allowed, allowed]);
  });

  it("saves a plan file only while a plan is open, in a read-only tab and under a running train too", () => {
    const planned = { ...ready, activePlan: "plan-1" };
    expect([
      commandEnabled("save-plan", ready),
      commandEnabled("save-plan", planned),
      commandEnabled("save-plan", { ...planned, readOnly: true }),
      commandEnabled("save-plan", planned, play({})),
    ]).toEqual([false, true, true, true]);
  });

  it("still exports the open world once the editor has stopped, when nothing else can get its edits out, and exports nothing while it loads", () => {
    expect([
      live({ ...ready, status: "stopped", error: "Error: WebGL2 context lost" }),
      live({ ...ready, status: "error", startNotice: "engine" }),
      live({ ...ready, status: "loading" }),
      live({ ...ready, status: "stopped", world: null }),
      live({ ...ready, status: "error", startNotice: "engine", world: null }),
    ]).toEqual([["export-world"], ["export-world"], [], [], []]);
    expect([
      commandEnabled("export-ldraw", {
        ...ready,
        status: "stopped",
        error: "Error: WebGL2 context lost",
      }),
      commandEnabled("export-ldraw", { ...ready, status: "error", startNotice: "engine" }),
      commandEnabled("export-ldraw", { ...ready, status: "loading" }),
      commandEnabled("export-ldraw", { ...ready, status: "stopped", world: null }),
      commandEnabled("export-ldraw", {
        ...ready,
        status: "error",
        startNotice: "engine",
        world: null,
      }),
    ]).toEqual([true, true, false, false, false]);
  });

  it("saves a plan file only while a plan is open, in a read-only tab and under a running train too", () => {
    const planned = { ...ready, activePlan: "plan-1" };
    expect([
      commandEnabled("save-plan", ready),
      commandEnabled("save-plan", planned),
      commandEnabled("save-plan", { ...planned, readOnly: true }),
      commandEnabled("save-plan", planned, play({})),
    ]).toEqual([false, true, true, true]);
  });

  it("keeps a world that can't be stored from making or opening another, and a read-only tab from changing its own", () => {
    expect([live({ ...ready, storageError: "full" }), live({ ...ready, readOnly: true })]).toEqual([
      FILE_COMMANDS.filter(
        (id) => id !== "new-world" && id !== "open-world" && id !== "world-versions",
      ),
      FILE_COMMANDS.filter(
        (id) =>
          id !== "import-model" &&
          id !== "import-layout" &&
          id !== "open-club-folder" &&
          id !== "add-to-world" &&
          id !== "open-plan",
      ),
    ]);
  });

  it("refuses to add a second member's file while one is still being read, saying an import is still running", () => {
    const reading = { ...ready, openingFile: { file: "adas-shed.brr.zip", model: null } };
    expect([live(reading), commandBlocker("add-to-world", reading)?.reason.code]).toEqual([
      FILE_COMMANDS.filter((id) => id !== "add-to-world"),
      REASON.importRunning,
    ]);
  });
});

it.each<[EditorSnapshot["status"], string]>([
  ["loading", "the editor is still loading"],
  ["stopped", "the editor isn't running; reload the page"],
  ["error", "the editor isn't running; reload the page"],
])("a command refused while the editor is %s says %s", (status, said) => {
  const snapshot: EditorSnapshot = { ...readyEditor(), status };
  const blocks = (["import-model", "new-world", "save-picture", "undo"] as const).map((id) =>
    commandBlocker(id, snapshot),
  );

  expect(blocks.map((block) => (block === null ? null : reasonText(block.reason)))).toEqual(
    blocks.map(() => said),
  );
});

describe("showcase view keys", () => {
  const ready = readyEditor();
  const acting = (input: KeyInput, showcase: boolean): CommandId | null => {
    const enabled = (id: CommandId): boolean => commandEnabled(id, ready, undefined, showcase);
    const match = commandForKey(input, false, enabled);
    return match !== null && enabled(match.id) ? match.id : null;
  };

  it.each<[string, KeyInput, CommandId | null, CommandId | null]>([
    ["Esc", press("Escape"), "select-tool", "leave-showcase"],
    ["H", press("h"), "toggle-showcase", "toggle-showcase"],
    ["U", press("u"), "measure", null],
    ["B", press("b"), "draw-tables", null],
    ["N", press("n"), "label-tool", null],
    ["J", press("j"), "toggle-joins", null],
    ["#", press("#"), "toggle-grid", null],
    ["a digit", press("1"), "pick-slot", null],
    ["an arrow", press("ArrowLeft"), "cursor-left", "pan-left"],
    ["Shift+arrow", press("ArrowLeft", { shiftKey: true }), "cursor-left-far", "orbit-left"],
    ["Home", press("Home"), "fit-all", "fit-all"],
    ["P", press("p"), "toggle-plan-view", "toggle-plan-view"],
    ["Shift+P", press("P", { shiftKey: true }), "play", "play"],
    ["?", press("?", { shiftKey: true }), "show-shortcuts", "show-shortcuts"],
  ])(
    "%s acts as %s in the editor and as %s in the showcase view, where only looking, playing and leaving answer",
    (_, input, editing, showcase) => {
      expect([acting(input, false), acting(input, true)]).toEqual([editing, showcase]);
    },
  );
});

const LAYING_ON: ReadonlyArray<CommandId> = [
  "extend-straight",
  "extend-right",
  "extend-preview",
  "extend-left",
];

function drawing(track: Partial<TrackView>): EditorSnapshot {
  return {
    ...readyEditor(),
    mode: "track",
    track: { openEnds: 0, held: null, drag: null, extend: null, ...track } as TrackView,
  };
}

function answers(snapshot: EditorSnapshot): ReadonlyArray<string> {
  return [
    ...new Set(
      LAYING_ON.map((id) => {
        const block = commandBlocker(id, snapshot);
        return block ? reasonText(block.reason) : "acts";
      }),
    ),
  ];
}

describe("the keys that lay on from a track end", () => {
  it("say what to do instead when there is no end to lay on from: start a line on a table with no open end, put a held piece down, finish a drag, and outside the track tool press T", () => {
    expect({
      noOpenEnd: answers(drawing({})),
      holding: answers(drawing({ openEnds: 2, held: {} as TrackPieceView })),
      dragging: answers(drawing({ openEnds: 2, drag: {} as TrackDragView })),
      endsToPick: answers(drawing({ openEnds: 2 })),
      selecting: answers({ ...drawing({ openEnds: 2 }), mode: "select" }),
    }).toEqual({
      noOpenEnd: [
        "there's no open track end: drag across the table to lay track, or pick a track piece from the library",
      ],
      holding: ["put the held piece down first: press Esc"],
      dragging: ["finish the drag first"],
      endsToPick: [
        "acts",
        "drag across the table to lay track, or click an open end's arrow to extend it",
      ],
      selecting: ["no open track end is picked: press T and point at an end"],
    });
  });
});
