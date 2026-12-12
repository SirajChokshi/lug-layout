import { SHOWCASE_RENDERER, type IShowcaseRenderer } from "@brr/render";
import { inject, injectable } from "inversify";
import type { IEditorCamera } from "../camera/editor-camera.ts";
import type { IEditor } from "../edit/editor.ts";
import { errorText } from "../edit/error-text.ts";
import { exportFileName } from "../edit/export-file-name.ts";
import type { IOutcomes } from "../outcomes/outcome-channel.ts";
import { EDITOR, EDITOR_CAMERA, OUTCOMES, TRADEMARK_DISCLAIMER } from "../tokens.ts";

export type PictureScale = 1 | 2;

export type PictureStatus =
  | { readonly kind: "idle" }
  | { readonly kind: "saving" }
  | {
      readonly kind: "saved";
      readonly fileName: string;
      readonly widthPx: number;
      readonly heightPx: number;
    }
  | { readonly kind: "failed"; readonly reason: string };

export interface ShowcaseSnapshot {
  readonly on: boolean;
  readonly picture: PictureStatus;
}

export interface SavedPicture {
  readonly fileName: string;
  readonly blob: Blob;
}

export interface IShowcase {
  subscribe(listener: () => void): () => void;
  snapshot(): ShowcaseSnapshot;
  setOn(on: boolean): void;
  savePicture(scale: PictureScale): Promise<SavedPicture | null>;
}

const PICTURE_EXTENSION = "png";
const PICTURE_TYPE = "image/png";
const PLAN_VIEW = "plan";
const ORBIT_VIEW = "3d";
const DOUBLE_SCALE = "2x";
const CAPTION_FONT_CSS_PX = 11;
const CAPTION_PADDING_CSS_PX = 5;
const CAPTION_FONT_FAMILY = "system-ui, sans-serif";
const CAPTION_BACKING = "rgba(255, 255, 255, 0.72)";
const CAPTION_INK = "rgba(20, 20, 20, 0.85)";

function drawCaption(canvas: OffscreenCanvas, text: string, pixelsPerCssPx: number): void {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("this browser has no 2D canvas to caption the picture on");
  const fontPx = Math.round(CAPTION_FONT_CSS_PX * pixelsPerCssPx);
  const padding = Math.round(CAPTION_PADDING_CSS_PX * pixelsPerCssPx);
  context.font = `${fontPx}px ${CAPTION_FONT_FAMILY}`;
  const width = Math.ceil(context.measureText(text).width) + 2 * padding;
  const height = fontPx + 2 * padding;
  const left = canvas.width - width;
  const top = canvas.height - height;
  context.fillStyle = CAPTION_BACKING;
  context.fillRect(left, top, width, height);
  context.fillStyle = CAPTION_INK;
  context.textBaseline = "middle";
  context.fillText(text, left + padding, top + height / 2);
}

@injectable()
export class Showcase implements IShowcase {
  private readonly listeners = new Set<() => void>();
  private state: ShowcaseSnapshot = { on: false, picture: { kind: "idle" } };

  constructor(
    @inject(SHOWCASE_RENDERER) private readonly renderer: IShowcaseRenderer,
    @inject(EDITOR) private readonly editor: IEditor,
    @inject(EDITOR_CAMERA) private readonly camera: IEditorCamera,
    @inject(TRADEMARK_DISCLAIMER) private readonly disclaimer: string,
    @inject(OUTCOMES) private readonly outcomes: Pick<IOutcomes, "dropShown">,
  ) {}

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  snapshot(): ShowcaseSnapshot {
    return this.state;
  }

  private update(patch: Partial<ShowcaseSnapshot>): void {
    this.state = { ...this.state, ...patch };
    for (const listener of this.listeners) listener();
  }

  setOn(on: boolean): void {
    if (on === this.state.on) return;
    if (on) this.putDownTools();
    else this.outcomes.dropShown();
    this.renderer.setOverlaysShown(!on);
    this.update({ on, picture: { kind: "idle" } });
  }

  private putDownTools(): void {
    const { mode, gesture, fillDraft } = this.editor.snapshot();
    if (mode !== "select") this.editor.chooseItem(null);
    else if (gesture !== null || fillDraft !== null) this.editor.cancelGesture();
  }

  async savePicture(scale: PictureScale): Promise<SavedPicture | null> {
    if (this.state.picture.kind === "saving") return null;
    const fileName = exportFileName(
      this.editor.snapshot().world?.name ?? "",
      [
        this.camera.snapshot().mode === "plan" ? PLAN_VIEW : ORBIT_VIEW,
        scale === 2 ? DOUBLE_SCALE : "",
      ],
      PICTURE_EXTENSION,
    );
    this.update({ picture: { kind: "saving" } });
    try {
      const { canvas, pixelsPerCssPx } = this.renderer.capturePicture(scale);
      drawCaption(canvas, this.disclaimer, pixelsPerCssPx);
      const blob = await canvas.convertToBlob({ type: PICTURE_TYPE });
      this.update({
        picture: { kind: "saved", fileName, widthPx: canvas.width, heightPx: canvas.height },
      });
      return { fileName, blob };
    } catch (error) {
      this.update({ picture: { kind: "failed", reason: errorText(error) } });
      return null;
    }
  }
}
