import type {
  EditorOptions,
  IClubLibrary,
  IEditor,
  IInputController,
  IPaletteDrag,
  IShowcase,
  ScreenRect,
} from "@brr/client";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { carriesPaletteItem } from "./palette-drag.ts";
import {
  carriesFiles,
  droppedFiles,
  droppedFolder,
  importModelFiles,
  openDroppedFolder,
  openDroppedMap,
} from "./model-files.ts";
import { coveredByPanel } from "./safe-area.ts";
import { LAYOUT_ID } from "./skip-links.tsx";
import { isTyping } from "./use-editor-input.ts";

const LAYOUT_LABEL =
  "Layout. Arrow keys move the keyboard cursor, Shift moves it 8 studs, Enter places or selects at it, and ] and [ step through placements.";

const TOUCH = "touch";

interface ViewRect {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

interface CanvasPointer {
  pointerId: number;
  touch: boolean;
  button: number;
  clientX: number;
  clientY: number;
  ndcX: number;
  ndcY: number;
  shiftKey: boolean;
  ctrlKey: boolean;
  metaKey: boolean;
  altKey: boolean;
  timeStampMs: number;
  readonly view: ScreenRect;
}

function overFileChooser({ target }: DragEvent): boolean {
  return target instanceof HTMLInputElement && target.type === "file" && !target.disabled;
}

function readView(canvas: HTMLCanvasElement, view: ViewRect): void {
  const rect = canvas.getBoundingClientRect();
  view.left = rect.left;
  view.top = rect.top;
  view.right = rect.right;
  view.bottom = rect.bottom;
}

function ndcX(view: ScreenRect, clientX: number): number {
  return ((clientX - view.left) / (view.right - view.left)) * 2 - 1;
}

function ndcY(view: ScreenRect, clientY: number): number {
  return 1 - ((clientY - view.top) / (view.bottom - view.top)) * 2;
}

function offCanvas(view: ScreenRect, { clientX, clientY }: PointerEvent): boolean {
  return (
    clientX < view.left ||
    clientX >= view.right ||
    clientY < view.top ||
    clientY >= view.bottom ||
    coveredByPanel(clientX, clientY)
  );
}

function readPointer(pointer: CanvasPointer, event: MouseEvent): CanvasPointer {
  const isPointer = event instanceof PointerEvent;
  pointer.pointerId = isPointer ? event.pointerId : 0;
  pointer.touch = isPointer && event.pointerType === TOUCH;
  pointer.button = event.button;
  pointer.clientX = event.clientX;
  pointer.clientY = event.clientY;
  pointer.ndcX = ndcX(pointer.view, event.clientX);
  pointer.ndcY = ndcY(pointer.view, event.clientY);
  pointer.shiftKey = event.shiftKey;
  pointer.ctrlKey = event.ctrlKey;
  pointer.metaKey = event.metaKey;
  pointer.altKey = event.altKey;
  pointer.timeStampMs = event.timeStamp;
  return pointer;
}

function gestureScale(event: Event): number | null {
  return "scale" in event && typeof event.scale === "number" ? event.scale : null;
}

function showInputState(
  canvas: HTMLCanvasElement,
  marquee: HTMLDivElement | null,
  input: IInputController,
): void {
  const { cursor, drag, spaceHeld, marquee: box, tableCursor } = input.snapshot();
  if (cursor === null) delete canvas.dataset["cursor"];
  else canvas.dataset["cursor"] = cursor;
  if (drag === null) delete canvas.dataset["drag"];
  else canvas.dataset["drag"] = drag;
  if (tableCursor === null) delete canvas.dataset["tableCursor"];
  else canvas.dataset["tableCursor"] = tableCursor;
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

function leaveField(): void {
  const { activeElement } = document;
  if (activeElement instanceof HTMLElement && isTyping(activeElement)) activeElement.blur();
}

interface EditorCanvasProps {
  readonly editor: IEditor;
  readonly club: IClubLibrary;
  readonly input: IInputController;
  readonly showcase: IShowcase;
  readonly paletteDrag: IPaletteDrag;
  readonly options: EditorOptions;
  readonly onFilesDropped: () => void;
  readonly children?: ReactNode;
}

export function EditorCanvas({
  editor,
  club,
  input,
  showcase,
  paletteDrag,
  options,
  onFilesDropped,
  children,
}: EditorCanvasProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const [fileDrag, setFileDrag] = useState(false);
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
    const view: ViewRect = { left: 0, top: 0, right: 1, bottom: 1 };
    readView(canvas, view);
    const resized = new ResizeObserver(() => readView(canvas, view));
    resized.observe(canvas);
    const pointer: CanvasPointer = {
      pointerId: 0,
      touch: false,
      button: 0,
      clientX: 0,
      clientY: 0,
      ndcX: 0,
      ndcY: 0,
      shiftKey: false,
      ctrlKey: false,
      metaKey: false,
      altKey: false,
      timeStampMs: 0,
      view,
    };
    const onPointerDown = (event: PointerEvent): void => {
      readView(canvas, view);
      if (event.pointerType === TOUCH) leaveField();
      if (input.pointerDown(readPointer(pointer, event))) {
        try {
          canvas.setPointerCapture(event.pointerId);
        } catch {
          return;
        }
      }
    };
    const rawMoves = "onpointerrawupdate" in canvas;
    const rawMoveEvent: string = "pointerrawupdate";
    let rawPointer = -1;
    let rawX = Number.NaN;
    let rawY = Number.NaN;
    const onRawMove = (event: Event): void => {
      if (!(event instanceof PointerEvent)) return;
      rawPointer = event.pointerId;
      rawX = event.clientX;
      rawY = event.clientY;
      input.pointerMove(readPointer(pointer, event));
    };
    const onPointerMove = (event: PointerEvent): void => {
      if (rawPointer === event.pointerId && rawX === event.clientX && rawY === event.clientY) {
        rawPointer = -1;
        return;
      }
      input.pointerMove(readPointer(pointer, event));
    };
    const onPointerUp = (event: PointerEvent): void => {
      if (canvas.hasPointerCapture(event.pointerId)) canvas.releasePointerCapture(event.pointerId);
      input.pointerUp(
        readPointer(pointer, event),
        event.type === "pointercancel",
        offCanvas(view, event),
      );
    };
    const onTouchEnd = (event: TouchEvent): void => {
      const lifted = event.changedTouches[0];
      const covered =
        lifted !== undefined &&
        document.elementFromPoint(lifted.clientX, lifted.clientY) !== canvas;
      if (covered || isTyping(document.activeElement)) event.preventDefault();
    };
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      input.wheel({
        deltaX: event.deltaX,
        deltaY: event.deltaY,
        deltaMode: event.deltaMode,
        ctrlKey: event.ctrlKey,
        altKey: event.altKey,
        shiftKey: event.shiftKey,
        eventTimeMs: event.timeStamp,
        ndcX: ndcX(view, event.clientX),
        ndcY: ndcY(view, event.clientY),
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
      input.doubleClick(readPointer(pointer, event));
    };
    const onContextMenu = (event: Event): void => event.preventDefault();
    const onLeave = (event: PointerEvent): void => input.pointerLeave(event.pointerType === TOUCH);
    const onFileDragOver = (event: DragEvent): void => {
      if (!carriesFiles(event)) return;
      if (overFileChooser(event)) {
        setFileDrag(false);
        return;
      }
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      setFileDrag(true);
    };
    const onFileDragLeave = (event: DragEvent): void => {
      if (event.relatedTarget === null) setFileDrag(false);
    };
    const onFileDrop = (event: DragEvent): void => {
      if (!carriesFiles(event) || event.dataTransfer === null) return;
      setFileDrag(false);
      if (overFileChooser(event)) return;
      event.preventDefault();
      if (editor.snapshot().status === "stopped") return;
      showcase.setOn(false);
      onFilesDropped();
      const folder = droppedFolder(event);
      if (folder !== null) {
        if (editor.snapshot().readOnly) {
          club.refuse("This world is read-only, so the club folder wasn't opened");
          return;
        }
        void openDroppedFolder(club, folder);
        if (folder.loose.length > 0 && !openDroppedMap(editor, folder.loose)) {
          void importModelFiles(editor, folder.loose, false);
        }
        return;
      }
      const dropped = droppedFiles(event.dataTransfer);
      const files = dropped.flatMap(({ file, chosen }) => (chosen.folder === true ? [] : [file]));
      if (openDroppedMap(editor, files)) return;
      const onTable = event.target === canvas;
      readView(canvas, view);
      const x = ndcX(view, event.clientX);
      const y = ndcY(view, event.clientY);
      const inDropView = onTable && dropped.length === 1 ? editor.savePointerView() : null;
      void editor
        .importModelFiles(
          dropped.map(({ chosen }) => chosen),
          false,
        )
        .then(({ held }) => {
          if (inDropView === null || held === null) return;
          inDropView(() => {
            input.hover(x, y);
            editor.click(x, y, performance.now());
          });
        });
    };
    const onDragOver = (event: DragEvent): void => {
      if (!carriesPaletteItem(event)) return;
      event.preventDefault();
      if (event.dataTransfer) event.dataTransfer.dropEffect = "copy";
      input.hover(ndcX(view, event.clientX), ndcY(view, event.clientY));
    };
    const onDragLeave = (): void => {
      editor.pointerLeave();
    };
    const onDrop = (event: DragEvent): void => {
      if (!carriesPaletteItem(event)) return;
      event.preventDefault();
      showcase.setOn(false);
      paletteDrag.drop(ndcX(view, event.clientX), ndcY(view, event.clientY), event.timeStamp);
    };
    canvas.addEventListener("pointerdown", onPointerDown);
    if (rawMoves) canvas.addEventListener(rawMoveEvent, onRawMove);
    canvas.addEventListener("pointermove", onPointerMove);
    canvas.addEventListener("pointerup", onPointerUp);
    canvas.addEventListener("pointercancel", onPointerUp);
    canvas.addEventListener("pointerleave", onLeave);
    canvas.addEventListener("touchend", onTouchEnd, { passive: false });
    canvas.addEventListener("wheel", onWheel, { passive: false });
    canvas.addEventListener("gesturestart", onGestureStart);
    canvas.addEventListener("gesturechange", onGestureChange);
    canvas.addEventListener("contextmenu", onContextMenu);
    canvas.addEventListener("dblclick", onDoubleClick);
    canvas.addEventListener("dragover", onDragOver);
    canvas.addEventListener("dragleave", onDragLeave);
    canvas.addEventListener("drop", onDrop);
    window.addEventListener("dragover", onFileDragOver);
    window.addEventListener("dragleave", onFileDragLeave);
    window.addEventListener("drop", onFileDrop);
    return () => {
      window.removeEventListener("dragover", onFileDragOver);
      window.removeEventListener("dragleave", onFileDragLeave);
      window.removeEventListener("drop", onFileDrop);
      resized.disconnect();
      canvas.removeEventListener("pointerdown", onPointerDown);
      if (rawMoves) canvas.removeEventListener(rawMoveEvent, onRawMove);
      canvas.removeEventListener("pointermove", onPointerMove);
      canvas.removeEventListener("pointerup", onPointerUp);
      canvas.removeEventListener("pointercancel", onPointerUp);
      canvas.removeEventListener("pointerleave", onLeave);
      canvas.removeEventListener("touchend", onTouchEnd);
      canvas.removeEventListener("wheel", onWheel);
      canvas.removeEventListener("gesturestart", onGestureStart);
      canvas.removeEventListener("gesturechange", onGestureChange);
      canvas.removeEventListener("contextmenu", onContextMenu);
      canvas.removeEventListener("dblclick", onDoubleClick);
      canvas.removeEventListener("dragover", onDragOver);
      canvas.removeEventListener("dragleave", onDragLeave);
      canvas.removeEventListener("drop", onDrop);
    };
  }, [editor, club, input, showcase, paletteDrag, onFilesDropped]);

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
      {fileDrag && (
        <p className="file-drop-hint" role="status">
          Drop to import LDraw (.ldr, .mpd, .dat), Studio (.io) or BlueBrick (.bbm) files, or a club
          folder
        </p>
      )}
      {children}
    </main>
  );
}
