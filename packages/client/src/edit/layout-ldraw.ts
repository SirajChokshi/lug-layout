import { articulatedMatrix, type KernelArticulation, type LayerTable } from "@brr/domain";
import type { Placeable } from "./placeable.ts";
import type {
  LayoutColourInput,
  LayoutFieldPose,
  LayoutFileInput,
  LayoutModelInput,
  LayoutPlacementInput,
  LayoutPoseInput,
} from "@brr/import";
import type { Pose16 } from "@brr/math";
import { INSTANCE_MATRIX_FLOATS } from "@brr/render";
import type { LdrawCatalog } from "../catalog/placeable-catalog.ts";
import { inheritedColorOf } from "../scene/file-colors.ts";
import type { ColorTable } from "../scene/viewer-scene.ts";
import type { PartAsset } from "@brr/catalog";
import type { PlacedModel } from "./placed-chunks.ts";
import type { LaidTrackPose } from "./track-drawing.ts";
import type { LdrawExportHeader } from "./world-session.ts";

const INHERITED_COLOR = 16;

export interface LayoutLdrawSource {
  readonly models: ReadonlyArray<PlacedModel>;
  readonly track: ReadonlyArray<LaidTrackPose>;
  readonly layers: LayerTable;
  readonly trains: number;
  readonly unloaded: number;
}

function fieldPose(pose: Pose16): LayoutFieldPose {
  return {
    position: pose.position.map((coefficient) => coefficient.toString()),
    heading: pose.heading,
  };
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function notesOf(
  header: LdrawExportHeader,
  source: LayoutLdrawSource,
  thirdParty: number,
): string[] {
  const notes = ["Exported from Brick Railroad.", header.disclaimer];
  if (source.trains > 0) {
    notes.push(
      `${counted(source.trains, "train on the rails isn't", "trains on the rails aren't")} in this file: a train has no pose of its own, only where Play runs it.`,
    );
  }
  if (source.unloaded > 0) {
    notes.push(
      `${counted(source.unloaded, "placement that didn't load isn't", "placements that didn't load aren't")} in this file.`,
    );
  }
  const named = source.models.filter(({ handle }) => handle.name !== null).length;
  if (named > 0) {
    notes.push(
      `${counted(named, "name given to a model isn't", "names given to models aren't")} in this file.`,
    );
  }
  if (source.models.some(({ handle }) => handle.group !== null)) {
    notes.push("Groups of models aren't in this file.");
  }
  if (thirdParty > 0) {
    notes.push(
      `${counted(thirdParty, "third-party part is", "third-party parts are")} named here by file name only and ${thirdParty === 1 ? "isn't" : "aren't"} in the official LDraw library.`,
    );
  }
  notes.push(header.credits);
  return notes;
}

function trackPose(laid: LaidTrackPose): LayoutPoseInput {
  return {
    kind: "field",
    pose: fieldPose(laid.pose),
    frame: laid.frame,
    frameHalfSteps: laid.frameHalfSteps,
    y: laid.y,
    ...(laid.shear === null
      ? {}
      : {
          shear: {
            low: fieldPose(laid.shear.low),
            high: fieldPose(laid.shear.high),
            risePlates: laid.shear.risePlates,
          },
        }),
  };
}

export function snapshotLayoutLdrawSource(source: LayoutLdrawSource): LayoutLdrawSource {
  return {
    models: source.models.map((model) => {
      const { handle } = model;
      const placement = {
        chunkKey: handle.chunkKey,
        slot: handle.slot,
        generation: handle.generation,
        live: handle.live,
        refId: handle.refId,
        colorId: handle.colorId,
        x: handle.x,
        z: handle.z,
        yPlates: handle.yPlates,
        rot: handle.rot,
        layer: handle.layer,
        group: handle.group,
        owner: handle.owner,
        name: handle.name,
      };
      return { ...model, handle: placement };
    }),
    track: source.track.map((laid) => ({
      ...laid,
      pose: copiedPose(laid.pose),
      frame: [laid.frame[0], laid.frame[1]],
      shear:
        laid.shear === null
          ? null
          : { ...laid.shear, low: copiedPose(laid.shear.low), high: copiedPose(laid.shear.high) },
    })),
    layers: source.layers,
    trains: source.trains,
    unloaded: source.unloaded,
  };
}

function copiedPose(pose: Pose16): Pose16 {
  return { position: [...pose.position], heading: pose.heading };
}

export async function layoutLdrawInput(
  header: LdrawExportHeader,
  source: LayoutLdrawSource,
  catalog: LdrawCatalog,
  parts: ReadonlyArray<PartAsset>,
  colors: ColorTable,
  stem: string,
): Promise<LayoutFileInput> {
  const groups = new Map<number, LayoutPlacementInput[]>();
  const group = (layer: number): LayoutPlacementInput[] => {
    const known = groups.get(layer);
    if (known) return known;
    const made: LayoutPlacementInput[] = [];
    groups.set(layer, made);
    return made;
  };
  const models = new Map<string, LayoutModelInput>();
  const thirdParty = new Set<string>();
  const libraryPath = (partId: string): string => {
    if (catalog.isThirdParty(partId)) thirdParty.add(partId);
    return catalog.partPath(partId);
  };

  const files = new Map<number, Awaited<ReturnType<LdrawCatalog["modelFile"]>>>();
  for (const { handle, placeable } of source.models) {
    let file = files.get(handle.refId);
    if (file === undefined) {
      file = await catalog.modelFile(handle.refId);
      files.set(handle.refId, file);
    }
    const lattice = {
      kind: "lattice",
      x: handle.x,
      z: handle.z,
      yPlates: handle.yPlates,
      turn: handle.rot,
    } as const;
    if (file.kind === "part") {
      group(handle.layer).push({
        color: handle.colorId,
        target: { kind: "part", path: file.path },
        pose: { ...lattice, shift: placeable.frameShift },
      });
      continue;
    }
    if (!models.has(file.key)) {
      if (file.kind === "original") {
        models.set(file.key, { kind: "original", key: file.key, name: file.name, text: file.text });
      } else {
        models.set(
          file.key,
          drawnModel(
            placeable,
            file.key,
            file.name,
            file.notes,
            file.source,
            catalog,
            libraryPath,
            parts,
            colors,
          ),
        );
      }
    }
    const shift: readonly [number, number, number] =
      file.kind === "original"
        ? [
            placeable.frameShift[0] + placeable.seatOffset[0],
            placeable.frameShift[1] + placeable.seatOffset[1],
            placeable.frameShift[2] + placeable.seatOffset[2],
          ]
        : [0, 0, 0];
    group(handle.layer).push({
      color: file.kind === "original" ? inheritedColorOf(placeable) : INHERITED_COLOR,
      target: { kind: "model", key: file.key },
      pose: { ...lattice, shift },
    });
  }

  for (const laid of source.track) {
    group(laid.layer).push({
      color: laid.color,
      target: { kind: "part", path: libraryPath(laid.partId) },
      pose: trackPose(laid),
    });
  }

  const ordered = source.layers.layers.filter((layer) => groups.has(layer.id));
  const listed = new Set(ordered.map((layer) => layer.id));
  const unlisted = [...groups.keys()].filter((layer) => !listed.has(layer));
  return {
    name: `${stem}.ldr`,
    title: header.worldName,
    notes: notesOf(header, source, thirdParty.size),
    groups: [
      ...ordered.map((layer) => ({
        name: `${layer.name}.ldr`,
        notes: layer.visible ? [] : ["This layer is hidden in Brick Railroad."],
        placements: groups.get(layer.id) ?? [],
      })),
      ...unlisted.map((layer) => ({
        name: `Layer ${layer}.ldr`,
        notes: [],
        placements: groups.get(layer) ?? [],
      })),
    ],
    models: [...models.values()],
    colours: definedColours([...groups.values()].flat(), [...models.values()], colors),
  };
}

function drawnModel(
  placeable: Placeable,
  key: string,
  name: string,
  notes: ReadonlyArray<string>,
  source: string | null,
  catalog: LdrawCatalog,
  libraryPath: (partId: string) => string,
  parts: ReadonlyArray<PartAsset>,
  colors: ColorTable,
  articulation?: KernelArticulation,
): LayoutModelInput {
  const { parts: placed, partTransforms } = placeable;
  const drawn = [];
  const inline = new Set<string>();
  for (let i = 0; i < partTransforms.count; i++) {
    const partId = parts[partTransforms.partIndex[i] ?? 0]?.id;
    if (partId === undefined) throw new Error(`${placeable.label} draws an unknown part`);
    const reference = libraryPath(partId);
    if (catalog.isCustom(partId)) inline.add(reference);
    drawn.push({
      color: colors.codeAt(placed.colorIndex[i] ?? 0),
      reference,
      matrix:
        articulatedMatrix(articulation, i) ??
        Array.from(
          partTransforms.matrices.subarray(
            i * INSTANCE_MATRIX_FLOATS,
            (i + 1) * INSTANCE_MATRIX_FLOATS,
          ),
        ),
    });
  }
  return { kind: "drawn", key, name, notes, parts: drawn, source, inline: [...inline] };
}

export async function seatedModelInput(
  placeable: Placeable,
  refId: number,
  articulation: KernelArticulation,
  catalog: LdrawCatalog,
  parts: ReadonlyArray<PartAsset>,
  colors: ColorTable,
): Promise<LayoutFileInput> {
  const file = await catalog.modelFile(refId);
  if (file.kind === "part") throw new Error(`${placeable.label} is a single part`);
  const source = file.kind === "original" ? file.text : file.source;
  const notes = file.kind === "drawn" ? [...file.notes] : [`Taken from ${file.name}.`];
  if (source !== null) {
    for (const line of source.split(/\r?\n/u)) {
      if (/^0\s+(Author:|!LICENSE\b)/u.test(line.trim())) notes.push(line.trim().slice(2));
    }
  }
  const name = `${placeable.label.replace(/\.(ldr|mpd|dat|io)$/iu, "")} (seated).ldr`;
  const model = drawnModel(
    placeable,
    "seated",
    "brr-seated.ldr",
    [...new Set(notes)],
    source,
    catalog,
    catalog.partPath,
    parts,
    colors,
    articulation,
  );
  return {
    name,
    title: name.replace(/\.ldr$/u, ""),
    notes: [],
    groups: [
      {
        name: "brr-seated-layer.ldr",
        notes: [],
        placements: [
          {
            color: INHERITED_COLOR,
            target: { kind: "model", key: model.key },
            pose: { kind: "lattice", x: 0, z: 0, yPlates: 0, turn: 0, shift: [0, 0, 0] },
          },
        ],
      },
    ],
    models: [model],
    colours: definedColours([], [model], colors),
  };
}

function rgbOf(srgb: number): readonly [number, number, number] {
  return [(srgb >> 16) & 0xff, (srgb >> 8) & 0xff, srgb & 0xff];
}

function hexRgb(hex: string): readonly [number, number, number] {
  return rgbOf(Number.parseInt(hex.slice(1), 16));
}

function definedColours(
  placements: ReadonlyArray<LayoutPlacementInput>,
  models: ReadonlyArray<LayoutModelInput>,
  colors: ColorTable,
): LayoutColourInput[] {
  const used = new Set<number>(placements.map((placement) => placement.color));
  for (const model of models) {
    if (model.kind === "drawn") for (const part of model.parts) used.add(part.color);
  }
  return [...used].flatMap((code) => {
    const defined = colors.definedColor(code);
    if (defined === null) return [];
    const { material } = defined;
    return [
      {
        code,
        name: defined.name,
        rgb: rgbOf(defined.srgb),
        alpha: defined.alpha,
        edge: rgbOf(defined.edgeSrgb),
        finish: defined.finish ?? null,
        luminance: defined.luminance ?? null,
        material:
          material === undefined
            ? null
            : material.kind === "fabric"
              ? { kind: "fabric", fabric: material.fabric }
              : {
                  kind: material.kind,
                  rgb: hexRgb(material.rgb),
                  ...(material.alpha === undefined ? {} : { alpha: material.alpha }),
                  ...(material.luminance === undefined ? {} : { luminance: material.luminance }),
                  fraction: material.fraction,
                  ...(material.kind === "glitter" ? { vfraction: material.vfraction } : {}),
                  ...(material.size === undefined ? {} : { size: material.size }),
                  ...(material.minSize === undefined ? {} : { minSize: material.minSize }),
                  ...(material.maxSize === undefined ? {} : { maxSize: material.maxSize }),
                },
      },
    ];
  });
}

const STANDING_MODEL = "0 !BRR STANDING ";

export function standingModelOf(text: string): string | null {
  const lines = text.split(/\r?\n/u);
  const seated = lines.indexOf("0 FILE brr-seated.ldr");
  if (seated < 0) return null;
  if (
    seated > 0 &&
    !lines
      .slice(0, seated)
      .filter((line) => line.startsWith("0 FILE "))
      .every((line) => line.startsWith("0 FILE brr-frame-"))
  ) {
    return null;
  }
  for (const line of lines.slice(seated + 1)) {
    if (line.startsWith("0 FILE ")) break;
    if (line.startsWith(STANDING_MODEL)) return line.slice(STANDING_MODEL.length) || null;
  }
  return null;
}

export function seatedModelText(exported: string, standing: string): string {
  const sections: string[][] = [];
  for (const line of exported.split(/\r?\n/u)) {
    if (line.startsWith("0 FILE ")) sections.push([line]);
    else sections.at(-1)?.push(line);
  }
  const seated = sections.findIndex((section) => section[0] === "0 FILE brr-seated.ldr");
  if (seated < 0) throw new Error("The seated model could not be written");
  const lines = sections.slice(seated).flat();
  const next = lines.findIndex((line, index) => index > 0 && line.startsWith("0 FILE "));
  const kept = lines.filter(
    (line, index) => line !== "0 !BRR FRAME ORIGIN" || (next >= 0 && index > next),
  );
  kept.splice(1, 0, `${STANDING_MODEL}${standing}`);
  return kept.join("\n");
}
