import {
  modelImportText,
  modelImportWarns,
  retryingWorldImport,
  type IEditor,
  type IOutcomes,
  leftOutKey,
  type LeftOutLine,
  type ModelImportView,
  type ReportedOutcome,
  type UnloadedView,
  type WorldFileOpeningView,
} from "@brr/client";
import { useState } from "react";
import { useConfirmations } from "./confirm-dialog.tsx";
import { InspectorSection } from "./inspector-section.tsx";
import { ModelImportReport } from "./model-import-report.tsx";
import { useLatestOutcome } from "./outcome-line.tsx";
import type { ShellSnapshot } from "./use-editor.ts";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

interface WorldMenuProps {
  readonly editor: IEditor;
  readonly snapshot: ShellSnapshot;
  readonly outcomes: IOutcomes;
}

function plural(count: number, one: string, many: string): string {
  return `${integer.format(count)} ${count === 1 ? one : many}`;
}

function settledOutcome(view: ModelImportView): ReportedOutcome | null {
  const running = view.status === "importing" || view.status === "checking";
  return running || view.replaced !== undefined ? null : (view.outcome ?? null);
}

const KEPT_OFF_GRID = "Kept as authored, off the stud grid: ";

function keptOffGridNote(reason: string | null): string | null {
  if (reason === null || !reason.startsWith(KEPT_OFF_GRID)) return null;
  const end = reason.indexOf(". Left out: ");
  return end < 0 ? reason : reason.slice(0, end + 1);
}

function ImportLine({ view }: { readonly view: ModelImportView }) {
  const outcome = settledOutcome(view);
  if (outcome !== null) {
    const kept = keptOffGridNote(view.reason);
    return (
      <>
        <DocumentOutcome reported={outcome} onRetry={null} />
        {kept !== null && <p className="world-warning">{kept}</p>}
      </>
    );
  }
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
  const count = pieces.reduce((sum, piece) => sum + piece.quantity, 0);
  return (
    <details className="model-import-report" data-left-out={count}>
      <summary>Import report</summary>
      <section className="module-report" data-file={file}>
        <h2>{file}</h2>
        <dl>
          <div>
            <dt>Left out</dt>
            <dd>
              {plural(count, "piece", "pieces")}, not drawn, checked or counted
              <ul>
                {pieces.map((piece) => (
                  <li key={leftOutKey(piece)} data-piece={piece.name}>
                    {piece.quantity}×{" "}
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
  const confirmations = useConfirmations();
  if (unloaded.length === 0) return null;
  const onDelete = (item: UnloadedView): void => {
    void confirmations
      .ask({
        title: `Delete ${item.label} from this world?`,
        detail: "This can't be undone.",
        action: "Delete",
      })
      .then((confirmed) => {
        if (confirmed) editor.removeUnloaded(item.id);
      });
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
  retry,
}: {
  readonly editor: IEditor;
  readonly view: ModelImportView;
  readonly retry: ReadonlyArray<string> | null;
}) {
  const { item, replaced } = view;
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
  const confirmations = useConfirmations();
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
  const needsAttention = storageWarnings.length > 0 || failedSave || world?.save === "deleted";
  const shown = open || needsAttention;
  const reports =
    needsAttention ||
    snapshot.notRunning.length > 0 ||
    snapshot.importRetry !== null ||
    openingFile !== null ||
    retriesWorld ||
    snapshot.unloaded.length > 0 ||
    (modelImport !== null && importCurrent) ||
    latest !== null ||
    snapshot.catalogError !== null;
  if (!reports) return null;

  const onDiscard = (): void => {
    const name = world?.name ?? "";
    void confirmations
      .ask(
        snapshot.savedElsewhere
          ? {
              title: `Open the newer copy of "${name}"?`,
              detail: "The edits this tab couldn't save will be dropped.",
              action: "Open newer copy",
            }
          : {
              title: `Discard the edits made since "${name}" was last saved?`,
              detail: "The world goes back to its last save.",
              action: "Discard",
            },
      )
      .then((confirmed) => {
        if (confirmed) void editor.discardUnsavedEdits();
      });
  };

  return (
    <InspectorSection
      title="World"
      className="world-menu"
      open={shown}
      onOpenChange={(opened) => {
        if (opened !== shown) setOpen(opened);
        if (opened) void editor.keepStoredWorld();
      }}
    >
      {world && failedSave && (
        <p className="world-name" data-world-id={world.id ?? ""} data-save={world.save}>
          <span>Not saved</span>
          {storageError === null && (
            <button
              type="button"
              className="world-discard"
              data-action="discard-unsaved"
              onClick={onDiscard}
            >
              {snapshot.savedElsewhere ? "Open newer save" : "Discard unsaved edits"}
            </button>
          )}
        </p>
      )}
      <UnloadedList editor={editor} unloaded={snapshot.unloaded} readOnly={readOnly} />
      {snapshot.notRunning.map((model) => (
        <p key={model.item} className="world-warning" data-not-running={model.item}>
          {model.label}
          {model.placed > 1 ? ` ×${model.placed}` : ""}
          {model.runs ? " runs on the rails, but " : " won't run on the rails: "}
          {model.reason}
        </p>
      ))}
      {storageWarnings.map((warning) => (
        <p key={warning} className="error" data-storage="unstored">
          {warning}
        </p>
      ))}
      {modelImport && importCurrent && (
        <ModelImportStatus
          editor={editor}
          view={modelImport}
          retry={snapshot.status === "stopped" ? null : snapshot.importRetry}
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
          onRetry={
            retriesWorld && snapshot.status !== "stopped"
              ? () => retryingWorldImport(editor, confirmations)
              : null
          }
        />
      )}
      {!importCurrent && snapshot.importRetry !== null && snapshot.status !== "stopped" && (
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
    </InspectorSection>
  );
}
