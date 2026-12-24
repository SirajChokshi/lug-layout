import type { ImportReport } from "@brr/client";
import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { ImportReportDetails } from "./import-report.tsx";

afterEach(cleanup);

const SIGNAL_CABIN = {
  fileName: "my-signal-cabin.ldr",
  sections: [],
  parts: [],
  inlineParts: [],
  looseGeometry: [],
  flexiblePaths: [],
  fileColors: [],
  unknownColors: [],
  directColors: [],
  mainColorParts: [],
  instanceCount: 4,
  drawnInstanceCount: 4,
  withoutConnectorRecords: [],
  refusedConnectorRecords: [],
  bakeIssue: null,
  vehicleIssue: null,
  track: [],
} as unknown as ImportReport;

function drawnRow(refused: boolean): string | null | undefined {
  const { container } = render(
    createElement(ImportReportDetails, { report: SIGNAL_CABIN, studio: null, refused }),
  );
  const row = [...container.querySelectorAll("dt")].find(
    (term) => term.textContent === "Instances drawn",
  );
  return row?.nextElementSibling?.textContent;
}

it("says no instance is drawn when the import was refused, and how many are when it wasn't", () => {
  const refused = drawnRow(true);
  cleanup();
  const placed = drawnRow(false);

  expect({ refused, placed }).toEqual({ refused: "0 of 4", placed: "4 of 4" });
});

it("titles a file whose header has only a Name line by that name, never by an empty line", () => {
  const report = {
    ...SIGNAL_CABIN,
    fileName: "my-named-part.ldr",
    sections: [
      {
        name: "my-named-part.dat",
        title: "",
        author: "lug-layout test",
        license: null,
        ldrawOrg: null,
      },
    ],
  } as ImportReport;
  const { container } = render(
    createElement(ImportReportDetails, { report, studio: null, refused: false }),
  );

  expect(container.querySelector(".module-title")?.textContent).toBe("my-named-part.dat");
});
