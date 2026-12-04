import { numberedText, type ModelImportView } from "@brr/client";
import { ImportReportDetails } from "./import-report.tsx";
import { RealElementsRow } from "./real-elements-row.tsx";

export function ModelImportReport({ view }: { readonly view: ModelImportView }) {
  if (!view.report) return null;
  return (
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
  );
}
