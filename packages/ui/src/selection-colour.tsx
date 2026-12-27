import {
  colorDisplayName,
  type EditorSnapshot,
  type IEditor,
  type SelectionColours,
} from "@brr/client";
import { useEffect, useState } from "react";

export function SelectionColour({
  editor,
  disabled,
}: {
  readonly editor: IEditor;
  readonly disabled: boolean;
}) {
  const [colours, setColours] = useState<SelectionColours | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState<number | null>(null);
  useEffect(() => {
    let serial = 0;
    let previous: EditorSnapshot | null = null;
    const refresh = (): void => {
      const next = editor.snapshot();
      if (
        previous !== null &&
        previous.selection === next.selection &&
        previous.history === next.history &&
        previous.readOnly === next.readOnly
      ) {
        return;
      }
      previous = next;
      const request = ++serial;
      editor.selectionColours().then(
        (loaded) => {
          if (request !== serial) return;
          setColours(loaded);
          setError(null);
        },
        (reason: unknown) => {
          if (request !== serial) return;
          setColours(null);
          setError(reason instanceof Error ? reason.message : String(reason));
        },
      );
    };
    refresh();
    const unsubscribe = editor.subscribe(refresh);
    return () => {
      serial++;
      unsubscribe();
    };
  }, [editor]);

  if (error !== null) {
    return (
      <p className="selection-group" role="status">
        Colours couldn't be loaded: {error}
      </p>
    );
  }
  if (colours === null) return null;
  const shown = colours.current;
  const current = colours.colors.find((color) => color.code === shown);
  return (
    <>
      <label className="property-row">
        <span className="property-label">Colour</span>
        <span className="selection-colour">
          <span
            className="selection-colour-swatch"
            aria-hidden="true"
            style={current ? { background: current.rgb } : undefined}
          />
          <select
            data-field="selection-colour"
            value={shown === null ? "" : String(shown)}
            disabled={disabled || colours.locked || pending !== null || colours.colors.length === 0}
            onChange={(event) => {
              const color = Number(event.currentTarget.value);
              if (event.currentTarget.value === "" || color === colours.current) return;
              setPending(color);
              void editor
                .recolourSelection(color, event.timeStamp)
                .then(() => editor.selectionColours())
                .then((next) => setColours(next))
                .finally(() => setPending(null));
            }}
          >
            {shown === null && (
              <option value="" disabled>
                Several colours
              </option>
            )}
            {shown !== null && current === undefined && (
              <option value={String(shown)} disabled>
                {colours.colors.length === 0 ? "No common colour" : "Current colour"}
              </option>
            )}
            {colours.colors.map((color) => (
              <option key={color.code} value={String(color.code)}>
                {colorDisplayName(color.name)}
              </option>
            ))}
          </select>
        </span>
      </label>
      {colours.colors.length === 0 && (
        <p className="selection-group">The selected parts have no produced colour in common.</p>
      )}
      {colours.unchanged > 0 && (
        <p className="selection-group">
          Whole models and track in the selection keep their colours.
        </p>
      )}
    </>
  );
}
