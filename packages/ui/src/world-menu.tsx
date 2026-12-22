import {
  modelImportText,
  modelImportWarns,
  replaceOfferText,
  type EditorSnapshot,
  type IEditor,
  type IOutcomes,
  type LeftOutLine,
  type ModelImportView,
  type ReportedOutcome,
  type UnloadedView,
  type WorldFileView,
  type WorldFileOpeningView,
} from "@brr/client";
import { useState } from "react";
import { ModelImportReport } from "./model-import-report.tsx";
import { useLatestOutcome } from "./outcome-line.tsx";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

interface WorldMenuProps {
  readonly editor: IEditor;
  readonly snapshot: EditorSnapshot;
  readonly outcomes: IOutcomes;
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

function LeftOutReport({
  file,
  pieces,
}: {
  readonly file: string;
  readonly pieces: ReadonlyArray<LeftOutLine>;
}) {
  return (
    <details className="model-import-report" data-left-out={pieces.length}>
      <summary>Import report</summary>
      <section className="module-report" data-file={file}>
        <h2>{file}</h2>
        <dl>
          <div>
            <dt>Left out</dt>
            <dd>
              {plural(pieces.length, "piece", "pieces")}, not drawn, checked or counted
              <ul>
                {pieces.map((piece) => (
                  <li key={`${piece.layout}-${piece.name}-${piece.reason}`} data-piece={piece.name}>
                    {piece.layout === file ? piece.name : `${piece.name} from ${piece.layout}`}:{" "}
                    {piece.reason}
                  </li>
                ))}
              </ul>
            </dd>
          </div>
        </dl>
      </section>
    </details>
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
      {!view.report && view.leftOut && <LeftOutReport file={view.file} pieces={view.leftOut} />}
      <ModelImportReport view={view} />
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

function openingText({ file, model }: WorldFileOpeningView): string {
  return model === null ? `Opening ${file}…` : `Opening ${file}: reading ${model}…`;
}

export function WorldMenu({ editor, snapshot, outcomes }: WorldMenuProps) {
  const [open, setOpen] = useState(false);
  const { world, storageError, storageWarnings, readOnly } = snapshot;
  const modelImport = snapshot.modelImport;
  const latest = useLatestOutcome(outcomes, "document");
  const importOutcome = modelImport?.outcome;
  const importCurrent =
    modelImport !== null &&
    (importOutcome === undefined || importOutcome.serial === latest?.serial);
  const { openingFile, worldRetry } = snapshot;
  const retriesWorld = worldRetry !== null && worldRetry.outcome === latest?.serial;
  const failedSave = world?.save === "failed";
  const needsAttention =
    storageWarnings.length > 0 ||
    failedSave ||
    snapshot.importRetry !== null ||
    openingFile !== null ||
    retriesWorld;
  const shown = open || needsAttention;
  const reports =
    needsAttention ||
    snapshot.unloaded.length > 0 ||
    (modelImport !== null && importCurrent) ||
    latest !== null ||
    snapshot.catalogError !== null;
  if (!reports) return null;

  const onDiscard = (): void => {
    if (window.confirm(`Discard the edits made since "${world?.name ?? ""}" was last saved?`)) {
      void editor.discardUnsavedEdits();
    }
  };

  return (
    <details
      className="world-menu"
      aria-label="World"
      open={shown}
      onToggle={(event) => {
        const opened = event.currentTarget.open;
        if (opened !== shown) setOpen(opened);
        if (opened) void editor.keepStoredWorld();
      }}
    >
      <summary>
        <h2>World</h2>
      </summary>
      {world && failedSave && (
        <p className="world-name" data-world-id={world.id ?? ""} data-save={world.save}>
          <span>{saveText(world)}</span>
          {storageError === null && (
            <button
              type="button"
              className="world-discard"
              data-action="discard-unsaved"
              onClick={onDiscard}
            >
              Discard unsaved edits
            </button>
          )}
        </p>
      )}
      <UnloadedList editor={editor} unloaded={snapshot.unloaded} readOnly={readOnly} />
      {storageWarnings.map((warning) => (
        <p key={warning} className="error" data-storage="unstored">
          {warning}
        </p>
      ))}
      {modelImport && importCurrent && (
        <ModelImportStatus
          editor={editor}
          view={modelImport}
          readOnly={readOnly}
          retry={snapshot.importRetry}
        />
      )}
      {openingFile !== null && (
        <p className="world-note" data-opening-file={openingFile.file}>
          {openingText(openingFile)}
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
