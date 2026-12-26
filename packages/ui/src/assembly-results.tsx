import type {
  AssemblyPlacementView,
  SetAssemblyView,
  IAssemblyPlacer,
  IPaletteDrag,
} from "@brr/client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { PaletteDragSurface } from "./palette-drag-surface.tsx";
import { pickDragProps } from "./palette-drag.ts";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

export function useAssemblyPlacement(placer: IAssemblyPlacer): AssemblyPlacementView {
  return useSyncExternalStore(
    (listener) => placer.subscribe(listener),
    () => placer.view(),
  );
}

export function AssemblyRow({
  assembly,
  placer,
  drag,
  placement,
  held,
  readOnly,
  highlighted = false,
}: {
  readonly assembly: SetAssemblyView;
  readonly placer: IAssemblyPlacer;
  readonly drag: IPaletteDrag;
  readonly placement: AssemblyPlacementView;
  readonly held: boolean;
  readonly readOnly: boolean;
  readonly highlighted?: boolean;
}) {
  const pending = placement.pending === assembly.item;
  const refused = placement.refused?.item === assembly.item ? placement.refused : null;
  const rowRef = useRef<HTMLLIElement>(null);
  useEffect(() => {
    if (highlighted) rowRef.current?.scrollIntoView({ block: "nearest" });
  }, [highlighted]);
  return (
    <li
      ref={rowRef}
      className="palette-result library-part"
      data-assembly={assembly.item}
      data-highlighted={highlighted}
    >
      <button
        type="button"
        className="palette-result-main"
        data-assembly-item={assembly.item}
        disabled={readOnly || placement.pending !== null}
        aria-busy={pending}
        aria-pressed={held}
        title={`Place ${assembly.title} from ${assembly.setLabel}`}
        onClick={() => void placer.place(assembly)}
        {...(readOnly ? {} : pickDragProps(drag, assembly.item, () => placer.place(assembly)))}
      >
        <PaletteDragSurface draggable={!readOnly} />
        <span className="palette-result-title">{assembly.title}</span>
        <span className="palette-result-meta">
          <span className="palette-tag">Assembly</span>
          <span>from {assembly.setLabel}</span>
          <span>{pending ? "loading…" : `${integer.format(assembly.parts)} parts`}</span>
        </span>
      </button>
      {refused && (
        <p className="palette-hint library-refused" data-assembly-refused={refused.item}>
          {refused.transient ? "Couldn't load" : "Not placeable"}: {refused.reason}
        </p>
      )}
    </li>
  );
}
