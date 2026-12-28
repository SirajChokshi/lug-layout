import { readFile } from "node:fs/promises";
import {
  Color,
  Group,
  LineBasicNodeMaterial,
  LineSegments,
  Mesh,
  MeshBasicNodeMaterial,
  PerspectiveCamera,
  Scene,
  UniformNode,
  type Object3D,
} from "three/webgpu";
import { describe, expect, it } from "vitest";
import { GHOST_PART_REFUSED, GHOST_PART_WARNED, type GhostTone } from "./scene-backend.ts";
import { AtlasPage, type AtlasSlot } from "./three/glyph-atlas.ts";
import { ThreeSceneBackend } from "./three/three-scene-backend.ts";
import {
  ACCENT_SRGB,
  CUE_END_GAP_SRGB,
  CUE_END_JOINABLE_SRGB,
  CUE_END_OPEN_SRGB,
  CUE_END_TARGET_SRGB,
  CUE_FITS_SRGB,
  CUE_FLUSH_SRGB,
  CUE_HOVER_SRGB,
  CUE_INK_SRGB,
  CUE_JOINED_SRGB,
  CUE_MISMATCH_SRGB,
  CUE_OPEN_SRGB,
  CUE_RAMP_SRGB,
  CUE_REFUSED_SRGB,
  CUE_SELECTION_HALO_SRGB,
  CUE_SELECTION_SRGB,
  CUE_WARNS_SRGB,
  PLAN_GROUND_SRGB,
  PLAN_TABLE_RIM_SRGB,
  DISPLAY_SKIRT_SLATE_SRGB,
  DISPLAY_SKIRT_BLACK_SRGB,
  DISPLAY_SKIRT_NAVY_SRGB,
  DISPLAY_SKIRT_RED_SRGB,
  DISPLAY_SKIRT_GREEN_SRGB,
  DISPLAY_SKIRT_CREAM_SRGB,
  DISPLAY_OUTSIDE_ROOM_SRGB,
  DISPLAY_ROOM_BACKDROP_SRGB,
  VERSION_ADDED_SRGB,
  VERSION_MOVED_SRGB,
  VERSION_REMOVED_SRGB,
} from "./design-tokens.ts";

const TOKENS_CSS = new URL("../../ui/src/tokens.css", import.meta.url);
const HEX_RADIX = 16;
const DECLARATION = /^\s*(--[\w-]+):\s*([^;]+);/gmu;
const REFERENCE = /^var\((--[\w-]+)\)$/u;
const HEX_COLOR = /^#([0-9a-f]{6})$/iu;

const DRAWN_AS: ReadonlyArray<readonly [string, number]> = [
  ["--accent", ACCENT_SRGB],
  ["--cue-joined", CUE_JOINED_SRGB],
  ["--cue-open", CUE_OPEN_SRGB],
  ["--cue-mismatch", CUE_MISMATCH_SRGB],
  ["--cue-flush", CUE_FLUSH_SRGB],
  ["--cue-ramp", CUE_RAMP_SRGB],
  ["--cue-end-open", CUE_END_OPEN_SRGB],
  ["--cue-end-target", CUE_END_TARGET_SRGB],
  ["--cue-end-gap", CUE_END_GAP_SRGB],
  ["--cue-end-joinable", CUE_END_JOINABLE_SRGB],
  ["--cue-selection", CUE_SELECTION_SRGB],
  ["--cue-selection-halo", CUE_SELECTION_HALO_SRGB],
  ["--cue-hover", CUE_HOVER_SRGB],
  ["--cue-ink", CUE_INK_SRGB],
  ["--version-added", VERSION_ADDED_SRGB],
  ["--version-removed", VERSION_REMOVED_SRGB],
  ["--version-moved", VERSION_MOVED_SRGB],
  ["--cue-fits", CUE_FITS_SRGB],
  ["--cue-refused", CUE_REFUSED_SRGB],
  ["--cue-warns", CUE_WARNS_SRGB],
  ["--plan-ground", PLAN_GROUND_SRGB],
  ["--plan-table-rim", PLAN_TABLE_RIM_SRGB],
  ["--display-skirt-slate", DISPLAY_SKIRT_SLATE_SRGB],
  ["--display-skirt-black", DISPLAY_SKIRT_BLACK_SRGB],
  ["--display-skirt-navy", DISPLAY_SKIRT_NAVY_SRGB],
  ["--display-skirt-red", DISPLAY_SKIRT_RED_SRGB],
  ["--display-skirt-green", DISPLAY_SKIRT_GREEN_SRGB],
  ["--display-skirt-cream", DISPLAY_SKIRT_CREAM_SRGB],
  ["--display-outside-room", DISPLAY_OUTSIDE_ROOM_SRGB],
  ["--display-room-backdrop", DISPLAY_ROOM_BACKDROP_SRGB],
];

function resolved(declarations: ReadonlyMap<string, string>, token: string): number {
  const value = declarations.get(token);
  if (value === undefined) throw new Error(`tokens.css has no ${token}`);
  const reference = REFERENCE.exec(value)?.[1];
  if (reference !== undefined) return resolved(declarations, reference);
  const hex = HEX_COLOR.exec(value)?.[1];
  if (hex === undefined) throw new Error(`${token} is ${value}, not a hex colour`);
  return Number.parseInt(hex, HEX_RADIX);
}

const RULE = /([^{}]+)\{([^{}]*)\}/gu;
const HIGH_CONTRAST = ':root[data-contrast="high"]';

function declarationsOf(css: string, selector: string): Map<string, string> {
  const declarations = new Map<string, string>();
  let found = false;
  for (const [, rule = "", body = ""] of css.matchAll(RULE)) {
    if (rule.trim() !== selector) continue;
    found = true;
    for (const [, name = "", value = ""] of body.matchAll(DECLARATION)) {
      declarations.set(name, value.trim());
    }
  }
  if (!found) throw new Error(`tokens.css has no ${selector}`);
  return declarations;
}

function shaderColor(object: Object3D | undefined): number {
  if (!(object instanceof Mesh) || !(object.material instanceof MeshBasicNodeMaterial)) {
    throw new Error("no overlay mesh");
  }
  const node = object.material.colorNode;
  if (!(node instanceof UniformNode) || !(node.value instanceof Color)) {
    throw new Error("no uniform overlay colour");
  }
  return node.value.getHex();
}

function linearHex(values: ArrayLike<number>, at = 0): number {
  return new Color(values[at] ?? 0, values[at + 1] ?? 0, values[at + 2] ?? 0).getHex();
}

const GLYPH_SLOT: AtlasSlot = {
  page: 0,
  texelX: 0,
  texelY: 0,
  width: 1,
  depth: 1,
  minX: 0,
  minZ: 0,
  maxX: 10,
  maxZ: 10,
  topLdu: 0,
};

function noChange(): void {}

function displayDocument(initial: string) {
  let contrast = initial;
  let changed: () => void = noChange;
  class Observer {
    constructor(callback: () => void) {
      changed = callback;
    }
    observe(): void {}
    disconnect(): void {}
  }
  const doc = {
    documentElement: {
      getAttribute: (name: string) => (name === "data-contrast" ? contrast : null),
    },
    defaultView: { MutationObserver: Observer },
  } as unknown as Document;
  return {
    doc,
    set(next: string): void {
      contrast = next;
      changed();
    },
  };
}

function verdict(backend: ThreeSceneBackend, tone: GhostTone): void {
  backend.setGhostVerdict({ tone, hit: null, blockers: [], precise: false });
}

function drawnColors(backend: ThreeSceneBackend): Map<string, number[]> {
  const arrows = backend["trackEndArrows"];
  const mesh = arrows.group.children[0];
  if (!(mesh instanceof Mesh) || Array.isArray(mesh.material)) throw new Error("no track ends");
  const camera = new PerspectiveCamera(40, 1, 20, 10000);
  camera.position.set(0, 50, 1000);
  camera.lookAt(0, 0, 0);
  camera.updateMatrixWorld();
  mesh.onBeforeRender(
    null as unknown as Parameters<Mesh["onBeforeRender"]>[0],
    new Scene(),
    camera,
    mesh.geometry,
    mesh.material,
    new Group(),
  );
  const slot = mesh.geometry.getAttribute("slotColor");
  const ends: number[] = [];
  for (let i = 0; i < mesh.geometry.instanceCount; i++) {
    ends.push(new Color(slot.getX(i), slot.getY(i), slot.getZ(i)).getHex());
  }

  const held = backend["plan"]["held"];
  const segments = held["segments"].geometry.getAttribute("heldInk");
  const glyph = held["pages"][0]?.buffers.geometry.getAttribute("ghostTint");
  if (!glyph) throw new Error("no held glyph tint");
  const fit = backend["plan"]["fitHeld"].children[0];
  if (!(fit instanceof LineSegments) || !(fit.material instanceof LineBasicNodeMaterial)) {
    throw new Error("no plan fit outline");
  }
  const colors = new Map<string, number[]>([
    ["--accent", [backend["ghostStreetMaterial"].color.getHex(), shaderColor(held["sideInk"])]],
    ["--cue-end-joinable", ends],
    [
      "--cue-selection",
      [
        backend["selectionStrokes"].coreSrgb,
        shaderColor(backend["planSelection"].group.children[0]),
        shaderColor(backend["planSelection"].group.children[2]),
      ],
    ],
    ["--cue-hover", [backend["hoverStrokes"].coreSrgb]],
    ["--cue-fits", [fit.material.color.getHex()]],
    [
      "--cue-refused",
      [
        backend["blockerStrokes"].coreSrgb,
        shaderColor(backend["planBlockers"].group.children[0]),
        shaderColor(backend["planBlockers"].group.children[2]),
        backend["ghostHit"].material.color.getHex(),
        held["refused"].value.getHex(),
        linearHex(segments.array, 0),
        linearHex(glyph.array, 0),
      ],
    ],
    ["--cue-warns", [linearHex(segments.array, 4)]],
  ]);
  return colors;
}

describe("the render side's design tokens", () => {
  it.each(["standard", "high"] as const)(
    "draws the accent and every canvas cue in the colour tokens.css gives it, starting in %s contrast, so the key beside the table matches what's drawn on it",
    async (initial) => {
      const css = await readFile(TOKENS_CSS, "utf8");
      const defaults = declarationsOf(css, ":root");
      const drawnDependencies = new Set<string>();
      for (const [token] of DRAWN_AS) {
        let current: string | undefined = token;
        while (current !== undefined && !drawnDependencies.has(current)) {
          drawnDependencies.add(current);
          current = REFERENCE.exec(defaults.get(current) ?? "")?.[1];
        }
      }
      for (const [, rule = "", body = ""] of css.matchAll(RULE)) {
        const selector = rule.trim();
        if (selector === ":root" || selector === HIGH_CONTRAST) continue;
        for (const [, name = ""] of body.matchAll(DECLARATION)) {
          expect(drawnDependencies.has(name), `${selector} changes ${name}`).toBe(false);
        }
      }
      const modes = {
        standard: defaults,
        high: new Map([...defaults, ...declarationsOf(css, HIGH_CONTRAST)]),
      };
      const display = displayDocument(initial);
      const backend = new ThreeSceneBackend();
      backend["watchContrast"](display.doc);
      backend.setTrackEnds([
        { xLdu: 0, yLdu: 16, zLdu: 0, headingRadians: 0, kind: "joinable", widthLdu: null },
      ]);
      const held = backend["plan"]["held"];
      held.show(
        {
          count: 2,
          slots: [GLYPH_SLOT, GLYPH_SLOT],
          outlines: [new Float32Array([0, 0, 10, 0]), new Float32Array([0, 10, 10, 10])],
          affines: new Float32Array(12),
          marks: new Uint8Array([GHOST_PART_REFUSED, GHOST_PART_WARNED]),
        },
        [new AtlasPage()],
      );

      const sequence = [initial, initial === "high" ? "standard" : "high", initial] as const;
      for (const mode of sequence) {
        verdict(backend, "refused");
        backend["liveChanged"] = false;
        const previous = backend["contrast"];
        display.set(mode);
        expect(backend.needsFrame() || previous === mode).toBe(true);
        const declarations = modes[mode];
        expect(backend["ghostStrokes"].coreSrgb).toBe(resolved(declarations, "--cue-refused"));
        expect(backend["ghostMaterials"].tint.emissive).toBe(
          resolved(declarations, "--cue-refused"),
        );
        const actual = drawnColors(backend);
        expect(actual.get("--cue-end-joinable")).toHaveLength(2);
        const result: Array<[string, string]> = [];
        const expected: Array<[string, string]> = [];
        for (const [token, srgb] of DRAWN_AS) {
          for (const value of actual.get(token) ?? [srgb]) {
            result.push([token, value.toString(HEX_RADIX)]);
            expected.push([token, resolved(declarations, token).toString(HEX_RADIX)]);
          }
        }
        expect(result).toEqual(expected);

        for (const [tone, token] of [
          ["fits", "--cue-fits"],
          ["mates", "--cue-fits"],
          ["warns", "--cue-warns"],
          ["refused", "--cue-refused"],
        ] as const) {
          verdict(backend, tone);
          expect(backend["ghostStrokes"].coreSrgb).toBe(resolved(declarations, token));
          expect(held["ink"].value.getHex()).toBe(
            resolved(declarations, tone === "warns" || tone === "refused" ? token : "--cue-ink"),
          );
        }
      }
    },
  );
});
