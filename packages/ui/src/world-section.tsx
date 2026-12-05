import {
  modelImportText,
  modelImportWarns,
  numberedText,
  replaceOfferText,
  type EditorSnapshot,
  type IEditor,
  type ModelImportView,
  type UnloadedView,
} from "@brr/client";
import { ImportReportDetails } from "./import-report.tsx";
import { InspectorSection } from "./inspector-section.tsx";
import { RealElementsRow } from "./real-elements-row.tsx";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function UnloadedList({
  editor,
  unloaded,
  readOnly,
}: {
  readonly editor: IEditor;
  readonly unloaded: ReadonlyArray<UnloadedView>;
  readonly readOnly: boolean;
}) {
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
}: {
  readonly editor: IEditor;
  readonly view: ModelImportView;
  readonly readOnly: boolean;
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
      <p className={modelImportWarns(view) ? "world-warning" : "world-note"}>
        {modelImportText(view)}
      </p>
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

export function WorldSection({
  editor,
  snapshot,
}: {
  readonly editor: IEditor;
  readonly snapshot: EditorSnapshot;
}) {
  const { modelImport, unloaded, readOnly } = snapshot;
  if (modelImport === null && unloaded.length === 0) return null;
  const glance = [
    ...(unloaded.length > 0 ? [`${integer.format(unloaded.length)} not loaded`] : []),
    ...(modelImport === null ? [] : [modelImport.file]),
  ].join(" · ");
  return (
    <InspectorSection className="world-section" title="World" glance={glance} defaultOpen={false}>
      {unloaded.length > 0 && (
        <UnloadedList editor={editor} unloaded={unloaded} readOnly={readOnly} />
      )}
      {modelImport !== null && (
        <ModelImportStatus editor={editor} view={modelImport} readOnly={readOnly} />
      )}
    </InspectorSection>
  );
}
