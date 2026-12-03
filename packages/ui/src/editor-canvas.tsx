import type {
  EditorOptions,
  IEditor,
  IInputController,
  IPaletteDrag,
  PointerInput,
} from "@brr/client";
import { useEffect, useRef } from "react";
import { carriesPaletteItem } from "./palette-drag.ts";
import { carriesFiles, importModelFiles } from "./model-files.ts";
import { LAYOUT_ID } from "./skip-links.tsx";

const LAYOUT_LABEL =
  "Layout. Arrow keys move the keyboard cursor, Shift moves it 8 studs, Enter places or selects at it, and ] and [ step through placements.";

function ndc(canvas: HTMLCanvasElement, event: MouseEvent): readonly [number, number] {
  const rect = canvas.getBoundingClientRect();
  return [
    ((event.clientX - rect.left) / rect.width) * 2 - 1,
    1 - ((event.clientY - rect.top) / rect.height) * 2,
  ];
}

function pointerInput(canvas: HTMLCanvasElement, event: MouseEvent): PointerInput {
  const [ndcX, ndcY] = ndc(canvas, event);
  return {
    pointerId: event instanceof PointerEvent ? event.pointerId : 0,
    button: event.button,
    clientX: event.clientX,
    clientY: event.clientY,
    ndcX,
    ndcY,
    shiftKey: event.shiftKey,
    ctrlKey: event.ctrlKey,
    metaKey: event.metaKey,
    altKey: event.altKey,
    timeStampMs: event.timeStamp,
  };
}

function gestureScale(event: Event): number | null {
  return "scale" in event && typeof event.scale === "number" ? event.scale : null;
}

function showInputState(
  canvas: HTMLCanvasElement,
  marquee: HTMLDivElement | null,
  input: IInputController,
): void {
  const { cursor, drag, spaceHeld, marquee: box } = input.snapshot();
  if (cursor === null) delete canvas.dataset["cursor"];
  else canvas.dataset["cursor"] = cursor;
  if (drag === null) delete canvas.dataset["drag"];
  else canvas.dataset["drag"] = drag;
  if (spaceHeld) canvas.dataset["space"] = "";
  else delete canvas.dataset["space"];
  if (!marquee) return;
  marquee.hidden = box === null;
  if (box === null) return;
  marquee.style.left = `${box.left}px`;
  marquee.style.top = `${box.top}px`;
  marquee.style.width = `${box.width}px`;
  marquee.style.height = `${box.height}px`;
}

interface EditorCanvasProps {
  readonly editor: IEditor;
  readonly input: IInputController;
  readonly paletteDrag: IPaletteDrag;
  readonly options: EditorOptions;
}

export function EditorCanvas({ editor, input, paletteDrag, options }: EditorCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const marqueeRef = useRef<HTMLDivElement>(null);
  const started = useRef(false);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || started.current) return;
    started.current = true;
    void editor.start(canvas, options);
  }, [editor, options]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    showInputState(canvas, marqueeRef.current, input);
    return input.subscribe(() => showInputState(canvas, marqueeRef.current, input));
  }, [input]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    let gestureLastScale = 1;
    const onPointerDown = (event: PointerEvent): void => {
      if (input.pointerDown(pointerInput(canvas, event))) {
        canvas.setPointerCapture(event.pointerId);
      }
    };
    const onPointerMove = (event: PointerEvent): void => {
      input.pointerMove(pointerInput(canvas, event));
    };
    const onPointerUp = (event: PointerEvent): void => {
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      input.pointerUp(pointerInput(canvas, event), event.type === "pointercancel");
    };
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const [x, y] = ndc(canvas, event);
      input.wheel({
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        ndcX: x,
        ndcY: y,
      });
    };
    const onGestureStart = (event: Event): void => {
      event.preventDefault();
      gestureLastScale = gestureScale(event) ?? 1;
    };
    const onGestureChange = (event: Event): void => {
      event.preventDefault();
      const scale = gestureScale(event);
      if (scale === null) return;
      input.pinch(scale / gestureLastScale);
      gestureLastScale = scale;
    };
    const onDoubleClick = (event: MouseEvent): void => {
      input.doubleClick(pointerInput(canvas, event));
    };
    const onContextMenu = (event: Event): void => event.preventDefault();
    const onLeave = (): void => input.pointerLeave();
    const onDragOver = (event: DragEvent): void => {
      if (carriesFiles(event)) {
        event.preventDefault();
        if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
        return;
      }
      if (!carriesPaletteItem(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      const [x, y] = ndc(canvas, event);
      input.hover(x, y);
    };
    const onDrop = (event: DragEvent): void => {
      if (carriesFiles(event)) {
        event.preventDefault();
        const [x, y] = ndc(canvas, event);
        void importModelFiles(editor, event.dataTransfer?.files ?? []).then((imported) => {
          if (!imported) return;
          input.hover(x, y);
          editor.click(x, y, performance.now());
        });
        return;
      }
      if (!carriesPaletteItem(event)) return;
      event.preventDefault();
      const [x, y] = ndc(canvas, event);
      paletteDrag.drop(x, y, event.timeStamp);
    };
    canvas.addEventListener("pointerdown", onPointerDown);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("gesturestart", onGestureStart);
    canvas.addEventListener("gesturechange", onGestureChange);
    canvas.addEventListener("contextmenu", onContextMenu);
    canvas.addEventListener("dblclick", onDoubleClick);
    canvas.addEventListener("dragover", onDragOver);
    canvas.addEventListener("dragleave", onLeave);
    canvas.addEventListener("drop", onDrop);
    return () => {
      canvas.removeEventListener("pointerdown", onPointerDown);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("gesturestart", onGestureStart);
      canvas.removeEventListener("gesturechange", onGestureChange);
      canvas.removeEventListener("contextmenu", onContextMenu);
      canvas.removeEventListener("dblclick", onDoubleClick);
      canvas.removeEventListener("dragover", onDragOver);
      canvas.removeEventListener("dragleave", onLeave);
      canvas.removeEventListener("drop", onDrop);
    };
  }, [editor, input, paletteDrag]);

  return (
    <main aria-label="Layout">
      <canvas
        ref={canvasRef}
        id={LAYOUT_ID}
        className="scene"
        tabIndex={0}
        role="application"
        aria-roledescription="layout"
        aria-label={LAYOUT_LABEL}
      />
      <div ref={marqueeRef} className="marquee" hidden />
    </main>
  );
}
