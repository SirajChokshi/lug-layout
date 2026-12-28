import type { BuilderFormat, IEditor } from "@brr/client";
import type { ContributorRecordV2 } from "@brr/schema/world";
import { useRef, useState, type ChangeEvent } from "react";
import { downloadBlob } from "./download.ts";

interface BuilderHandoffProps {
  readonly editor: IEditor;
  readonly builders: ReadonlyArray<ContributorRecordV2>;
  readonly readOnly: boolean;
}

type PendingReturn = {
  readonly builder: number;
  readonly name: string;
  readonly bytes: Uint8Array;
};

export function BuilderHandoff({ editor, builders, readOnly }: BuilderHandoffProps) {
  const [chosen, setChosen] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [pending, setPending] = useState<PendingReturn | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  const builder = builders.find((entry) => entry.id === chosen) ?? builders[0];
  if (!builder) return null;

  const download = async (format: BuilderFormat, returning: boolean): Promise<void> => {
    setBusy(true);
    setMessage(null);
    try {
      const file = await editor.exportBuilder(builder.id, format, returning);
      if (file) {
        downloadBlob(file.fileName, new Blob([file.bytes.slice()], { type: "application/zip" }));
        setMessage(
          returning
            ? `Downloaded ${file.fileName}. Send it to the club coordinator.`
            : `Downloaded ${file.fileName}. Open it with File > Import a world${format === "kit" ? ", or add it to the Kits library and choose Open" : ""}.`,
        );
      }
    } catch (error) {
      setMessage(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  };

  const chooseReturn = async (event: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const field = event.currentTarget;
    const file = field.files?.[0];
    field.value = "";
    if (!file) return;
    setMessage(null);
    try {
      setPending({
        builder: builder.id,
        name: file.name,
        bytes: new Uint8Array(await file.arrayBuffer()),
      });
    } catch {
      setMessage(`Couldn't read ${file.name}.`);
    }
  };

  const applyReturn = async (returned: PendingReturn): Promise<void> => {
    setBusy(true);
    setPending(null);
    try {
      const done = await editor.returnBuilder(returned.builder, {
        name: returned.name,
        bytes: returned.bytes,
      });
      if (done) {
        const name = builders.find((entry) => entry.id === returned.builder)?.name ?? "The builder";
        setMessage(`${name}'s returned contribution is now in this world.`);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="builder-handoff" role="group" aria-label="Share a builder's contribution">
      <h3>Share a builder's contribution</h3>
      <label className="selection-field">
        <span className="selection-field-label">Builder</span>
        <select
          value={String(builder.id)}
          disabled={busy || pending !== null}
          onChange={(event) => {
            setChosen(Number(event.currentTarget.value));
            setMessage(null);
          }}
        >
          {builders.map((entry) => (
            <option key={entry.id} value={String(entry.id)}>
              {entry.name}
            </option>
          ))}
        </select>
      </label>
      <p className="builders-note">
        The file includes {builder.name}'s models, model files, grouped track, trains and notes. Set
        a note's Owner to send that note too.
      </p>
      <div className="builder-handoff-actions">
        <button
          type="button"
          data-action="export-builder-world"
          disabled={busy || pending !== null}
          onClick={() => void download("world", false)}
        >
          Export as world
        </button>
        <button
          type="button"
          data-action="export-builder-kit"
          disabled={busy || pending !== null}
          onClick={() => void download("kit", false)}
        >
          Export as kit
        </button>
        <button
          type="button"
          data-action="export-builder-return"
          disabled={busy || pending !== null}
          onClick={() => void download("world", true)}
        >
          Download return file
        </button>
        <button
          type="button"
          data-action="return-builder"
          disabled={busy || readOnly || pending !== null}
          onClick={() => input.current?.click()}
        >
          Bring back returned file…
        </button>
      </div>
      <p className="builders-note">
        Download return file also includes unowned additions and credits them to {builder.name}.
      </p>
      {pending !== null && (
        <div
          className="builder-handoff-confirm"
          role="group"
          aria-label="Confirm returned contribution"
        >
          <p>
            Replace {builders.find((entry) => entry.id === pending.builder)?.name ?? "this builder"}
            's contribution with {pending.name}? Other builders' work stays as it is. The current
            world will be saved as a separate copy first.
          </p>
          <div className="builder-handoff-actions">
            <button
              type="button"
              data-action="confirm-builder-return"
              disabled={readOnly}
              onClick={() => void applyReturn(pending)}
            >
              Replace contribution
            </button>
            <button type="button" onClick={() => setPending(null)}>
              Cancel
            </button>
          </div>
        </div>
      )}
      <input
        ref={input}
        className="world-import"
        type="file"
        accept=".zip,application/zip"
        aria-label={`Returned file for ${builder.name} (.brr.zip)`}
        onChange={(event) => void chooseReturn(event)}
      />
      {message !== null && <p role="status">{message}</p>}
    </div>
  );
}
