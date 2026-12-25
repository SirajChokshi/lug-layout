import { CHUNK_LDU, lduFromMm } from "@brr/math";
import type { GroundUnderlay } from "@brr/render";
import { decode, type Issue } from "@brr/schema/decode";
import { OPACITY_PERCENT_MAX, UnderlayRecordV2, type PixelPoint } from "@brr/schema/world";
import { contentSha256 } from "@brr/storage";
import { inject, injectable } from "inversify";
import type { IEditorCamera } from "../camera/editor-camera.ts";
import { errorText } from "../edit/error-text.ts";
import { worldReadOnly, type IWorldSession, type WorldUnderlay } from "../edit/world-session.ts";
import type { ITableGround } from "../ground/table-ground.ts";
import { EDITOR_CAMERA, TABLE_GROUND, WORLD_SESSION } from "../tokens.ts";
import {
  UNDECODABLE_UNDERLAY_IMAGE,
  underlayImageIssue,
  underlayImageType,
} from "./underlay-image.ts";

const UNDERLAY_DEFAULT_OPACITY_PERCENT = 50;
const PATH = "underlay";
const READ_ONLY = "can't be edited: this world can't be changed in this tab right now";
const LOCKED = "is locked: unlock it to move, rescale, replace or remove it";
const NO_IMAGE = "has no image yet: choose a PNG or JPEG floor plan";
const EDITABLE_WHEN_LOCKED: ReadonlySet<string> = new Set(["opacity", "locked"]);

export interface UnderlayFile {
  readonly name: string;
  readonly bytes: Uint8Array;
}

export type UnderlayPatch = Partial<Omit<UnderlayRecordV2, "image">>;

export interface UnderlayView {
  readonly record: UnderlayRecordV2;
  readonly name: string;
  readonly image: Blob;
  readonly mmPerPixel: number;
  readonly undrawn: string | null;
}

export interface IUnderlayService {
  subscribe(listener: () => void): () => void;
  view(): UnderlayView | null;
  imageIssue(file: UnderlayFile): Promise<string | null>;
  edit(patch: UnderlayPatch, file?: UnderlayFile): Promise<ReadonlyArray<Issue>>;
  remove(): Promise<ReadonlyArray<Issue>>;
}

interface UnderlayEdit {
  readonly held: WorldUnderlay | null;
  readonly issues: ReadonlyArray<Issue>;
}

function refusal(path: string, message: string): UnderlayEdit["issues"] {
  return [{ path, message }];
}

function pixelSpan(from: PixelPoint, to: PixelPoint): number {
  return Math.hypot(to[0] - from[0], to[1] - from[1]);
}

function rescaledInPlace(before: UnderlayRecordV2, after: UnderlayRecordV2): UnderlayRecordV2 {
  const lduPerPixel = lduFromMm(after.distanceMm / pixelSpan(after.from, after.to));
  return {
    ...after,
    x: before.x + Math.round((after.from[0] - before.from[0]) * lduPerPixel),
    z: before.z + Math.round((after.from[1] - before.from[1]) * lduPerPixel),
  };
}

function underlayView(
  { record, file }: WorldUnderlay,
  image: Blob,
  undrawn: string | null,
): UnderlayView {
  return {
    record,
    name: file.name,
    image,
    mmPerPixel: record.distanceMm / pixelSpan(record.from, record.to),
    undrawn,
  };
}

function groundUnderlay(
  { record, image, mmPerPixel }: UnderlayView,
  undrawn: () => void,
): GroundUnderlay {
  const lduPerPixel = lduFromMm(mmPerPixel);
  return {
    image,
    cornerX: record.x - record.from[0] * lduPerPixel,
    cornerZ: record.z - record.from[1] * lduPerPixel,
    lduPerPixel,
    opacity: record.opacity / OPACITY_PERCENT_MAX,
    undrawn,
  };
}

@injectable()
export class UnderlayService implements IUnderlayService {
  private readonly listeners = new Set<() => void>();
  private shown: WorldUnderlay | null = null;
  private current: UnderlayView | null = null;

  constructor(
    @inject(WORLD_SESSION) private readonly session: IWorldSession,
    @inject(TABLE_GROUND) private readonly ground: Pick<ITableGround, "setUnderlay">,
    @inject(EDITOR_CAMERA) private readonly camera: Pick<IEditorCamera, "target">,
  ) {
    session.subscribe(() => this.sessionChanged());
    this.sessionChanged();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  view(): UnderlayView | null {
    return this.current;
  }

  imageIssue(file: UnderlayFile): Promise<string | null> {
    return underlayImageIssue(file.name, file.bytes);
  }

  edit(patch: UnderlayPatch, file?: UnderlayFile): Promise<ReadonlyArray<Issue>> {
    return this.applied((before) => this.edited(before, patch, file));
  }

  remove(): Promise<ReadonlyArray<Issue>> {
    return this.applied(async (before) => {
      const locked = this.locked(before, true);
      return locked ? { held: before, issues: refusal(PATH, locked) } : { held: null, issues: [] };
    });
  }

  private async applied(
    change: (before: WorldUnderlay | null) => Promise<UnderlayEdit>,
  ): Promise<ReadonlyArray<Issue>> {
    let issues: ReadonlyArray<Issue> = [];
    try {
      const kept = await this.session.editUnderlay(async (before) => {
        if (worldReadOnly(this.session.view())) {
          issues = refusal(PATH, READ_ONLY);
          return before;
        }
        const next = await change(before);
        issues = next.issues;
        return next.held;
      });
      if (!kept) return refusal(PATH, READ_ONLY);
    } catch (error) {
      return refusal(PATH, `couldn't be stored on this device: ${errorText(error)}`);
    }
    return issues;
  }

  private async edited(
    before: WorldUnderlay | null,
    patch: UnderlayPatch,
    file: UnderlayFile | undefined,
  ): Promise<UnderlayEdit> {
    const touchesLocked =
      file !== undefined || Object.keys(patch).some((key) => !EDITABLE_WHEN_LOCKED.has(key));
    const locked = this.locked(before, touchesLocked);
    if (locked) return { held: before, issues: refusal(PATH, locked) };
    const issue = file ? await this.imageIssue(file) : null;
    if (issue !== null) return { held: before, issues: refusal(`${PATH}.image`, issue) };
    const bytes = file?.bytes.slice();
    const image =
      file && bytes ? { sha256: await contentSha256(bytes), name: file.name, bytes } : before?.file;
    if (image === undefined) return { held: before, issues: refusal(`${PATH}.image`, NO_IMAGE) };
    const scaled = decode(
      UnderlayRecordV2,
      { ...(before?.record ?? this.newRecord()), ...patch, image: image.sha256 },
      PATH,
    );
    const record =
      scaled.ok && before && !file && patch.from
        ? decode(
            UnderlayRecordV2,
            { ...rescaledInPlace(before.record, scaled.value), ...patch },
            PATH,
          )
        : scaled;
    return record.ok
      ? { held: { record: record.value, file: image }, issues: [] }
      : { held: before, issues: record.issues };
  }

  private newRecord(): UnderlayPatch {
    const { x, z } = this.camera.target();
    return {
      x: Math.floor(x / CHUNK_LDU) * CHUNK_LDU,
      z: Math.floor(z / CHUNK_LDU) * CHUNK_LDU,
      opacity: UNDERLAY_DEFAULT_OPACITY_PERCENT,
      locked: false,
    };
  }

  private locked(before: WorldUnderlay | null, touchesLocked: boolean): string | null {
    return before?.record.locked && touchesLocked ? LOCKED : null;
  }

  private sessionChanged(): void {
    const underlay = this.session.underlay();
    if (underlay === this.shown) return;
    const sameImage = this.current !== null && underlay?.file === this.shown?.file;
    const image = sameImage
      ? this.current?.image
      : underlay &&
        new Blob([underlay.file.bytes.slice()], {
          type: underlayImageType(underlay.file.bytes) ?? "",
        });
    this.shown = underlay;
    const undrawn = sameImage ? (this.current?.undrawn ?? null) : null;
    this.current = underlay && image ? underlayView(underlay, image, undrawn) : null;
    const current = this.current;
    this.ground.setUnderlay(current && groundUnderlay(current, () => this.undrawn(current.image)));
    for (const listener of this.listeners) listener();
  }

  private undrawn(image: Blob): void {
    const current = this.current;
    if (current?.image !== image || current.undrawn !== null) return;
    this.current = { ...current, undrawn: `${current.name} ${UNDECODABLE_UNDERLAY_IMAGE}` };
    for (const listener of this.listeners) listener();
  }
}
