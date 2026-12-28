import type { PlacementKey } from "@brr/domain";
import { BRICK_LDU, PLATE_LDU, STUD_LDU } from "@brr/math";
import { reasonFor, type OutcomeStatus, type Reason, type Subject } from "@brr/schema/outcome";
import type { GroundDirection, IEditorCamera } from "../camera/editor-camera.ts";
import type { EditorSnapshot, IEditor, SelectKinds } from "../edit/editor.ts";
import { defaultTrackTool } from "../edit/track-edit-session.ts";
import { readOnlyReason } from "../edit/world-session.ts";
import { placementModeSwitchEnabled, togglePlacementMode } from "../edit/placement-mode.ts";
import type { LatticeCell } from "../input/keyboard-aim.ts";
import { inPlay, type ITrainPlay, type PlaySnapshot } from "../play/train-play.ts";
import { KEY_FOR_SLOT } from "./hotbar.ts";
import { chordMatches, type KeyChord, type KeyInput } from "./key-chord.ts";
import type { ShellMode } from "./shell-mode.ts";
import { REASON, type ReasonCode } from "../outcomes/outcome-codes.ts";
import {
  reportRefused,
  reportUnchanged,
  type IOutcomes,
  type ReportedOutcome,
} from "../outcomes/outcome-channel.ts";
import type { OutcomeAction } from "../outcomes/outcome-text.ts";

type NudgeId = "nudge-left" | "nudge-right" | "nudge-forward" | "nudge-back";

type CursorMoveId =
  | "cursor-left"
  | "cursor-right"
  | "cursor-forward"
  | "cursor-back"
  | "cursor-left-far"
  | "cursor-right-far"
  | "cursor-forward-far"
  | "cursor-back-far";

export type EditorActionId =
  | "cancel"
  | "select-tool"
  | "draw-track"
  | "measure"
  | "draw-tables"
  | "zone-tool"
  | "label-tool"
  | "ruler-tool"
  | "legend-tool"
  | "clear-rulers"
  | "close-zone"
  | "cycle-fill-grid"
  | "rotate"
  | "rotate-back"
  | "flip-switch"
  | "next-connector"
  | "extend-straight"
  | "extend-left"
  | "extend-right"
  | "extend-preview"
  | "next-track-choice"
  | "previous-track-choice"
  | "close-track-loop"
  | "toggle-smart-track"
  | "raise-track"
  | "lower-track"
  | "raise-track-brick"
  | "lower-track-brick"
  | "down-to-table"
  | "delete"
  | "select-all"
  | "pick-track-only"
  | "pick-models-only"
  | "select-one-side"
  | "throw-switch"
  | "duplicate"
  | "copy"
  | "paste"
  | "group"
  | "ungroup"
  | "undo"
  | "redo"
  | "save"
  | NudgeId
  | CursorMoveId
  | "cursor-commit"
  | "select-next"
  | "select-previous"
  | "focus"
  | "fit-all"
  | "toggle-plan-view"
  | "centre"
  | "pan-left"
  | "pan-right"
  | "pan-forward"
  | "pan-back"
  | "orbit-left"
  | "orbit-right"
  | "tilt-down"
  | "tilt-up"
  | "zoom-in"
  | "zoom-out"
  | "toggle-joins"
  | "toggle-builder-colours"
  | "toggle-grid"
  | "toggle-shadows"
  | "toggle-placement-mode"
  | "cycle-tier"
  | "measure-frames";

type ShellModeCommandId = `${ShellMode}-mode`;

export type ImportCommandId = "import-model" | "import-layout" | "open-club-folder";

const WORLD_COMMANDS = [
  "new-world",
  "open-world",
  "show-starters",
  "import-bluebrick",
  "add-to-world",
  "import-world",
  "export-world",
  "open-plan",
  "save-plan",
  "world-versions",
  "prepare-offline",
  "export-ldraw",
  "open-plan",
  "save-plan",
] as const;

export type WorldCommandId = (typeof WORLD_COMMANDS)[number];

export type FileCommandId = ImportCommandId | WorldCommandId;

export type ShellCommandId =
  | "show-shortcuts"
  | "show-accessibility"
  | "open-palette"
  | "show-layers"
  | "show-layout-objects"
  | "print-sheets"
  | FileCommandId
  | ShellModeCommandId;

export type PlayCommandId = "play" | "throttle-up" | "throttle-down" | "stop-train" | "rerail";

export type ShowcaseCommandId =
  | "toggle-showcase"
  | "leave-showcase"
  | "save-picture"
  | "save-picture-2x";

export type CommandId =
  | EditorActionId
  | ShellCommandId
  | PlayCommandId
  | ShowcaseCommandId
  | "pick-slot";

export type CommandGroup = "File" | "Tools" | "Edit" | "View" | "Play" | "Help";

export interface CommandSpec {
  readonly id: CommandId;
  readonly title: string;
  readonly where?: string;
  readonly rowTitle?: string;
  readonly dev?: boolean;
  readonly group: CommandGroup;
  readonly keys: ReadonlyArray<KeyChord>;
  readonly keywords?: string;
  readonly whileTyping?: boolean;
  readonly inUntouchedField?: boolean;
  readonly repeats?: boolean;
  readonly claimsKey?: boolean;
}

export type CommandMatch =
  | { readonly id: Exclude<CommandId, "pick-slot"> }
  | { readonly id: "pick-slot"; readonly slot: number };

export interface PointerGesture {
  readonly gesture: string;
  readonly action: string;
}

export const COMMAND_GROUPS: ReadonlyArray<CommandGroup> = [
  "File",
  "Tools",
  "Edit",
  "View",
  "Play",
  "Help",
];

export const PLAY_THROTTLE_STEP_LDU_PER_S = 40;
const FAR_STUDS = 8;
const LOOKING_ONLY = "in Play and Showcase";
const LOOKING_OR_SELECTED = "in Play and Showcase, or with a selection";
const SELECTED_ONLY = "with a selection";

interface CursorMove {
  readonly id: CursorMoveId;
  readonly title: string;
  readonly key: string;
  readonly shift: boolean;
  readonly rightPx: number;
  readonly downPx: number;
  readonly studs: number;
}

const CURSOR_MOVES: ReadonlyArray<CursorMove> = [
  {
    id: "cursor-left",
    title: "Cursor left",
    key: "ArrowLeft",
    shift: false,
    rightPx: -1,
    downPx: 0,
    studs: 1,
  },
  {
    id: "cursor-right",
    title: "Cursor right",
    key: "ArrowRight",
    shift: false,
    rightPx: 1,
    downPx: 0,
    studs: 1,
  },
  {
    id: "cursor-forward",
    title: "Cursor up",
    key: "ArrowUp",
    shift: false,
    rightPx: 0,
    downPx: -1,
    studs: 1,
  },
  {
    id: "cursor-back",
    title: "Cursor down",
    key: "ArrowDown",
    shift: false,
    rightPx: 0,
    downPx: 1,
    studs: 1,
  },
  {
    id: "cursor-left-far",
    title: `Cursor ${FAR_STUDS} studs left`,
    key: "ArrowLeft",
    shift: true,
    rightPx: -1,
    downPx: 0,
    studs: FAR_STUDS,
  },
  {
    id: "cursor-right-far",
    title: `Cursor ${FAR_STUDS} studs right`,
    key: "ArrowRight",
    shift: true,
    rightPx: 1,
    downPx: 0,
    studs: FAR_STUDS,
  },
  {
    id: "cursor-forward-far",
    title: `Cursor ${FAR_STUDS} studs up`,
    key: "ArrowUp",
    shift: true,
    rightPx: 0,
    downPx: -1,
    studs: FAR_STUDS,
  },
  {
    id: "cursor-back-far",
    title: `Cursor ${FAR_STUDS} studs down`,
    key: "ArrowDown",
    shift: true,
    rightPx: 0,
    downPx: 1,
    studs: FAR_STUDS,
  },
];

const CURSOR_MOVE_BY_ID: ReadonlyMap<CommandId, CursorMove> = new Map(
  CURSOR_MOVES.map((move) => [move.id, move]),
);

export function drivesKeyboardCursor(id: CommandId): boolean {
  return id === "cursor-commit" || CURSOR_MOVE_BY_ID.has(id);
}

const HELD_PART_KEYS: ReadonlySet<CommandId> = new Set<CommandId>([
  ...CURSOR_MOVES.map(({ id }) => id),
  "rotate",
  "rotate-back",
  "pick-slot",
  "draw-track",
]);

export function drivesHeldPart(id: CommandId): boolean {
  return HELD_PART_KEYS.has(id);
}

const PLATES_PER_BRICK = BRICK_LDU / PLATE_LDU;

export const COMMANDS: ReadonlyArray<CommandSpec> = [
  {
    id: "new-world",
    title: "New world…",
    group: "File",
    keys: [],
    keywords: "create start blank empty layout table name",
  },
  {
    id: "open-world",
    title: "Open a world…",
    group: "File",
    keys: [],
    keywords: "switch load saved worlds list delete recent browse",
  },
  {
    id: "show-starters",
    title: "Starter worlds…",
    group: "File",
    keys: [],
    keywords: "example sample template welcome begin town station loop",
  },
  {
    id: "import-model",
    title: "Import a model file…",
    group: "File",
    keys: [{ key: "o", mod: true }],
    keywords: "open upload ldraw ldr mpd studio io file my own moc bring add",
  },
  {
    id: "import-layout",
    title: "Import an LDraw file as a layout…",
    group: "File",
    keys: [],
    keywords: "open upload ldraw ldr mpd submodels layout file",
  },
  {
    id: "open-club-folder",
    title: "Open a club folder…",
    group: "File",
    keys: [],
    keywords: "club library folder directory members shared lug modules kits",
  },
  {
    id: "import-bluebrick",
    title: "Import a BlueBrick map…",
    group: "File",
    keys: [],
    keywords: "bbm bluebrick map plan open layout file",
  },
  {
    id: "add-to-world",
    title: "Add a world or plan file to this world…",
    group: "File",
    keys: [],
    keywords: "brr zip brrplan member club merge paste combine module",
  },
  {
    id: "import-world",
    title: "Import a world (.brr.zip)…",
    group: "File",
    keys: [],
    keywords: "brr zip archive restore backup open file",
  },
  {
    id: "open-plan",
    title: "Open a plan file (.brrplan.zip)…",
    group: "File",
    keys: [],
    keywords: "brrplan zip archive plan table room load import file",
  },
  {
    id: "export-world",
    title: "Export the world (.brr.zip)",
    group: "File",
    keys: [],
    keywords: "brr zip archive download backup share save copy file",
  },
  {
    id: "save-plan",
    title: "Save the plan file (.brrplan.zip)",
    group: "File",
    keys: [],
    keywords: "brrplan zip archive plan table room download export share file",
  },
  {
    id: "world-versions",
    title: "Versions…",
    group: "File",
    keys: [],
    keywords: "version snapshot compare diff changes history backup revision",
  },
  {
    id: "prepare-offline",
    title: "Prepare for offline use…",
    group: "File",
    keys: [],
    keywords: "offline show day download library ready missing retry no internet connection",
  },
  {
    id: "export-ldraw",
    title: "Export the layout as LDraw (.mpd)",
    group: "File",
    keys: [],
    keywords: "ldraw ldr mpd studio ldcad export download share layout file",
  },
  {
    id: "save-plan",
    title: "Save the plan file (.brrplan.zip)",
    group: "File",
    keys: [],
    keywords: "brrplan zip archive plan table room download export share file",
  },
  {
    id: "cancel",
    title: "Cancel",
    group: "Tools",
    keys: [{ key: "Escape" }],
    keywords: "abort escape drop undo drag paste",
  },
  {
    id: "select-tool",
    title: "Select tool",
    group: "Tools",
    keys: [{ key: "Escape" }],
    keywords: "cancel stop escape deselect pointer placing clear",
  },
  {
    id: "pick-slot",
    title: "Hotbar slot",
    group: "Tools",
    keys: KEY_FOR_SLOT,
  },
  {
    id: "draw-track",
    title: "Draw track",
    group: "Tools",
    keys: [{ key: "t" }],
    keywords: "rail train lay 9v",
  },
  {
    id: "measure",
    title: "Measure",
    group: "Tools",
    keys: [{ key: "u" }],
    keywords: "ruler distance length dimension tape size studs cm",
  },
  {
    id: "draw-tables",
    title: "Draw tables",
    group: "Tools",
    keys: [{ key: "b" }],
    keywords: "table board room plan size studs cm resize edge corner",
  },
  {
    id: "zone-tool",
    title: "Zones",
    group: "Tools",
    keys: [{ key: "z" }],
    keywords: "area region reserve paint mark note polygon outline rectangle corners",
  },
  {
    id: "label-tool",
    title: "Labels",
    group: "Tools",
    keys: [{ key: "n" }],
    keywords: "text note name caption annotate write",
  },
  {
    id: "ruler-tool",
    title: "Rulers",
    group: "Tools",
    keys: [{ key: "u", shift: true }],
    keywords: "dimension distance measure saved attach note snap",
  },
  {
    id: "legend-tool",
    title: "Legend",
    group: "Tools",
    keys: [{ key: "n", shift: true }],
    keywords: "key colours colors zones swatch note explain",
  },
  {
    id: "cycle-fill-grid",
    title: "Fill spacing (own size, 8, 16, 32 studs)",
    group: "Edit",
    keys: [{ key: "g", shift: true }],
    keywords: "fill area tile repeat paint grid step pitch",
  },
  {
    id: "rotate",
    title: "Rotate",
    group: "Edit",
    keys: [{ key: "r" }],
    keywords: "turn spin quarter 90",
  },
  {
    id: "rotate-back",
    title: "Rotate the other way",
    group: "Edit",
    keys: [{ key: "r", shift: true }],
    keywords: "turn spin quarter 90 back reverse counter anticlockwise",
  },
  {
    id: "flip-switch",
    title: "Swap switch hand",
    group: "Edit",
    keys: [{ key: "x" }],
    keywords: "mirror flip turnout points hand",
  },
  {
    id: "next-connector",
    title: "Next end",
    group: "Edit",
    keys: [{ key: "q" }],
    keywords: "cycle swing connector reverse curve hand attach track piece",
  },
  {
    id: "extend-straight",
    title: "Lay straight",
    group: "Edit",
    keys: [{ key: "w" }],
    keywords: "append extend next piece forward rail",
  },
  {
    id: "extend-left",
    title: "Lay left curve",
    group: "Edit",
    keys: [{ key: "a" }],
    keywords: "append extend next piece turn bend rail",
  },
  {
    id: "extend-right",
    title: "Lay right curve",
    group: "Edit",
    keys: [{ key: "d" }],
    keywords: "append extend next piece turn bend rail",
  },
  {
    id: "extend-preview",
    title: "Lay previewed piece",
    group: "Edit",
    keys: [{ key: "Enter" }],
    keywords: "append extend again repeat close loop join complete",
  },
  {
    id: "close-zone",
    title: "Close zone",
    group: "Edit",
    keys: [{ key: "Enter" }],
    keywords: "finish polygon complete corners",
  },
  {
    id: "cursor-commit",
    title: "Place or select at the keyboard cursor",
    group: "Edit",
    keys: [{ key: "Enter" }],
    keywords: "keyboard cursor place drop select here enter",
  },
  {
    id: "next-track-choice",
    title: "Next track choice",
    group: "Edit",
    keys: [{ key: "." }],
    keywords: "cycle option piece join",
  },
  {
    id: "previous-track-choice",
    title: "Previous track choice",
    group: "Edit",
    keys: [{ key: "," }],
    keywords: "cycle option piece join back",
  },
  {
    id: "close-track-loop",
    title: "Close nearest gap",
    group: "Edit",
    keys: [{ key: "o" }],
    keywords: "close loop gap join complete oval circuit ends",
  },
  {
    id: "toggle-smart-track",
    title: "Smart track",
    group: "Edit",
    keys: [{ key: "s" }],
    keywords: "crossing switch turnout crossover junction diamond",
  },
  {
    id: "raise-track",
    title: "Raise track a plate",
    rowTitle: "Raise or lower track a plate",
    group: "Edit",
    keys: [{ key: "PageUp" }],
    keywords: "height elevation raise bridge viaduct ramp up",
    repeats: true,
  },
  {
    id: "lower-track",
    title: "Lower track a plate",
    rowTitle: "Raise or lower track a plate",
    group: "Edit",
    keys: [{ key: "PageDown" }],
    keywords: "height elevation lower ramp down",
    repeats: true,
  },
  {
    id: "raise-track-brick",
    title: "Raise track a brick",
    rowTitle: "Raise or lower track a brick",
    group: "Edit",
    keys: [{ key: "PageUp", shift: true }],
    keywords: "height elevation raise bridge viaduct",
    repeats: true,
  },
  {
    id: "lower-track-brick",
    title: "Lower track a brick",
    rowTitle: "Raise or lower track a brick",
    group: "Edit",
    keys: [{ key: "PageDown", shift: true }],
    keywords: "height elevation lower",
    repeats: true,
  },
  {
    id: "down-to-table",
    title: "Down to the table",
    group: "Edit",
    keys: [{ key: "End" }],
    keywords: "descend downhill ramp down lower ground descent viaduct bridge",
  },
  {
    id: "delete",
    title: "Delete the selection",
    group: "Edit",
    keys: [{ key: "Delete" }, { key: "Backspace" }],
    keywords: "remove erase",
  },
  {
    id: "clear-rulers",
    title: "Clear rulers",
    group: "Edit",
    keys: [],
    keywords: "measure measurements",
  },
  {
    id: "select-all",
    title: "Select everything",
    group: "Edit",
    keys: [{ key: "a", mod: true }],
    keywords: "select all every whole layout everything",
    claimsKey: true,
  },
  {
    id: "pick-track-only",
    title: "Pick only track",
    group: "Edit",
    keys: [],
    keywords: "select filter track rails only box stretch oval without baseplates",
  },
  {
    id: "pick-models-only",
    title: "Pick only models",
    group: "Edit",
    keys: [],
    keywords: "select filter models sets baseplates buildings only without track",
  },
  {
    id: "select-one-side",
    title: "Select one side of a line",
    group: "Edit",
    keys: [],
    keywords: "select cut side half beyond line stretch split move apart",
  },
  {
    id: "throw-switch",
    title: "Throw switch",
    group: "Edit",
    keys: [],
    keywords: "lever points turnout branch",
  },
  {
    id: "duplicate",
    title: "Place more like the selection",
    group: "Edit",
    keys: [{ key: "d", mod: true }],
    keywords: "duplicate copy clone again pick",
    claimsKey: true,
  },
  {
    id: "copy",
    title: "Copy the selection",
    group: "Edit",
    keys: [{ key: "c", mod: true }],
    keywords: "clipboard group duplicate",
  },
  {
    id: "paste",
    title: "Paste",
    group: "Edit",
    keys: [{ key: "v", mod: true }],
    keywords: "clipboard group insert",
  },
  {
    id: "group",
    title: "Group",
    group: "Edit",
    keys: [{ key: "g", mod: true }],
    keywords: "group combine join nest bundle together selection",
  },
  {
    id: "ungroup",
    title: "Ungroup",
    group: "Edit",
    keys: [{ key: "g", mod: true, shift: true }],
    keywords: "ungroup split break apart separate",
  },
  {
    id: "undo",
    title: "Undo",
    group: "Edit",
    keys: [{ key: "z", mod: true }],
    keywords: "back revert",
    inUntouchedField: true,
    claimsKey: true,
    repeats: true,
  },
  {
    id: "save",
    title: "Save in this browser",
    group: "Edit",
    keys: [{ key: "s", mod: true }],
    keywords: "store keep autosave",
    whileTyping: true,
    claimsKey: true,
  },
  {
    id: "redo",
    title: "Redo",
    group: "Edit",
    keys: [
      { key: "z", mod: true, shift: true },
      { key: "y", mod: true },
    ],
    keywords: "again forward",
    inUntouchedField: true,
    claimsKey: true,
    repeats: true,
  },
  {
    id: "nudge-left",
    title: "Nudge left",
    where: SELECTED_ONLY,
    rowTitle: "Nudge",
    group: "Edit",
    keys: [{ key: "ArrowLeft" }],
    keywords: "nudge step shift arrow",
    repeats: true,
  },
  {
    id: "nudge-right",
    title: "Nudge right",
    where: SELECTED_ONLY,
    rowTitle: "Nudge",
    group: "Edit",
    keys: [{ key: "ArrowRight" }],
    keywords: "nudge step shift arrow",
    repeats: true,
  },
  {
    id: "nudge-forward",
    title: "Nudge up",
    where: SELECTED_ONLY,
    rowTitle: "Nudge",
    group: "Edit",
    keys: [{ key: "ArrowUp" }],
    keywords: "nudge step shift arrow",
    repeats: true,
  },
  {
    id: "nudge-back",
    title: "Nudge down",
    where: SELECTED_ONLY,
    rowTitle: "Nudge",
    group: "Edit",
    keys: [{ key: "ArrowDown" }],
    keywords: "nudge step shift arrow",
    repeats: true,
  },
  ...CURSOR_MOVES.map(({ id, title, key, shift, studs }): CommandSpec => ({
    id,
    title,
    rowTitle: studs === 1 ? "Move the cursor" : `Move the cursor ${studs} studs`,
    group: "Edit",
    keys: [shift ? { key, shift } : { key }],
    keywords: "keyboard cursor move aim lattice stud ghost arrow",
    repeats: true,
  })),
  {
    id: "select-next",
    title: "Select the next placement",
    group: "Edit",
    keys: [{ key: "]" }],
    keywords: "keyboard next cycle step tab placement model track",
    repeats: true,
  },
  {
    id: "select-previous",
    title: "Select the previous placement",
    group: "Edit",
    keys: [{ key: "[" }],
    keywords: "keyboard previous cycle step back placement model track",
    repeats: true,
  },
  {
    id: "build-mode",
    title: "Build mode",
    group: "View",
    keys: [],
    keywords: "mode edit lay place parts library tools inspector 3d",
  },
  {
    id: "plan-mode",
    title: "Plan mode",
    group: "View",
    keys: [],
    keywords: "mode check issues event print shopping bom tables sheets parts list 2d",
  },
  {
    id: "print-sheets",
    title: "Print sheets",
    group: "View",
    keys: [],
    keywords: "print pdf svg png sheet sheets download paper a3 a4 plan key table setup",
  },
  {
    id: "play-mode",
    title: "Play mode",
    group: "View",
    keys: [],
    keywords: "mode drive throttle train run cab",
  },
  {
    id: "focus",
    title: "Frame the selection",
    group: "View",
    keys: [{ key: "f" }],
    keywords: "focus zoom to fit",
  },
  {
    id: "fit-all",
    title: "Fit all",
    group: "View",
    keys: [{ key: "Home" }, { key: "f", shift: true }],
    keywords: "zoom extents home whole layout overview",
  },
  {
    id: "toggle-plan-view",
    title: "Toggle 2D plan",
    group: "View",
    keys: [{ key: "p" }],
    keywords: "plan top down 2d 3d orthographic overhead switch view",
  },
  {
    id: "centre",
    title: "Centre on cursor",
    group: "View",
    keys: [{ key: "c" }],
    keywords: "center look at",
  },
  {
    id: "pan-left",
    title: "Pan left",
    where: LOOKING_ONLY,
    rowTitle: "Pan",
    group: "View",
    keys: [{ key: "ArrowLeft" }],
    repeats: true,
  },
  {
    id: "pan-right",
    title: "Pan right",
    where: LOOKING_ONLY,
    rowTitle: "Pan",
    group: "View",
    keys: [{ key: "ArrowRight" }],
    repeats: true,
  },
  {
    id: "pan-forward",
    title: "Pan forward",
    where: LOOKING_ONLY,
    rowTitle: "Pan",
    group: "View",
    keys: [{ key: "ArrowUp" }],
    repeats: true,
  },
  {
    id: "pan-back",
    title: "Pan back",
    where: LOOKING_ONLY,
    rowTitle: "Pan",
    group: "View",
    keys: [{ key: "ArrowDown" }],
    repeats: true,
  },
  {
    id: "orbit-left",
    title: "Orbit left",
    where: LOOKING_OR_SELECTED,
    rowTitle: "Orbit",
    group: "View",
    keys: [{ key: "ArrowLeft", shift: true }],
    repeats: true,
  },
  {
    id: "orbit-right",
    title: "Orbit right",
    where: LOOKING_OR_SELECTED,
    rowTitle: "Orbit",
    group: "View",
    keys: [{ key: "ArrowRight", shift: true }],
    repeats: true,
  },
  {
    id: "tilt-down",
    title: "Tilt down",
    where: LOOKING_OR_SELECTED,
    rowTitle: "Orbit",
    group: "View",
    keys: [{ key: "ArrowUp", shift: true }],
    repeats: true,
  },
  {
    id: "tilt-up",
    title: "Tilt up",
    where: LOOKING_OR_SELECTED,
    rowTitle: "Orbit",
    group: "View",
    keys: [{ key: "ArrowDown", shift: true }],
    repeats: true,
  },
  {
    id: "zoom-in",
    title: "Zoom in",
    group: "View",
    keys: [{ key: "=" }, { key: "+" }],
    repeats: true,
  },
  { id: "zoom-out", title: "Zoom out", group: "View", keys: [{ key: "-" }], repeats: true },
  {
    id: "toggle-joins",
    title: "Show edges on the table",
    group: "View",
    keys: [{ key: "j" }],
    keywords: "toggle road joins edges open mismatch hide",
  },
  {
    id: "toggle-builder-colours",
    title: "Colour by builder",
    group: "View",
    keys: [],
    keywords: "toggle builder contributor owner colour color",
  },
  {
    id: "toggle-grid",
    title: "Show stud grid",
    group: "View",
    keys: [{ key: "#" }],
    keywords: "toggle grid ground table floor studs lines guides",
  },
  {
    id: "toggle-shadows",
    title: "Show shadows",
    group: "View",
    keys: [],
    keywords: "toggle shadows sun light shade depth quality performance",
  },
  {
    id: "toggle-showcase",
    title: "Showcase view",
    group: "View",
    keys: [{ key: "h" }],
    keywords:
      "show off present display clean photo picture screenshot hide panels overlays interface full canvas",
  },
  {
    id: "leave-showcase",
    title: "Leave the showcase view",
    group: "View",
    keys: [{ key: "Escape" }],
    keywords: "exit back editor panels showcase",
  },
  {
    id: "save-picture",
    title: "Save picture",
    group: "File",
    keys: [],
    keywords: "screenshot photo image png export snapshot share forum camera render",
  },
  {
    id: "save-picture-2x",
    title: "Save picture at 2×",
    group: "File",
    keys: [],
    keywords:
      "screenshot photo image png export snapshot share forum camera render large high resolution double",
  },
  {
    id: "toggle-placement-mode",
    title: "Precise placement",
    group: "Edit",
    keys: [{ key: "a" }],
    keywords: "snap magnet magnetic assist precise exact free toggle switch",
  },
  {
    id: "cycle-tier",
    title: "Cycle detail tier",
    dev: true,
    group: "View",
    keys: [{ key: "l" }],
    keywords: "lod level of detail near mid far voxel",
  },
  {
    id: "measure-frames",
    title: "Measure frame time",
    dev: true,
    group: "View",
    keys: [{ key: "m" }],
    keywords: "frame time performance benchmark gpu",
  },
  {
    id: "open-palette",
    title: "Find a part or command",
    group: "Help",
    keys: [{ key: "k", mod: true }, { key: "/" }],
    keywords: "search palette command quick open",
    whileTyping: true,
  },
  {
    id: "show-shortcuts",
    title: "Keyboard shortcuts",
    group: "Help",
    keys: [{ key: "?" }],
    keywords: "help keys hotkeys cheat sheet",
  },
  {
    id: "show-accessibility",
    title: "Accessibility",
    group: "Help",
    keys: [],
    keywords:
      "accessibility text size larger font contrast motion reduce animation vision display settings",
  },
  {
    id: "show-layout-objects",
    title: "Placed objects",
    group: "View",
    keys: [],
    keywords:
      "list objects browse layout table type screen reader keyboard accessibility select frame edit",
  },
  {
    id: "show-layers",
    title: "Layers",
    group: "View",
    keys: [],
    keywords: "layer hide show lock unlock visibility notes parts add rename",
  },
  {
    id: "play",
    title: "Run or leave play",
    group: "Play",
    keys: [{ key: "p", shift: true }],
  },
  {
    id: "throttle-up",
    title: "Throttle forward",
    rowTitle: "Throttle forward or back",
    group: "Play",
    keys: [{ key: "]" }],
  },
  {
    id: "throttle-down",
    title: "Throttle back",
    rowTitle: "Throttle forward or back",
    group: "Play",
    keys: [{ key: "[" }],
  },
  { id: "stop-train", title: "Stop or start the train", group: "Play", keys: [{ key: " " }] },
  { id: "rerail", title: "Rerail", group: "Play", keys: [{ key: "e" }] },
];

export const POINTER_GESTURES: ReadonlyArray<PointerGesture> = [
  { gesture: "Click", action: "Place or select" },
  { gesture: "Shift-click", action: "Add to or remove from selection" },
  { gesture: "Drag", action: "Lay track, or fill an area" },
  {
    gesture: "Drag from outside the selection",
    action:
      "Box select: rightward takes what's fully inside, leftward what it touches (Ctrl or Cmd adds)",
  },
  {
    gesture: "Drag a selected model or track piece",
    action: "Move the selection and what stands on it (Ctrl or Cmd leaves what's on it)",
  },
  { gesture: "Right-drag, or drag the Orbit button", action: "Orbit (pan in 2D)" },
  { gesture: "Shift-, Space- or middle-drag", action: "Pan" },
  { gesture: "Wheel, two-finger scroll or pinch", action: "Zoom toward what's under the pointer" },
  { gesture: "Alt and scroll", action: "Orbit" },
  { gesture: "Shift and scroll", action: "Pan (scroll pans instead when Scroll is set to Pan)" },
  { gesture: "Hold Alt (⌥ on a Mac)", action: "Toggle precise placement" },
  { gesture: "Double-click a track piece", action: "Select its run" },
  { gesture: "Shift-double-click a track piece", action: "Add joined track to selection" },
  { gesture: "Click a switch in Play or Draw track", action: "Throw it" },
];

const NUDGE_SCREEN: Readonly<Record<NudgeId, readonly [number, number]>> = {
  "nudge-left": [-1, 0],
  "nudge-right": [1, 0],
  "nudge-forward": [0, -1],
  "nudge-back": [0, 1],
};

export function nudgesSelection(id: CommandId): boolean {
  return Object.hasOwn(NUDGE_SCREEN, id);
}

const PAN_STEP_PX = 120;
const POINTER_SURFACE = new Float64Array(3);
const ORBIT_STEP_PX = 52;

const SPECS = new Map(COMMANDS.map((spec) => [spec.id, spec]));

export function commandSpec(id: CommandId): CommandSpec {
  const spec = SPECS.get(id);
  if (!spec) throw new Error(`no command ${id}`);
  return spec;
}

export function commandsForKey(
  input: KeyInput,
  typing: boolean,
  untouchedField = false,
): ReadonlyArray<CommandMatch> {
  const bound: CommandMatch[] = [];
  for (const spec of COMMANDS) {
    if (typing && !spec.whileTyping && !(untouchedField && spec.inUntouchedField)) continue;
    const keyIndex = spec.keys.findIndex(
      (chord) => (!typing || chord.mod === true) && chordMatches(chord, input),
    );
    if (keyIndex < 0) continue;
    const { id } = spec;
    bound.push(isHotbarCommand(id) ? { id, slot: keyIndex } : { id });
  }
  return bound;
}

export function commandForKey(
  input: KeyInput,
  typing: boolean,
  enabled: (id: CommandId) => boolean,
  untouchedField = false,
): CommandMatch | null {
  const bound = commandsForKey(input, typing, untouchedField);
  return bound.find((match) => enabled(match.id)) ?? bound[0] ?? null;
}

export function shellModeCommand(id: ShellCommandId): ShellMode | null {
  if (isWorldCommand(id)) return null;
  switch (id) {
    case "build-mode":
      return "build";
    case "plan-mode":
    case "print-sheets":
      return "plan";
    case "play-mode":
      return "play";
    case "show-shortcuts":
    case "show-accessibility":
    case "open-palette":
    case "show-layers":
    case "show-layout-objects":
    case "import-model":
    case "import-layout":
    case "open-club-folder":
      return null;
    default: {
      const unhandled: never = id;
      throw new Error(`unhandled shell command ${String(unhandled)}`);
    }
  }
}

const SHELL_COMMANDS: ReadonlySet<CommandId> = new Set<ShellCommandId>([
  "show-shortcuts",
  "show-accessibility",
  "open-palette",
  "show-layers",
  "show-layout-objects",
  "import-model",
  "import-layout",
  "open-club-folder",
  ...WORLD_COMMANDS,
  "build-mode",
  "plan-mode",
  "print-sheets",
  "play-mode",
]);

export function isShellCommand(id: CommandId): id is ShellCommandId {
  return SHELL_COMMANDS.has(id);
}

export function isImportCommand(id: CommandId): id is ImportCommandId {
  return id === "import-model" || id === "import-layout" || id === "open-club-folder";
}

function notReady(snapshot: EditorSnapshot): CommandBlock {
  return refused(snapshot.status === "loading" ? REASON.editorLoading : REASON.editorStopped);
}

function importBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  if (snapshot.status !== "ready") return notReady(snapshot);
  if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
  return snapshot.modelImport?.status === "importing" ? refused(REASON.importRunning) : null;
}

export function isFileCommand(id: CommandId): id is FileCommandId {
  return isImportCommand(id) || isWorldCommand(id);
}

function isWorldCommand(id: CommandId): id is WorldCommandId {
  return (WORLD_COMMANDS as ReadonlyArray<CommandId>).includes(id);
}

function worldBlocker(
  id: WorldCommandId,
  snapshot: EditorSnapshot,
  play: PlaySnapshot | undefined,
): CommandBlock | null {
  if (snapshot.world === null)
    return refused(
      snapshot.status === "stopped" || snapshot.status === "error"
        ? REASON.editorStopped
        : REASON.editorLoading,
    );
  const exporting = id === "export-world" || id === "export-ldraw";
  if (exporting && (snapshot.status === "stopped" || snapshot.status === "error")) return null;
  if (snapshot.status !== "ready") return notReady(snapshot);
  if (exporting) return null;
  if (id === "save-plan") return snapshot.activePlan === null ? refused(REASON.noPlan) : null;
  if (play !== undefined && inPlay(play.status)) return refused(REASON.playing);
  switch (id) {
    case "new-world":
    case "open-world":
    case "world-versions":
    case "prepare-offline":
      return snapshot.storageError === null ? null : refused(REASON.storageUnavailable);
    case "add-to-world":
      if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
      return snapshot.openingFile === null ? null : refused(REASON.importRunning);
    case "open-plan":
      return snapshot.readOnly ? refused(readOnlyReason(snapshot)) : null;
    case "import-bluebrick":
      return snapshot.modelImport?.status === "importing" ? refused(REASON.importRunning) : null;
    case "show-starters":
    case "import-world":
      return null;
    default: {
      const unhandled: never = id;
      throw new Error(`unhandled world command ${String(unhandled)}`);
    }
  }
}

export function isPlayCommand(id: CommandId): id is PlayCommandId {
  return (
    id === "play" ||
    id === "throttle-up" ||
    id === "throttle-down" ||
    id === "stop-train" ||
    id === "rerail"
  );
}

export function isHotbarCommand(id: CommandId): id is "pick-slot" {
  return id === "pick-slot";
}

export function isShowcaseCommand(id: CommandId): id is ShowcaseCommandId {
  return (
    id === "toggle-showcase" ||
    id === "leave-showcase" ||
    id === "save-picture" ||
    id === "save-picture-2x"
  );
}

export function commandActive(id: CommandId, snapshot: EditorSnapshot): boolean {
  if (id === "select-tool") return snapshot.mode === "select";
  if (id === "draw-track") return snapshot.mode === "track";
  if (id === "measure") return snapshot.mode === "measure";
  if (id === "draw-tables") return snapshot.mode === "table" && !snapshot.drawingAisles;
  if (id === "zone-tool") return snapshot.mode === "zone";
  if (id === "label-tool") return snapshot.mode === "text";
  if (id === "ruler-tool") return snapshot.mode === "ruler";
  if (id === "legend-tool") return snapshot.mode === "legend";
  if (id === "toggle-joins") return snapshot.showJoins;
  if (id === "toggle-builder-colours") return snapshot.colourByBuilder;
  if (id === "toggle-smart-track") return snapshot.track?.smart === true;
  if (id === "toggle-grid") return snapshot.showGrid;
  if (id === "toggle-shadows") return snapshot.shadows;
  if (id === "toggle-placement-mode") return snapshot.placementMode === "precise";
  if (id === "pick-track-only") return snapshot.selectionFilter.kinds === "track";
  if (id === "pick-models-only") return snapshot.selectionFilter.kinds === "models";
  if (id === "select-one-side") return snapshot.selectionFilter.shape === "side";
  return false;
}

const SHOWCASE_VIEW_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  "focus",
  "fit-all",
  "toggle-plan-view",
  "cycle-tier",
  "measure-frames",
  "centre",
  "pan-left",
  "pan-right",
  "pan-forward",
  "pan-back",
  "orbit-left",
  "orbit-right",
  "tilt-down",
  "tilt-up",
  "zoom-in",
  "zoom-out",
]);

const CAMERA_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  "select-tool",
  ...SHOWCASE_VIEW_COMMANDS,
  "toggle-joins",
  "toggle-builder-colours",
  "toggle-grid",
  "toggle-shadows",
]);

const TOOL_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  "draw-track",
  "measure",
  "draw-tables",
  "zone-tool",
  "label-tool",
  "ruler-tool",
  "legend-tool",
]);

export function runsDuringPlay(id: CommandId): boolean {
  return (
    isShellCommand(id) ||
    isPlayCommand(id) ||
    isShowcaseCommand(id) ||
    CAMERA_COMMANDS.has(id) ||
    TOOL_COMMANDS.has(id) ||
    id === "save"
  );
}

const CLOSES_OVERLAY: ReadonlySet<CommandId> = new Set<CommandId>([
  "select-tool",
  "cancel",
  "leave-showcase",
]);

export function closesOverlay(id: CommandId): boolean {
  return CLOSES_OVERLAY.has(id);
}

export function runsDuringShowcase(id: CommandId): boolean {
  return (
    isShowcaseCommand(id) ||
    isShellCommand(id) ||
    isPlayCommand(id) ||
    SHOWCASE_VIEW_COMMANDS.has(id)
  );
}

export interface CommandBlock {
  readonly status: Extract<OutcomeStatus, "refused" | "no-change">;
  readonly reason: Reason;
}

function refused(code: ReasonCode, subjects: ReadonlyArray<Subject> = []): CommandBlock {
  return { status: "refused", reason: reasonFor(code, subjects) };
}

function nothingToDo(code: ReasonCode): CommandBlock {
  return { status: "no-change", reason: reasonFor(code) };
}

function showcaseCommandBlocker(
  id: ShowcaseCommandId,
  snapshot: EditorSnapshot,
  showcase: boolean,
): CommandBlock | null {
  switch (id) {
    case "toggle-showcase":
      return showcase || snapshot.status === "ready" ? null : notReady(snapshot);
    case "leave-showcase":
      return showcase ? null : nothingToDo(REASON.nothingToCancel);
    case "save-picture":
    case "save-picture-2x":
      return snapshot.status === "ready" ? null : notReady(snapshot);
    default: {
      const unhandled: never = id;
      throw new Error(`unhandled showcase command ${String(unhandled)}`);
    }
  }
}

function playCommandBlocker(
  id: PlayCommandId,
  play: PlaySnapshot | undefined,
): CommandBlock | null {
  if (!play) return id === "play" ? null : refused(REASON.notPlaying);
  const running = play.status === "running";
  const derailed = play.derailSpeedLduPerS > 0;
  const max = play.maxSpeedLduPerS;
  switch (id) {
    case "play":
      return null;
    case "throttle-up":
      if (!running) return refused(REASON.notPlaying);
      if (derailed) return refused(REASON.derailed);
      return play.targetLduPerS < max ? null : nothingToDo(REASON.topSpeed);
    case "throttle-down":
      if (!running) return refused(REASON.notPlaying);
      if (derailed) return refused(REASON.derailed);
      return play.targetLduPerS > -max ? null : nothingToDo(REASON.topSpeed);
    case "stop-train":
      if (!running) return refused(REASON.notPlaying);
      return derailed ? refused(REASON.derailed) : null;
    case "rerail":
      if (!running) return refused(REASON.notPlaying);
      return derailed ? null : nothingToDo(REASON.notDerailed);
    default: {
      const unhandled: never = id;
      throw new Error(`unhandled play command ${String(unhandled)}`);
    }
  }
}

export function playCommandEnabled(id: PlayCommandId, play: PlaySnapshot | undefined): boolean {
  return playCommandBlocker(id, play) === null;
}

function armsAnEnd(snapshot: EditorSnapshot): boolean {
  const track = snapshot.track;
  return (
    snapshot.mode === "track" &&
    track != null &&
    track.held == null &&
    track.drag == null &&
    track.openEnds > 0
  );
}

function nothingToExtend(snapshot: EditorSnapshot): CommandBlock {
  const track = snapshot.track;
  if (snapshot.mode !== "track" || !track) return refused(REASON.noOpenEnd);
  if (track.held !== null) return refused(REASON.holdingPiece);
  if (track.drag !== null) return refused(REASON.dragging);
  return refused(track.openEnds > 0 ? REASON.dragToLay : REASON.noTrackToExtend);
}

function previewsLibraryPiece(snapshot: EditorSnapshot): boolean {
  const extend = snapshot.track?.extend;
  return !snapshot.readOnly && extend?.choices[extend.index]?.kind === "piece";
}

function selectionUnits(selection: EditorSnapshot["selection"]): number {
  return selection ? selection.groups.length + selection.loose : 0;
}

function pendingTrains(snapshot: EditorSnapshot): number {
  return snapshot.selection === null ? (snapshot.pendingTrains?.length ?? 0) : 0;
}

function selectionBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
  if (pendingTrains(snapshot) > 0) return refused(REASON.notMovable);
  if (snapshot.selection === null) return nothingToDo(REASON.nothingSelected);
  if (!snapshot.selection.movable) return refused(REASON.notMovable);
  if (snapshot.mode !== "select") return refused(REASON.notSelecting);
  return snapshot.gesture === null ? null : refused(REASON.dragging);
}

function turnsRoundOnRails(snapshot: EditorSnapshot): boolean {
  const selection = snapshot.selection;
  const kind = selection?.primary.kind;
  return (
    selection?.members.length === 1 &&
    (kind === "train" || kind === "vehicle") &&
    snapshot.mode === "select" &&
    snapshot.gesture === null
  );
}

function editBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  return snapshot.readOnly ? refused(readOnlyReason(snapshot)) : null;
}

function trackDrawingBlocker(
  snapshot: EditorSnapshot,
  notDrawing: ReasonCode,
): CommandBlock | null {
  if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
  return snapshot.mode === "track" ? null : refused(notDrawing);
}

function rotateBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
  const turnable =
    snapshot.mode === "place" ||
    (snapshot.mode === "table" &&
      (snapshot.armedTable !== null || snapshot.hoveredTable !== null)) ||
    snapshot.noteTool?.selected?.note.kind === "text" ||
    snapshot.selection?.movable === true ||
    turnsRoundOnRails(snapshot) ||
    (pendingTrains(snapshot) === 1 && snapshot.mode === "select" && snapshot.gesture === null) ||
    (snapshot.gesture !== null && snapshot.gesture.kind !== "box") ||
    snapshot.track?.held != null;
  if (turnable) return null;
  return snapshot.selection === null && pendingTrains(snapshot) === 0
    ? nothingToDo(REASON.nothingToRotate)
    : refused(REASON.notMovable);
}

function deleteBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  if (snapshot.mode === "measure") {
    return snapshot.rulers > 0 || snapshot.rulerDraft ? null : nothingToDo(REASON.noRulers);
  }
  if (snapshot.mode === "table") {
    return snapshot.hoveredTable !== null ? null : nothingToDo(REASON.noTableHovered);
  }
  if (snapshot.noteTool) {
    return snapshot.noteTool.selected !== null || snapshot.noteTool.draft === "polygon"
      ? null
      : nothingToDo(REASON.noNoteSelected);
  }
  if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
  if (snapshot.selection === null && pendingTrains(snapshot) === 0)
    return nothingToDo(REASON.nothingSelected);
  return snapshot.gesture === null ? null : refused(REASON.dragging);
}

function throwSwitchBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
  if (snapshot.mode !== "select") return refused(REASON.notSelecting);
  if (snapshot.gesture !== null) return refused(REASON.dragging);
  const switchSelected =
    snapshot.selection?.members.some(
      (member) => member.kind === "track" && member.lever !== null,
    ) ?? false;
  return switchSelected ? null : nothingToDo(REASON.noSwitchSelected);
}

function flipSwitchBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  if (snapshot.track?.held?.mirror != null) return null;
  const hands =
    snapshot.track?.held == null && snapshot.mode === "select"
      ? (snapshot.selection?.members.filter(
          (member) => member.kind === "track" && member.otherHand !== null,
        ).length ?? 0)
      : 0;
  if (hands === 0) return refused(REASON.noHeldSwitch);
  if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
  if (snapshot.gesture !== null) return refused(REASON.dragging);
  return hands === 1 ? null : refused(REASON.severalSwitches);
}

function duplicateBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
  return snapshot.selection === null && pendingTrains(snapshot) === 0
    ? nothingToDo(REASON.nothingSelected)
    : null;
}

function groupBlocker(snapshot: EditorSnapshot, grouping: boolean): CommandBlock | null {
  const blocked = selectionBlocker(snapshot);
  if (blocked !== null) return blocked;
  if (grouping) return selectionUnits(snapshot.selection) > 1 ? null : refused(REASON.selectTwo);
  return (snapshot.selection?.groups.length ?? 0) > 0 ? null : nothingToDo(REASON.noGroupSelected);
}

function pasteBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
  if (snapshot.clipboard === 0) return nothingToDo(REASON.emptyClipboard);
  if (snapshot.mode !== "select") return refused(REASON.notSelecting);
  return snapshot.gesture === null ? null : refused(REASON.dragging);
}

function cancelsInHand(snapshot: EditorSnapshot): boolean {
  return (
    (snapshot.keyboardCursor !== null &&
      snapshot.selection === null &&
      pendingTrains(snapshot) === 0) ||
    (snapshot.mode === "track" && snapshot.track?.drag != null) ||
    snapshot.gesture !== null ||
    snapshot.fillDraft !== null ||
    snapshot.armedTable !== null ||
    snapshot.drawingAisles ||
    snapshot.noteTool?.draft != null ||
    snapshot.noteTool?.selected != null
  );
}

function cancelsImport(snapshot: EditorSnapshot): boolean {
  return (
    snapshot.modelImport?.status === "importing" &&
    snapshot.mode === "select" &&
    snapshot.selection === null &&
    pendingTrains(snapshot) === 0 &&
    !cancelsInHand(snapshot)
  );
}

function cancelBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  return cancelsInHand(snapshot) || cancelsImport(snapshot)
    ? null
    : nothingToDo(REASON.nothingToCancel);
}

function closeLoopBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  const drawing = trackDrawingBlocker(snapshot, REASON.notDrawingTrack);
  if (drawing !== null) return drawing;
  if (!snapshot.track) return refused(REASON.noTrackSystem);
  if (snapshot.track.held !== null) return refused(REASON.holdingPiece);
  return snapshot.track.loops.closures.length > 0 ? null : nothingToDo(REASON.noGap);
}

function lowerTrackBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  const blocked = trackDrawingBlocker(snapshot, REASON.heightWhileDrawing);
  if (blocked !== null) return blocked;
  return (snapshot.track?.height.drawingPlates ?? 0) > 0 ? null : nothingToDo(REASON.atTableHeight);
}

function trackChoiceBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
  return snapshot.track?.extend != null || snapshot.track?.held?.resizable === true
    ? null
    : refused(REASON.noTrackChoice);
}

export function holdsPart(snapshot: EditorSnapshot): boolean {
  return snapshot.mode === "place" || (snapshot.mode === "track" && snapshot.track?.held != null);
}

export function holdsPaste(snapshot: EditorSnapshot): boolean {
  return snapshot.gesture?.kind === "paste";
}

function buildsAtCursor(snapshot: EditorSnapshot): boolean {
  if (snapshot.gesture !== null) return holdsPaste(snapshot);
  return snapshot.mode === "place" || snapshot.mode === "track";
}

function keyboardCursorApplies(snapshot: EditorSnapshot): boolean {
  if (buildsAtCursor(snapshot)) return !snapshot.readOnly;
  if (snapshot.gesture !== null) return false;
  return snapshot.mode === "select" && snapshot.selection?.movable !== true;
}

function keyboardCursorCommits(snapshot: EditorSnapshot): boolean {
  if (!keyboardCursorApplies(snapshot)) return false;
  return snapshot.mode !== "track" || snapshot.track?.held != null;
}

function keyboardCursorBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  if (buildsAtCursor(snapshot)) {
    return snapshot.readOnly ? refused(readOnlyReason(snapshot)) : null;
  }
  if (snapshot.gesture !== null) return refused(REASON.dragging);
  return keyboardCursorApplies(snapshot) ? null : refused(REASON.notSelecting);
}

function cursorCommitBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  const blocked = keyboardCursorBlocker(snapshot);
  if (blocked !== null) return blocked;
  if (snapshot.keyboardCursor === null && !holdsPaste(snapshot)) return nothingToDo(REASON.noHover);
  return keyboardCursorCommits(snapshot) ? null : nothingToDo(REASON.noHeldTrack);
}

function selectModeBlocker(snapshot: EditorSnapshot): CommandBlock | null {
  if (snapshot.gesture !== null) return refused(REASON.dragging);
  return snapshot.mode === "select" ? null : refused(REASON.notSelecting);
}

function unfinished(snapshot: EditorSnapshot): boolean {
  const { gesture, fillDraft, noteTool, queuedPlacement, rulerDraft, tableDrag } = snapshot;
  return (
    gesture !== null ||
    fillDraft !== null ||
    queuedPlacement !== null ||
    rulerDraft ||
    tableDrag ||
    (noteTool?.draft ?? null) !== null
  );
}

export function commandBlocker(
  id: CommandId,
  snapshot: EditorSnapshot,
  play?: PlaySnapshot,
  showcase = false,
): CommandBlock | null {
  if (showcase && !runsDuringShowcase(id)) return refused(REASON.showcasing);
  if (isShowcaseCommand(id)) return showcaseCommandBlocker(id, snapshot, showcase);
  if (isImportCommand(id)) return importBlocker(snapshot);
  if (isWorldCommand(id)) return worldBlocker(id, snapshot, play);
  if (isShellCommand(id)) return null;
  if (snapshot.status !== "ready") return notReady(snapshot);
  if (isPlayCommand(id)) return playCommandBlocker(id, play);
  if (play !== undefined && inPlay(play.status) && !runsDuringPlay(id))
    return refused(REASON.playing);
  switch (id) {
    case "cancel":
      return cancelBlocker(snapshot);
    case "toggle-placement-mode":
      return placementModeSwitchEnabled(snapshot, play) ? null : refused(REASON.playing);
    case "rotate":
    case "rotate-back":
      return rotateBlocker(snapshot);
    case "flip-switch":
      return flipSwitchBlocker(snapshot);
    case "next-connector":
      return snapshot.track?.held != null || previewsLibraryPiece(snapshot) || armsAnEnd(snapshot)
        ? null
        : refused(REASON.noHeldTrack);
    case "extend-left":
      if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
      return snapshot.track?.extend != null ? null : nothingToExtend(snapshot);
    case "extend-straight":
    case "extend-right":
    case "extend-preview":
      if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
      return snapshot.track?.extend != null || armsAnEnd(snapshot)
        ? null
        : nothingToExtend(snapshot);
    case "next-track-choice":
    case "previous-track-choice":
      return trackChoiceBlocker(snapshot);
    case "close-track-loop":
      return closeLoopBlocker(snapshot);
    case "delete":
      return deleteBlocker(snapshot);
    case "clear-rulers":
      return snapshot.rulers > 0 ? null : nothingToDo(REASON.noRulers);
    case "select-all":
      return selectModeBlocker(snapshot);
    case "pick-track-only":
    case "pick-models-only":
    case "select-one-side":
      return snapshot.gesture === null ? null : refused(REASON.dragging);
    case "throw-switch":
      return throwSwitchBlocker(snapshot);
    case "duplicate":
      return duplicateBlocker(snapshot);
    case "pick-slot":
      return editBlocker(snapshot);
    case "copy":
      if (pendingTrains(snapshot) > 0) return refused(REASON.notMovable);
      if (snapshot.selection === null) return nothingToDo(REASON.nothingSelected);
      return snapshot.selection.movable ? null : refused(REASON.notMovable);
    case "group":
      return groupBlocker(snapshot, true);
    case "ungroup":
      return groupBlocker(snapshot, false);
    case "paste":
      return pasteBlocker(snapshot);
    case "nudge-left":
    case "nudge-right":
    case "nudge-forward":
    case "nudge-back":
      return selectionBlocker(snapshot);
    case "cursor-left":
    case "cursor-right":
    case "cursor-forward":
    case "cursor-back":
    case "cursor-left-far":
    case "cursor-right-far":
    case "cursor-forward-far":
    case "cursor-back-far":
      return keyboardCursorBlocker(snapshot);
    case "cursor-commit":
      return cursorCommitBlocker(snapshot);
    case "select-next":
    case "select-previous":
      return selectModeBlocker(snapshot);
    case "focus":
      return snapshot.selection !== null || pendingTrains(snapshot) > 0
        ? null
        : nothingToDo(REASON.nothingSelected);
    case "undo":
      if (snapshot.readOnly && snapshot.history.undo !== "ruler")
        return refused(readOnlyReason(snapshot));
      if (unfinished(snapshot)) return null;
      return snapshot.history.undo !== null ? null : nothingToDo(REASON.nothingToUndo);
    case "redo":
      if (snapshot.readOnly && snapshot.history.redo !== "ruler")
        return refused(readOnlyReason(snapshot));
      if (unfinished(snapshot)) return null;
      return snapshot.history.redo !== null ? null : nothingToDo(REASON.nothingToRedo);
    case "draw-tables":
      return editBlocker(snapshot);
    case "save":
      if (snapshot.storageError !== null) return refused(REASON.storageUnavailable);
      return editBlocker(snapshot);
    case "centre":
      return snapshot.hover !== null ? null : refused(REASON.noHover);
    case "draw-track":
      if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
      return defaultTrackTool(snapshot.trackTools) !== null ? null : refused(REASON.noTrackSystem);
    case "cycle-fill-grid":
      if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
      return snapshot.mode === "place" ? null : refused(REASON.nothingHeld);
    case "close-zone":
      return snapshot.noteTool?.draft === "polygon" ? null : nothingToDo(REASON.noZoneDraft);
    case "toggle-smart-track":
      if (snapshot.readOnly) return refused(readOnlyReason(snapshot));
      return snapshot.track !== null ? null : refused(REASON.noTrackSystem);
    case "raise-track":
    case "raise-track-brick":
      return trackDrawingBlocker(snapshot, REASON.heightWhileDrawing);
    case "lower-track":
    case "lower-track-brick":
      return lowerTrackBlocker(snapshot);
    case "down-to-table":
      return trackDrawingBlocker(snapshot, REASON.heightWhileDrawing);
    case "select-tool":
    case "fit-all":
    case "toggle-plan-view":
    case "pan-left":
    case "pan-right":
    case "pan-forward":
    case "pan-back":
    case "orbit-left":
    case "orbit-right":
    case "tilt-down":
    case "tilt-up":
    case "zoom-in":
    case "zoom-out":
    case "measure":
    case "zone-tool":
    case "label-tool":
    case "ruler-tool":
    case "legend-tool":
    case "toggle-joins":
    case "toggle-builder-colours":
    case "toggle-grid":
    case "toggle-shadows":
    case "cycle-tier":
    case "measure-frames":
      return null;
    default: {
      const unhandled: never = id;
      throw new Error(`unhandled command ${String(unhandled)}`);
    }
  }
}

export function commandEnabled(
  id: CommandId,
  snapshot: EditorSnapshot,
  play?: PlaySnapshot,
  showcase = false,
): boolean {
  return commandBlocker(id, snapshot, play, showcase) === null;
}

const TRACK_PREVIEW_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  "extend-left",
  "extend-straight",
  "extend-right",
  "extend-preview",
  "next-connector",
  "next-track-choice",
  "previous-track-choice",
  "close-track-loop",
  "raise-track",
  "raise-track-brick",
  "lower-track",
  "lower-track-brick",
  "down-to-table",
  "rotate",
  "rotate-back",
  "flip-switch",
  "toggle-smart-track",
  "cursor-commit",
  "cancel",
  "select-tool",
]);

const SELECTION_COMMANDS: ReadonlySet<CommandId> = new Set<CommandId>([
  "delete",
  "select-all",
  "select-next",
  "select-previous",
  "duplicate",
  "copy",
  "paste",
  "group",
  "ungroup",
  "rotate",
  "rotate-back",
]);

export function commandCanWait(
  id: CommandId,
  snapshot: EditorSnapshot,
  play: PlaySnapshot,
  showcase: boolean,
  waiting: boolean,
): boolean {
  return (
    waiting &&
    (SELECTION_COMMANDS.has(id) || drivesKeyboardCursor(id)) &&
    !snapshot.readOnly &&
    snapshot.status === "ready" &&
    !showcase &&
    !inPlay(play.status)
  );
}

export function trackCommandCanWait(
  id: CommandId,
  snapshot: EditorSnapshot,
  play: PlaySnapshot,
  showcase: boolean,
  waiting: boolean,
): boolean {
  return (
    waiting &&
    TRACK_PREVIEW_COMMANDS.has(id) &&
    snapshot.mode === "track" &&
    snapshot.track !== null &&
    !snapshot.readOnly &&
    snapshot.status === "ready" &&
    !showcase &&
    !inPlay(play.status)
  );
}

const QUIET_WHEN_BLOCKED: ReadonlySet<CommandId> = new Set<CommandId>([
  "cancel",
  "leave-showcase",
  "stop-train",
]);

export function reportBlockedCommand(
  outcomes: IOutcomes,
  id: CommandId,
  block: CommandBlock,
): ReportedOutcome | null {
  if (QUIET_WHEN_BLOCKED.has(id)) return null;
  const { title } = commandSpec(id);
  const action: OutcomeAction = { name: title, done: title };
  return block.status === "refused"
    ? reportRefused(outcomes, action, block.reason)
    : reportUnchanged(outcomes, action, block.reason);
}

function pickOnly(editor: IEditor, kinds: SelectKinds): void {
  const filter = editor.snapshot().selectionFilter;
  editor.setSelectionFilter({ ...filter, kinds: filter.kinds === kinds ? "everything" : kinds });
}

function studStep({ x, z }: GroundDirection): { readonly dx: number; readonly dz: number } {
  return Math.abs(x) >= Math.abs(z)
    ? { dx: Math.sign(x) * STUD_LDU + 0, dz: 0 }
    : { dx: 0, dz: Math.sign(z) * STUD_LDU + 0 };
}

function nudge(editor: IEditor, camera: IEditorCamera, id: NudgeId, eventTimeMs: number): void {
  const [rightPx, downPx] = NUDGE_SCREEN[id];
  const { dx, dz } = studStep(camera.groundDirection(rightPx, downPx));
  editor.moveSelectionBy(dx, dz, eventTimeMs);
}

function onStud(ldu: number): number {
  return Math.round(ldu / STUD_LDU) * STUD_LDU + 0;
}

function cursorStart(editor: IEditor, camera: IEditorCamera): LatticeCell {
  const from = editor.pointerCell() ?? camera.target();
  return { x: onStud(from.x), z: onStud(from.z) };
}

function follow(camera: IEditorCamera, x: number, z: number): void {
  if (!camera.showsGround(x, z)) camera.follow(x, z);
}

function moveCursor(editor: IEditor, camera: IEditorCamera, id: CursorMoveId): void {
  const move = CURSOR_MOVE_BY_ID.get(id);
  if (!move) throw new Error(`no cursor move ${id}`);
  const from = editor.snapshot().keyboardCursor;
  if (from === null) {
    const cell = cursorStart(editor, camera);
    editor.aimKeyboard({ kind: "keyboard-step", cell, dx: 0, dz: 0 });
    follow(camera, cell.x, cell.z);
    return;
  }
  const step = studStep(camera.groundDirection(move.rightPx, move.downPx));
  const dx = step.dx * move.studs;
  const dz = step.dz * move.studs;
  const cell = { x: from.x + dx, z: from.z + dz };
  editor.aimKeyboard({ kind: "keyboard-step", cell, dx, dz });
  follow(camera, cell.x, cell.z);
}

export function showKeyboardCursor(editor: IEditor, camera: IEditorCamera): void {
  if (editor.snapshot().keyboardCursor === null) moveCursor(editor, camera, "cursor-forward");
}

function aimPasteInView(editor: IEditor, camera: IEditorCamera): void {
  const cursor = editor.snapshot().keyboardCursor;
  if (cursor !== null && !camera.showsGround(cursor.x, cursor.z)) editor.releaseKeyboard();
  showKeyboardCursor(editor, camera);
}

function followSelection(editor: IEditor, camera: IEditorCamera): void {
  const box = editor.snapshot().selection?.box;
  if (box) follow(camera, (box.minX + box.maxX) / 2, (box.minZ + box.maxZ) / 2);
}

export function pickPlacement(editor: IEditor, camera: IEditorCamera, key: PlacementKey): void {
  const waits = editor.inputWaiting();
  editor.selectPlacements([key]);
  const box = (waits ? null : editor.snapshot().selection?.box) ?? editor.placementsBox([key]);
  if (box) camera.focus(box);
}

export function runEditorAction(
  editor: IEditor,
  camera: IEditorCamera,
  id: EditorActionId,
  eventTimeMs: number,
): void {
  editor.dismissSelectionNotes();
  switch (id) {
    case "cancel": {
      const snapshot = editor.snapshot();
      const stroking = snapshot.mode === "track" && snapshot.track?.drag != null;
      if (stroking) editor.dropTrackEnd();
      else if (cancelsImport(snapshot)) editor.cancelImport();
      else editor.cancelGesture();
      return;
    }
    case "select-tool": {
      if (editor.dropTrackEnd()) return;
      const snapshot = editor.snapshot();
      const active = snapshot.trackTools.find((candidate) => candidate.active)?.item ?? null;
      editor.chooseItem(snapshot.track?.held ? active : null);
      return;
    }
    case "draw-track": {
      const snapshot = editor.snapshot();
      const tool = snapshot.trackTools.find((candidate) => candidate.active)?.item;
      editor.chooseItem(
        snapshot.mode === "track" ? null : (tool ?? defaultTrackTool(snapshot.trackTools)),
      );
      return;
    }
    case "rotate":
      editor.rotate(eventTimeMs, 1);
      return;
    case "rotate-back":
      editor.rotate(eventTimeMs, -1);
      return;
    case "flip-switch":
      editor.mirrorPiece(eventTimeMs);
      return;
    case "next-connector":
      editor.cycleConnector();
      return;
    case "extend-straight":
      editor.extendTrack("straight", eventTimeMs);
      return;
    case "extend-left":
      editor.extendTrack("left", eventTimeMs);
      return;
    case "extend-right":
      editor.extendTrack("right", eventTimeMs);
      return;
    case "extend-preview":
      editor.extendTrack(null, eventTimeMs);
      return;
    case "next-track-choice":
      editor.cycleTrackChoice(1);
      return;
    case "previous-track-choice":
      editor.cycleTrackChoice(-1);
      return;
    case "close-track-loop":
      editor.closeTrackLoop(null, eventTimeMs);
      return;
    case "toggle-smart-track":
      editor.setSmartTrack(editor.snapshot().track?.smart !== true);
      return;
    case "raise-track":
      editor.raiseTrack(1);
      return;
    case "lower-track":
      editor.raiseTrack(-1);
      return;
    case "raise-track-brick":
      editor.raiseTrack(PLATES_PER_BRICK);
      return;
    case "lower-track-brick":
      editor.raiseTrack(-PLATES_PER_BRICK);
      return;
    case "down-to-table":
      editor.downToTable(eventTimeMs);
      return;
    case "delete":
      editor.deleteSelection(eventTimeMs);
      return;
    case "clear-rulers":
      editor.clearRulers();
      return;
    case "select-all":
      editor.selectAll();
      return;
    case "pick-track-only":
      pickOnly(editor, "track");
      return;
    case "pick-models-only":
      pickOnly(editor, "models");
      return;
    case "select-one-side": {
      const filter = editor.snapshot().selectionFilter;
      editor.setSelectionFilter({ ...filter, shape: filter.shape === "side" ? "box" : "side" });
      return;
    }
    case "throw-switch":
      editor.throwSelectedSwitches(eventTimeMs);
      return;
    case "duplicate":
      editor.placeMoreLikeSelection(eventTimeMs);
      return;
    case "copy":
      editor.copySelection();
      return;
    case "paste":
      editor.pasteClipboard(() => aimPasteInView(editor, camera));
      return;
    case "group":
      editor.groupSelection(eventTimeMs);
      return;
    case "ungroup":
      editor.ungroupSelection(eventTimeMs);
      return;
    case "nudge-left":
    case "nudge-right":
    case "nudge-forward":
    case "nudge-back":
      nudge(editor, camera, id, eventTimeMs);
      return;
    case "cursor-left":
    case "cursor-right":
    case "cursor-forward":
    case "cursor-back":
    case "cursor-left-far":
    case "cursor-right-far":
    case "cursor-forward-far":
    case "cursor-back-far":
      moveCursor(editor, camera, id);
      return;
    case "cursor-commit":
      editor.commitKeyboard(eventTimeMs);
      return;
    case "select-next":
      editor.selectNext(1);
      followSelection(editor, camera);
      return;
    case "select-previous":
      editor.selectNext(-1);
      followSelection(editor, camera);
      return;
    case "undo":
      editor.undo(eventTimeMs);
      return;
    case "redo":
      editor.redo(eventTimeMs);
      return;
    case "save":
      void editor.saveWorld();
      return;
    case "focus": {
      const snapshot = editor.snapshot();
      if (snapshot.selection) camera.focus(snapshot.selection.box);
      else if (pendingTrains(snapshot) > 0) {
        const slots = snapshot.pendingTrains ?? [];
        const unsubscribe = editor.subscribe(() => {
          const next = editor.snapshot();
          if (pendingTrains(next) > 0) return;
          unsubscribe();
          const selection = next.selection;
          if (
            selection &&
            selection.members.length === slots.length &&
            selection.members.every(
              (member, i) =>
                (member.kind === "train" && member.slot === slots[i]) ||
                (member.kind === "vehicle" && slots.length === 1),
            )
          )
            camera.focus(selection.box);
        });
      }
      return;
    }
    case "fit-all":
      camera.fitAll();
      return;
    case "toggle-plan-view":
      camera.setMode(camera.snapshot().mode === "plan" ? "orbit" : "plan");
      return;
    case "centre": {
      if (editor.surfaceAtPointer(POINTER_SURFACE)) {
        camera.goTo(POINTER_SURFACE[0] ?? 0, POINTER_SURFACE[2] ?? 0, true);
        return;
      }
      const hover = editor.snapshot().hover;
      if (hover) camera.goTo(hover.x, hover.z, true);
      return;
    }
    case "pan-left":
      camera.panBy(-PAN_STEP_PX, 0);
      return;
    case "pan-right":
      camera.panBy(PAN_STEP_PX, 0);
      return;
    case "pan-forward":
      camera.panBy(0, -PAN_STEP_PX);
      return;
    case "pan-back":
      camera.panBy(0, PAN_STEP_PX);
      return;
    case "orbit-left":
      camera.orbit(-ORBIT_STEP_PX, 0);
      return;
    case "orbit-right":
      camera.orbit(ORBIT_STEP_PX, 0);
      return;
    case "tilt-down":
      camera.orbit(0, ORBIT_STEP_PX);
      return;
    case "tilt-up":
      camera.orbit(0, -ORBIT_STEP_PX);
      return;
    case "zoom-in":
      camera.zoomStep(1);
      return;
    case "zoom-out":
      camera.zoomStep(-1);
      return;
    case "measure":
      editor.setMeasuring(editor.snapshot().mode !== "measure");
      return;
    case "draw-tables":
      editor.setTableTool(!commandActive("draw-tables", editor.snapshot()));
      return;
    case "zone-tool":
      editor.setNoteTool(editor.snapshot().mode === "zone" ? null : "zone");
      return;
    case "label-tool":
      editor.setNoteTool(editor.snapshot().mode === "text" ? null : "text");
      return;
    case "ruler-tool":
      editor.setNoteTool(editor.snapshot().mode === "ruler" ? null : "ruler");
      return;
    case "legend-tool":
      editor.setNoteTool(editor.snapshot().mode === "legend" ? null : "legend");
      return;
    case "close-zone":
      editor.finishNote();
      return;
    case "cycle-fill-grid":
      editor.cycleFillGrid();
      return;
    case "toggle-joins":
      editor.setShowJoins(!editor.snapshot().showJoins);
      return;
    case "toggle-builder-colours":
      editor.setColourByBuilder(!editor.snapshot().colourByBuilder);
      return;
    case "toggle-grid":
      editor.setShowGrid(!editor.snapshot().showGrid);
      return;
    case "toggle-shadows":
      editor.setShadows(!editor.snapshot().shadows);
      return;
    case "toggle-placement-mode":
      togglePlacementMode(editor);
      return;
    case "cycle-tier":
      editor.cycleTier();
      return;
    case "measure-frames":
      editor.measureFrames();
      return;
    default: {
      const unhandled: never = id;
      throw new Error(`unhandled editor action ${String(unhandled)}`);
    }
  }
}

export function runPlayAction(play: ITrainPlay, id: PlayCommandId): void {
  const { status, targetLduPerS } = play.snapshot();
  switch (id) {
    case "play":
      if (status === "idle") void play.start();
      else play.stop();
      return;
    case "throttle-up":
      play.drive(targetLduPerS + PLAY_THROTTLE_STEP_LDU_PER_S);
      return;
    case "throttle-down":
      play.drive(targetLduPerS - PLAY_THROTTLE_STEP_LDU_PER_S);
      return;
    case "stop-train":
      play.toggleRun();
      return;
    case "rerail":
      play.rerail();
      return;
    default: {
      const unhandled: never = id;
      throw new Error(`unhandled play action ${String(unhandled)}`);
    }
  }
}
