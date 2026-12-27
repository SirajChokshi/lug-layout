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
  damagedLines: [],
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

function undrawnHeading(instances: ReadonlyArray<number>): string | null | undefined {
  const parts = instances.map((count, at) => ({
    kind: "failed",
    reference: `my-part-${at}.dat`,
    instances: count,
    message: "It has no shape.",
  }));
  const report = { ...SIGNAL_CABIN, parts } as unknown as ImportReport;
  const { container } = render(
    createElement(ImportReportDetails, { report, studio: null, refused: false }),
  );
  const text = container.querySelector("h3")?.textContent;
  cleanup();
  return text;
}

it("counts one undrawn piece in the singular and several in the plural", () => {
  expect([undrawnHeading([1]), undrawnHeading([2, 3])]).toEqual([
    "Not drawn: 1 instance of 1 part",
    "Not drawn: 5 instances of 2 parts",
  ]);
});

it("names a user's own track by its file, not by the id it's kept under", () => {
  const partId = "custom:0123456789ab/my-curve.dat";
  const track: ImportReport["track"] = [
    {
      partId,
      name: "my-curve.dat",
      outcome: "derived",
      kind: "curve",
      system: "my-curve.dat",
      placed: [],
      unreadable: null,
      refusal: null,
      gate: [],
    },
  ];
  const { container } = render(
    createElement(ImportReportDetails, {
      report: { ...SIGNAL_CABIN, track },
      studio: null,
      refused: false,
    }),
  );
  const row = container.querySelector(`[data-part="${partId}"]`);

  expect(row?.querySelector("code")?.textContent).toBe("my-curve.dat");
  expect(row?.textContent).not.toContain(partId);
});
