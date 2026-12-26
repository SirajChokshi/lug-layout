import type { ImportReport, ModelImportView } from "@brr/client";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { ModelImportReport } from "./model-import-report.tsx";

afterEach(cleanup);

const TIED_MODULE: ImportReport = {
  fileName: "my-tied-module.ldr",
  sections: [],
  parts: [],
  inlineParts: [],
  looseGeometry: [],
  damagedLines: [],
  flexiblePaths: [],
  unknownColors: [],
  directColors: [],
  fileColors: [],
  mainColorParts: [],
  instanceCount: 3,
  drawnInstanceCount: 3,
  withoutConnectorRecords: [],
  refusedConnectorRecords: [],
  bakeIssue: null,
  vehicleIssue: null,
  track: [],
} as unknown as ImportReport;

it("shows a model's rest-height tie in its import report, as the World panel lists it", () => {
  const view: ModelImportView = {
    file: "my-tied-module.ldr",
    status: "placeable",
    item: "custom:my-tied-module",
    reason: null,
    report: TIED_MODULE,
    studio: null,
    offLattice: [],
    restTie: { voters: "uprightStuds", offsets: 2, studs: 3 },
  };
  const { container } = render(createElement(ModelImportReport, { view }));
  const row = container.querySelector('[data-kind="restTie"]');
  expect(row?.querySelector("dt")?.textContent).toBe("Rest height");
  expect(row?.querySelector("dd")?.textContent).toBe(
    "Tie: nothing seats at its underside, and its upright studs split between 2 offsets from the 1/16 LDU grid, 3 studs each; it rests where the file puts it",
  );
});
