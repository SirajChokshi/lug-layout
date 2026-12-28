import {
  lduFromMm,
  mmFromLdu,
  type IUnderlayService,
  type UnderlayPatch,
  type UnderlayView,
} from "@brr/client";
import type { Issue } from "@brr/schema/decode";
import type { PixelPoint } from "@brr/schema/world";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ChangeEvent,
  type MouseEvent,
} from "react";
import { useDialogFocus } from "./use-dialog-focus.ts";

const MM_PER_UNIT = { m: 1000, cm: 10, mm: 1, ft: 304.8, in: 25.4 } as const;
type DistanceUnit = keyof typeof MM_PER_UNIT;
const DISTANCE_UNITS: ReadonlyArray<DistanceUnit> = ["m", "cm", "mm", "ft", "in"];
const MARKER_SHARE_OF_LONGER_SIDE = 0.008;
const CM_PER_MM = 0.1;

interface Calibration {
  readonly from: PixelPoint;
  readonly to: PixelPoint;
  readonly distanceMm: number;
}

interface PixelSize {
  readonly width: number;
  readonly height: number;
}

interface PickedImage {
  readonly imageUrl: string;
  readonly file?: { readonly name: string; readonly bytes: Uint8Array };
}

function imagePixel(offset: number, shown: number, pixels: number): number {
  return Math.min(pixels, Math.max(0, Math.round((offset * pixels) / shown)));
}

async function decodedSize(image: HTMLImageElement): Promise<PixelSize> {
  const natural = { width: image.naturalWidth, height: image.naturalHeight };
  if (typeof createImageBitmap !== "function") return natural;
  try {
    const bitmap = await createImageBitmap(image);
    const size = { width: bitmap.width, height: bitmap.height };
    bitmap.close();
    return size;
  } catch {
    return natural;
  }
}

function pixelAt(event: MouseEvent<HTMLImageElement>, size: PixelSize): PixelPoint {
  const box = event.currentTarget.getBoundingClientRect();
  return [
    imagePixel(event.clientX - box.left, box.width, size.width),
    imagePixel(event.clientY - box.top, box.height, size.height),
  ];
}

function calibration(
  points: ReadonlyArray<PixelPoint>,
  distance: string,
  unit: DistanceUnit,
): Calibration | null {
  const [from, to] = points;
  const distanceMm = Number(distance) * MM_PER_UNIT[unit];
  if (!from || !to || (from[0] === to[0] && from[1] === to[1])) return null;
  return Number.isFinite(distanceMm) && distanceMm > 0 ? { from, to, distanceMm } : null;
}

function Markers({ points, size }: { points: ReadonlyArray<PixelPoint>; size: PixelSize }) {
  const radius = Math.max(size.width, size.height) * MARKER_SHARE_OF_LONGER_SIDE;
  const [from, to] = points;
  return (
    <svg
      className="underlay-markers"
      viewBox={`0 0 ${size.width} ${size.height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {from && to && <line x1={from[0]} y1={from[1]} x2={to[0]} y2={to[1]} />}
      {points.map(([x, y], i) => (
        <circle key={i} cx={x} cy={y} r={radius} />
      ))}
    </svg>
  );
}

function UnderlayCalibrator({
  imageUrl,
  initial,
  onApply,
  onCancel,
  onUnreadable,
}: {
  readonly imageUrl: string;
  readonly initial: Calibration | null;
  readonly onApply: (calibration: Calibration) => void;
  readonly onCancel: () => void;
  readonly onUnreadable: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [size, setSize] = useState<PixelSize | null>(null);
  const [points, setPoints] = useState<ReadonlyArray<PixelPoint>>(
    initial ? [initial.from, initial.to] : [],
  );
  const [distance, setDistance] = useState(
    initial ? String(initial.distanceMm / MM_PER_UNIT.m) : "",
  );
  const [unit, setUnit] = useState<DistanceUnit>("m");
  useEffect(() => dialog.current?.showModal(), []);
  useDialogFocus(dialog);
  const [from, to] = points;
  const topCorners: ReadonlyArray<PixelPoint> = size
    ? [
        [0, 0],
        [size.width, 0],
      ]
    : [];
  const ready = calibration(from ? points : topCorners, distance, unit);
  const apply = (): void => {
    if (ready) onApply(ready);
  };
  return (
    <dialog
      ref={dialog}
      className="underlay-calibrator"
      aria-labelledby="underlay-calibrator-title"
      onKeyDown={(event) => event.stopPropagation()}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <header>
        <h2 id="underlay-calibrator-title">Scale the floor plan</h2>
        <button type="button" className="overlay-close" onClick={onCancel}>
          Cancel <kbd>Esc</kbd>
        </button>
      </header>
      <p>
        Click two points whose distance apart you know, such as the ends of the scale bar or of a
        wall, then type that distance. A third click starts again.
      </p>
      <div className="underlay-picture" data-points={points.map(([x, y]) => `${x},${y}`).join(" ")}>
        <img
          src={imageUrl}
          alt="The floor plan"
          draggable={false}
          style={size ? undefined : { visibility: "hidden" }}
          onLoad={(event) => void decodedSize(event.currentTarget).then(setSize)}
          onError={onUnreadable}
          onClick={(event) => {
            if (!size) return;
            const point = pixelAt(event, size);
            setPoints((held) => {
              const [first] = held;
              return held.length === 1 && first ? [first, point] : [point];
            });
          }}
        />
        {size && <Markers points={points} size={size} />}
      </div>
      <div className="underlay-distance">
        <span>
          {from
            ? `First point ${from[0]}, ${from[1]} px`
            : "Click the first point, or type the picture's width"}
          {from && (to ? ` · second ${to[0]}, ${to[1]} px` : " · click the second point")}
        </span>
        <label>
          {from ? "Distance between them" : "Width of the whole picture"}
          <input
            type="number"
            min="0"
            step="any"
            name="underlay-distance"
            value={distance}
            onChange={(event) => setDistance(event.target.value)}
            onKeyDown={(event) => {
              if (event.key !== "Enter") return;
              event.preventDefault();
              apply();
            }}
          />
        </label>
        <select
          name="underlay-unit"
          aria-label="Distance unit"
          value={unit}
          onChange={(event) => {
            const picked = DISTANCE_UNITS.find((name) => name === event.target.value);
            if (picked) setUnit(picked);
          }}
        >
          {DISTANCE_UNITS.map((name) => (
            <option key={name} value={name}>
              {name}
            </option>
          ))}
        </select>
        <button type="button" data-action="apply-underlay-scale" disabled={!ready} onClick={apply}>
          Apply
        </button>
      </div>
    </dialog>
  );
}

function PositionField({
  label,
  name,
  ldu,
  onCommit,
}: {
  readonly label: string;
  readonly name: string;
  readonly ldu: number;
  readonly onCommit: (ldu: number) => void;
}) {
  const cm = Number((mmFromLdu(ldu) * CM_PER_MM).toFixed(1));
  return (
    <label>
      {label}
      <input
        key={cm}
        type="number"
        step="any"
        name={name}
        defaultValue={cm}
        onBlur={(event) => {
          const typed = Number(event.currentTarget.value);
          if (event.currentTarget.value === String(cm)) return;
          if (event.currentTarget.value !== "" && Number.isFinite(typed)) {
            onCommit(Math.round(lduFromMm(typed / CM_PER_MM)));
          } else {
            event.currentTarget.value = String(cm);
          }
        }}
        onKeyDown={(event) => event.key === "Enter" && event.currentTarget.blur()}
      />
      cm
    </label>
  );
}

function useUnsettled<T>(
  stored: T,
  onChange: (next: T) => Promise<void>,
): readonly [T, (next: T) => void] {
  const latestChange = useRef(0);
  const [unsettled, setUnsettled] = useState<T | null>(null);
  const change = (next: T): void => {
    const turn = ++latestChange.current;
    setUnsettled(next);
    void onChange(next).finally(() => {
      if (turn === latestChange.current) setUnsettled(null);
    });
  };
  return [unsettled ?? stored, change];
}

function OpacityField({
  opacity,
  onChange,
}: {
  readonly opacity: number;
  readonly onChange: (opacity: number) => Promise<void>;
}) {
  const [shown, change] = useUnsettled(opacity, onChange);
  return (
    <label className="underlay-opacity">
      Opacity
      <input
        type="range"
        name="underlay-opacity"
        min="0"
        max="100"
        step="5"
        value={shown}
        onChange={(event) => change(Number(event.target.value))}
      />
      {shown}%
    </label>
  );
}

function UnderlayFields({
  view,
  readOnly,
  locked,
  onLock,
  edit,
}: {
  readonly view: UnderlayView;
  readonly readOnly: boolean;
  readonly locked: boolean;
  readonly onLock: (locked: boolean) => void;
  readonly edit: (patch: UnderlayPatch) => Promise<void>;
}) {
  const { record } = view;
  return (
    <fieldset className="underlay-fields" disabled={readOnly}>
      <p className="plan-meta" data-underlay-mm-per-pixel={view.mmPerPixel}>
        {view.name} · 1 px = {Number(view.mmPerPixel.toPrecision(3))} mm. The first point you picked
        sits at the position below.
      </p>
      <fieldset className="underlay-position" disabled={locked}>
        <PositionField
          label="First point x"
          name="underlay-x"
          ldu={record.x}
          onCommit={(x) => void edit({ x })}
        />
        <PositionField
          label="First point z"
          name="underlay-z"
          ldu={record.z}
          onCommit={(z) => void edit({ z })}
        />
      </fieldset>
      <OpacityField opacity={record.opacity} onChange={(opacity) => edit({ opacity })} />
      <label className="underlay-lock">
        <input
          type="checkbox"
          name="underlay-locked"
          checked={locked}
          onChange={(event) => onLock(event.target.checked)}
        />
        Locked: it can't be moved, rescaled, replaced or removed
      </label>
    </fieldset>
  );
}

function useUnderlayView(underlay: IUnderlayService): UnderlayView | null {
  const subscribe = useCallback((listener: () => void) => underlay.subscribe(listener), [underlay]);
  return useSyncExternalStore(subscribe, () => underlay.view());
}

export function UnderlaySection({
  underlay,
  readOnly,
}: {
  readonly underlay: IUnderlayService;
  readonly readOnly: boolean;
}) {
  const view = useUnderlayView(underlay);
  const input = useRef<HTMLInputElement>(null);
  const latestPick = useRef(0);
  const [picked, setPicked] = useState<PickedImage | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const report = (issues: ReadonlyArray<Issue>): void =>
    setProblem(issues.length === 0 ? null : issues.map((issue) => issue.message).join("; "));
  const edit = (patch: UnderlayPatch, file?: PickedImage["file"]): Promise<void> =>
    underlay.edit(patch, file).then(report);
  const close = (): void => {
    if (picked) URL.revokeObjectURL(picked.imageUrl);
    setPicked(null);
  };
  const onPick = (event: ChangeEvent<HTMLInputElement>): void => {
    const field = event.currentTarget;
    const file = field.files?.[0];
    if (!file) return;
    const pick = ++latestPick.current;
    void file
      .arrayBuffer()
      .then(async (buffer) => {
        const chosen = { name: file.name, bytes: new Uint8Array(buffer) };
        const issue = await underlay.imageIssue(chosen);
        if (pick !== latestPick.current) return;
        setProblem(issue);
        if (issue === null) setPicked({ imageUrl: URL.createObjectURL(file), file: chosen });
      })
      .catch(() => {
        if (pick !== latestPick.current) return;
        setProblem(
          `${file.name} couldn't be read: check it's still on this device, then try again`,
        );
      })
      .finally(() => {
        field.value = "";
      });
  };
  const [locked, setLocked] = useUnsettled(view?.record.locked ?? false, (next) =>
    edit({ locked: next }),
  );
  const held = readOnly || (view !== null && locked);
  return (
    <section
      className="plan-section"
      aria-label="Floor plan underlay"
      data-underlay={view?.record.image ?? ""}
    >
      <h3>Floor plan underlay</h3>
      {view ? (
        <UnderlayFields
          view={view}
          readOnly={readOnly}
          locked={locked}
          onLock={setLocked}
          edit={edit}
        />
      ) : (
        <p className="plan-meta">
          Trace the hall from a PNG or JPEG floor plan: pick two points on it and type the distance
          between them.
        </p>
      )}
      <div className="plan-actions">
        <button
          type="button"
          data-action="choose-underlay"
          disabled={held}
          onClick={() => input.current?.click()}
        >
          {view ? "Replace image" : "Choose floor plan"}
        </button>
        {view && (
          <button
            type="button"
            data-action="rescale-underlay"
            disabled={held}
            onClick={() => {
              latestPick.current++;
              setPicked({ imageUrl: URL.createObjectURL(view.image) });
            }}
          >
            Rescale
          </button>
        )}
        {view && (
          <button
            type="button"
            data-action="remove-underlay"
            disabled={held}
            onClick={() => void underlay.remove().then(report)}
          >
            Remove
          </button>
        )}
      </div>
      <input
        ref={input}
        className="world-import"
        type="file"
        accept="image/png,image/jpeg"
        aria-label="Choose a PNG or JPEG floor plan"
        onChange={onPick}
      />
      {(problem ?? view?.undrawn) && (
        <p className="plan-errors" data-underlay-problem="">
          {problem ?? view?.undrawn}
        </p>
      )}
      {picked && (
        <UnderlayCalibrator
          imageUrl={picked.imageUrl}
          initial={picked.file || !view ? null : view.record}
          onApply={({ from, to, distanceMm }) => {
            close();
            void edit({ from, to, distanceMm }, picked.file);
          }}
          onCancel={close}
          onUnreadable={() => {
            const name = picked.file?.name ?? view?.name ?? "this file";
            close();
            setProblem(`${name} couldn't be read as an image: choose a PNG or JPEG floor plan`);
          }}
        />
      )}
    </section>
  );
}
