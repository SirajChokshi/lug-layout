import {
  modelImportText,
  modelImportWarns,
  newWorldName,
  numberedText,
  replaceOfferText,
  type EditorSnapshot,
  type IEditor,
  type IOutcomes,
  type IShowcase,
  type IStarterWorlds,
  type ModelImportView,
  type ReportedOutcome,
  type UnloadedView,
  type WorldFileView,
  type WorldOpeningView,
} from "@brr/client";
import type { WorldIndexEntry } from "@brr/schema/world";
import { useEffect, useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { downloadBlob } from "./download.ts";
import { ImportReportDetails } from "./import-report.tsx";
import { RealElementsRow } from "./real-elements-row.tsx";
import type { ModelFilePicker } from "./model-file-picker.tsx";
import { useLatestOutcome } from "./outcome-line.tsx";
import { pictureStatusText, savePictureFile, useShowcaseSnapshot } from "./showcase-bar.tsx";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

interface WorldMenuProps {
  readonly editor: IEditor;
  readonly snapshot: EditorSnapshot;
  readonly starters: IStarterWorlds;
  readonly outcomes: IOutcomes;
  readonly picker: ModelFilePicker;
  readonly showcase: IShowcase;
}

function plural(count: number, one: string, many: string): string {
  return `${integer.format(count)} ${count === 1 ? one : many}`;
}

function saveText(world: WorldFileView): string {
  switch (world.save) {
    case "saving":
      return "Saving…";
    case "failed":
      return "Not saved";
    case "off":
      return "Not saved";
    case "saved":
      return `Saved in this browser · ${plural(world.placements, "placement", "placements")}${world.track > 0 ? ` · ${plural(world.track, "track piece", "track pieces")}` : ""}`;
    default: {
      const unhandled: never = world.save;
      throw new Error(`unhandled ${String(unhandled)}`);
    }
  }
}

function saveGlance(save: WorldFileView["save"]): string {
  switch (save) {
    case "saving":
      return "Saving…";
    case "saved":
      return "Saved";
    case "failed":
    case "off":
      return "Not saved";
    default: {
      const unhandled: never = save;
      throw new Error(`unhandled ${String(unhandled)}`);
    }
  }
}

function WorldRow({
  editor,
  item,
  current,
  disabled,
}: {
  readonly editor: IEditor;
  readonly item: WorldIndexEntry;
  readonly current: boolean;
  readonly disabled: boolean;
}) {
  const onDelete = (): void => {
    if (window.confirm(`Delete "${item.name}"?`)) {
      void editor.deleteWorld(item.id);
    }
  };
  return (
    <li className={current ? "world-row current" : "world-row"} data-world-row={item.id}>
      <span className="world-row-name">
        {item.name}{" "}
        <span title={plural(item.placements, "placement", "placements")}>
          · {integer.format(item.placements)}
        </span>
      </span>
      <button
        type="button"
        disabled={disabled || current}
        onClick={() => void editor.openWorld(item.id)}
      >
        {current ? "Current" : "Open"}
      </button>
      <button type="button" disabled={disabled} onClick={onDelete}>
        Delete
      </button>
    </li>
  );
}

function settledOutcome(view: ModelImportView): ReportedOutcome | null {
  const running = view.status === "importing" || view.status === "checking";
  return running || view.replaced !== undefined ? null : (view.outcome ?? null);
}

function ImportLine({ view }: { readonly view: ModelImportView }) {
  const outcome = settledOutcome(view);
  if (outcome !== null) return <DocumentOutcome reported={outcome} onRetry={null} />;
  return (
    <p className={modelImportWarns(view) ? "world-warning" : "world-note"}>
      {modelImportText(view)}
    </p>
  );
}

function UnloadedList({
  editor,
  unloaded,
  readOnly,
}: {
  readonly editor: IEditor;
  readonly unloaded: ReadonlyArray<UnloadedView>;
  readonly readOnly: boolean;
}) {
  if (unloaded.length === 0) return null;
  const onDelete = (item: UnloadedView): void => {
    if (window.confirm(`Delete ${item.label} from this world? This can't be undone.`)) {
      editor.removeUnloaded(item.id);
    }
  };
  return (
    <details className="world-unloaded">
      <summary>{integer.format(unloaded.length)} not loaded</summary>
      <p className="world-note">
        Kept in the world file but not drawn or counted. They're marked where they stand.
      </p>
      <ul>
        {unloaded.map((item) => (
          <li key={item.id} data-unloaded={item.id}>
            <span>{item.label}</span>
            <button type="button" disabled={readOnly} onClick={() => onDelete(item)}>
              Delete
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
}

function ModelImportStatus({
  editor,
  view,
  readOnly,
  retry,
}: {
  readonly editor: IEditor;
  readonly view: ModelImportView;
  readonly readOnly: boolean;
  readonly retry: ReadonlyArray<string> | null;
}) {
  const { item, replaces, replaced } = view;
  return (
    <section
      className="model-import"
      data-file={view.file}
      data-status={view.status}
      data-item={item ?? ""}
      data-replaced={replaced?.replaced}
      data-kept={replaced?.kept.length}
    >
      <ImportLine view={view} />
      {view.status === "importing" && (
        <button type="button" className="model-import-cancel" onClick={() => editor.cancelImport()}>
          Cancel
        </button>
      )}
      {view.status !== "importing" && retry !== null && (
        <button
          type="button"
          className="model-import-retry"
          title={`Import ${retry.join(", ")} again`}
          onClick={() => void editor.retryImport()}
        >
          Try again
        </button>
      )}
      {replaces && item !== null && (
        <button
          type="button"
          data-action="replace-placed-copies"
          disabled={readOnly}
          onClick={(event) => editor.replacePlacedCopies(item, event.timeStamp)}
        >
          {replaceOfferText(replaces)}
        </button>
      )}
      {view.report && (
        <details className="model-import-report">
          <summary>Import report</summary>
          <ImportReportDetails
            report={view.report}
            studio={view.studio}
            offLattice={view.offLattice}
            restTie={view.restTie}
            refused={view.status === "refused"}
          >
            <RealElementsRow view={view.realElements} />
            {view.numbered && (
              <div>
                <dt>Listed as</dt>
                <dd>
                  {numberedText(view.numbered)}: the library already has a different{" "}
                  {view.numbered.name}
                </dd>
              </div>
            )}
          </ImportReportDetails>
        </details>
      )}
    </section>
  );
}

function DocumentOutcome({
  reported,
  onRetry,
}: {
  readonly reported: ReportedOutcome;
  readonly onRetry: (() => void) | null;
}) {
  const { tone, headline, detail } = reported.text;
  return (
    <p className="world-outcome" data-tone={tone} data-status={reported.outcome.status}>
      <strong>{headline}</strong>
      {detail !== null && <span>{detail}</span>}
      {onRetry !== null && (
        <button type="button" className="world-import-retry" onClick={onRetry}>
          Try again
        </button>
      )}
    </p>
  );
}

function openingText({ file, model }: WorldOpeningView): string {
  return model === null ? `Opening ${file}…` : `Opening ${file}: reading ${model}…`;
}

function useUnloadGuard(unsavedEdits: boolean): void {
  useEffect(() => {
    if (!unsavedEdits) return;
    const onBeforeUnload = (event: BeforeUnloadEvent): void => {
      event.preventDefault();
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [unsavedEdits]);
}

export function WorldMenu({
  editor,
  snapshot,
  starters,
  outcomes,
  picker,
  showcase,
}: WorldMenuProps) {
  const { picture } = useShowcaseSnapshot(showcase);
  const pictureStatus = pictureStatusText(picture);
  const [newName, setNewName] = useState("");
  const [open, setOpen] = useState(false);
  const importInput = useRef<HTMLInputElement>(null);
  const { world, worlds, storageError, storageWarnings, readOnly } = snapshot;
  const ready = snapshot.status === "ready" && world !== null;
  const stored = ready && storageError === null;
  const nameIssue = editor.worldNameIssue(newName);
  const modelImport = snapshot.modelImport;
  const latest = useLatestOutcome(outcomes, "document");
  const importOutcome = modelImport?.outcome;
  const importCurrent =
    modelImport !== null &&
    (importOutcome === undefined || importOutcome.serial === latest?.serial);
  const { opening, worldRetry } = snapshot;
  const retriesWorld = worldRetry !== null && worldRetry.outcome === latest?.serial;
  const needsAttention =
    storageError !== null ||
    storageWarnings.length > 0 ||
    readOnly ||
    world?.save === "failed" ||
    snapshot.importRetry !== null ||
    opening !== null ||
    retriesWorld;
  const shown = open || needsAttention;
  useUnloadGuard(snapshot.unsavedEdits);

  const onNew = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    if (nameIssue !== null) return;
    void editor.newWorld(newName).then((created) => {
      if (created) setNewName("");
    });
  };

  const onExport = (): void => {
    void editor
      .exportWorld()
      .then(({ fileName, bytes }) =>
        downloadBlob(fileName, new Blob([bytes.slice()], { type: "application/zip" })),
      );
  };

  const onImport = (event: ChangeEvent<HTMLInputElement>): void => {
    const input = event.currentTarget;
    const file = input.files?.[0];
    if (!file) return;
    const replacesUnsaved = storageError !== null && snapshot.placements > 0;
    if (replacesUnsaved && !window.confirm(`Replace unsaved "${world?.name ?? ""}"?`)) {
      input.value = "";
      return;
    }
    void file
      .arrayBuffer()
      .then((buffer) => editor.importWorld(new Uint8Array(buffer), file.name))
      .finally(() => {
        input.value = "";
      });
  };

  return (
    <details
      className="world-menu"
      aria-label="World"
      open={shown}
      onToggle={(event) => {
        if (event.currentTarget.open !== shown) setOpen(event.currentTarget.open);
      }}
    >
      <summary>
        <h2>World</h2>
        {world && (
          <span className="world-glance">
            <strong>{world.name}</strong>
            <span className="world-status" data-save={world.save}>
              {saveGlance(world.save)}
            </span>
          </span>
        )}
      </summary>
      {world && (
        <p className="world-name" data-world-id={world.id ?? ""} data-save={world.save}>
          <span>{saveText(world)}</span>
          {world.save === "failed" && (
            <button type="button" className="world-retry" onClick={() => void editor.retrySave()}>
              Retry
            </button>
          )}
        </p>
      )}
      <UnloadedList editor={editor} unloaded={snapshot.unloaded} readOnly={readOnly} />
      {storageError !== null && (
        <p className="world-warning" data-storage="unavailable" title={storageError}>
          Storage unavailable
        </p>
      )}
      {storageWarnings.map((warning) => (
        <p key={warning} className="error" data-storage="unstored">
          {warning}
        </p>
      ))}
      {stored && snapshot.storageKept === "best-effort" && snapshot.placements > 0 && (
        <p className="world-warning world-not-kept" data-storage="best-effort">
          <span>
            This browser can clear saved worlds when it runs low on space. Export a .brr.zip to keep
            a copy.
          </span>
          <button type="button" onClick={onExport}>
            Export this world before the browser clears it
          </button>
        </p>
      )}
      {readOnly && (
        <p className="world-warning" data-read-only="1">
          Read-only: open in another tab
        </p>
      )}
      {stored && (
        <ul className="world-list">
          {worlds.map((item) => (
            <WorldRow
              key={item.id}
              editor={editor}
              item={item}
              current={item.id === world.id}
              disabled={!ready}
            />
          ))}
        </ul>
      )}
      <div className="world-actions">
        <form className="world-new" onSubmit={onNew}>
          <input
            type="text"
            value={newName}
            maxLength={editor.worldNameMaxLength}
            placeholder={newWorldName("", worlds)}
            aria-label="New world name"
            aria-invalid={nameIssue !== null}
            disabled={!stored}
            onChange={(event) => setNewName(event.currentTarget.value)}
          />
          <button type="submit" disabled={!stored || nameIssue !== null}>
            New
          </button>
        </form>
        {nameIssue !== null && <p className="world-name-issue">The name {nameIssue}.</p>}
        <button
          type="button"
          data-action="show-starters"
          disabled={!ready}
          onClick={() => starters.show()}
        >
          Starter worlds
        </button>
        <button type="button" disabled={!ready} onClick={onExport}>
          Export .brr.zip
        </button>
        <button
          type="button"
          data-action="save-picture"
          disabled={!ready || picture.kind === "saving"}
          title="Save the 3D view or 2D plan as a PNG picture at the canvas size, without the editor's panels and overlays"
          onClick={() => savePictureFile(showcase, 1)}
        >
          Save picture
        </button>
        <button
          type="button"
          data-action="save-picture-2x"
          disabled={!ready || picture.kind === "saving"}
          title="Save the 3D view or 2D plan as a PNG picture at twice the canvas size"
          onClick={() => savePictureFile(showcase, 2)}
        >
          Save picture at 2×
        </button>
        <button type="button" disabled={!ready} onClick={() => importInput.current?.click()}>
          Import .brr.zip
        </button>
        <input
          ref={importInput}
          className="world-import"
          type="file"
          accept=".zip,application/zip"
          aria-label="Import a .brr.zip world"
          onChange={onImport}
        />
        <button
          type="button"
          disabled={!ready || readOnly || modelImport?.status === "importing"}
          onClick={() => picker.pickModels()}
        >
          Import model
        </button>
        <button
          type="button"
          disabled={!ready || readOnly || modelImport?.status === "importing"}
          onClick={() => picker.pickLayout()}
        >
          Import as layout
        </button>
      </div>
      {pictureStatus !== null && (
        <p
          className={picture.kind === "failed" ? "world-warning" : "world-note"}
          role="status"
          data-picture={picture.kind}
        >
          {pictureStatus}
        </p>
      )}
      {modelImport && importCurrent && (
        <ModelImportStatus
          editor={editor}
          view={modelImport}
          readOnly={readOnly}
          retry={snapshot.importRetry}
        />
      )}
      {opening !== null && (
        <p className="world-note" data-opening={opening.file}>
          {openingText(opening)}
        </p>
      )}
      {latest !== null && !importCurrent && (
        <DocumentOutcome
          reported={latest}
          onRetry={retriesWorld ? () => void editor.retryWorldImport() : null}
        />
      )}
      {!modelImport && snapshot.importRetry !== null && (
        <p className="world-note">
          {snapshot.importRetry.join(", ")} didn&apos;t finish importing.{" "}
          <button
            type="button"
            className="model-import-retry"
            onClick={() => void editor.retryImport()}
          >
            Try again
          </button>
        </p>
      )}
      {snapshot.catalogError !== null && <p className="error">{snapshot.catalogError}</p>}
    </details>
  );
}
