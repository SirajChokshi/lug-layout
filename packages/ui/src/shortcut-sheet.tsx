import {
  COMMAND_GROUPS,
  COMMANDS,
  POINTER_GESTURES,
  type CommandGroup,
  type CommandSpec,
} from "@brr/client";
import { useRef } from "react";
import { CommandKeys, DirectionKeys } from "./keys.tsx";
import { useDialogFocus } from "./use-dialog-focus.ts";

interface SheetRow {
  readonly spec: CommandSpec;
  readonly more: CommandSpec[];
}

function sheetRows(group: CommandGroup, dev: boolean): ReadonlyArray<SheetRow> {
  const rows: SheetRow[] = [];
  const merged = new Map<string, SheetRow>();
  for (const spec of COMMANDS) {
    if (spec.group !== group || spec.keys.length === 0 || (spec.dev === true && !dev)) continue;
    const known = spec.rowTitle === undefined ? undefined : merged.get(spec.rowTitle);
    if (known) {
      known.more.push(spec);
      continue;
    }
    const row: SheetRow = { spec, more: [] };
    rows.push(row);
    if (spec.rowTitle !== undefined) merged.set(spec.rowTitle, row);
  }
  return rows;
}

export function ShortcutSheet({
  dev = false,
  onClose,
}: {
  readonly dev?: boolean;
  readonly onClose: () => void;
}) {
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useDialogFocus(dialogRef, closeRef);
  return (
    <div
      className="overlay"
      onPointerDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        ref={dialogRef}
        className="shortcut-sheet"
        role="dialog"
        aria-modal="true"
        aria-labelledby="shortcut-sheet-title"
      >
        <div className="shortcut-sheet-header">
          <h2 id="shortcut-sheet-title">Keyboard shortcuts</h2>
          <button ref={closeRef} type="button" className="overlay-close" onClick={onClose}>
            Close <kbd>Esc</kbd>
          </button>
        </div>
        <div className="shortcut-columns">
          {COMMAND_GROUPS.map((group) => (
            <section key={group} className="shortcut-group" data-group={group}>
              <h3>{group}</h3>
              <dl>
                {sheetRows(group, dev).map(({ spec, more }) => (
                  <div key={spec.id} data-command={spec.id}>
                    <dt>
                      {spec.where
                        ? `${spec.rowTitle ?? spec.title} (${spec.where})`
                        : (spec.rowTitle ?? spec.title)}
                    </dt>
                    <dd>
                      {more.length > 0 ? (
                        <DirectionKeys specs={[spec, ...more]} />
                      ) : (
                        <CommandKeys id={spec.id} />
                      )}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
          <section className="shortcut-group" data-group="Mouse">
            <h3>Mouse</h3>
            <dl>
              {POINTER_GESTURES.map((gesture) => (
                <div key={gesture.gesture}>
                  <dt>{gesture.action}</dt>
                  <dd className="gesture">{gesture.gesture}</dd>
                </div>
              ))}
            </dl>
          </section>
        </div>
      </section>
    </div>
  );
}
