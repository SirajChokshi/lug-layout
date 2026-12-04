import type {
  BillOfMaterials,
  IBomService,
  IOwnedParts,
  LeftOutOfFile,
  OwnedParts,
  OwnVsBuyReport,
  StickerFold,
  TableNeeds,
  UnknownOwnedPart,
} from "@brr/client";
import { useEffect, useState } from "react";
import { tablesToGetText } from "./bom-tables.tsx";
import { PartsListDownloads } from "./parts-list-downloads.tsx";
import { useOwnedParts } from "./use-owned-parts.ts";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

interface Comparison {
  readonly bom: BillOfMaterials;
  readonly owned: OwnedParts;
  readonly report: OwnVsBuyReport | null;
  readonly error: string | null;
}

function useComparison(
  service: IBomService,
  bom: BillOfMaterials | null,
  owned: OwnedParts | null,
): Comparison | null {
  const [comparison, setComparison] = useState<Comparison | null>(null);
  useEffect(() => {
    if (!bom || !owned) return;
    let current = true;
    service.ownVsBuy(bom, owned).then(
      (report) => current && setComparison({ bom, owned, report, error: null }),
      (error: unknown) =>
        current && setComparison({ bom, owned, report: null, error: String(error) }),
    );
    return () => {
      current = false;
    };
  }, [service, bom, owned]);
  return comparison?.bom === bom && comparison.owned === owned ? comparison : null;
}

function missingText(row: UnknownOwnedPart): string {
  switch (row.missing) {
    case "part":
      return "unknown part";
    case "color":
      return "unknown colour";
    case "part-and-color":
      return "unknown part and colour";
    default: {
      const unhandled: never = row.missing;
      throw new Error(`unhandled missing mapping ${String(unhandled)}`);
    }
  }
}

function OwnedSummary({
  owned,
  ownedParts,
}: {
  readonly owned: OwnedParts;
  readonly ownedParts: IOwnedParts;
}) {
  return (
    <>
      <p>
        {owned.name}: {integer.format(owned.total)} parts in {integer.format(owned.parts.length)}{" "}
        lines.{" "}
        <button type="button" onClick={() => void ownedParts.clear()}>
          Forget
        </button>
      </p>
      {owned.rejected.length > 0 && (
        <details>
          <summary>Rows not read ({integer.format(owned.rejected.length)})</summary>
          <ul>
            {owned.rejected.map((row) => (
              <li key={row.line}>
                line {row.line}: "{row.text}"
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function leftOutClause(name: string, left: LeftOutOfFile): string {
  const clauses: string[] = [];
  if (left.noId > 0) clauses.push(`${integer.format(left.noId)} with no ${name} id`);
  if (left.thirdParty > 0) {
    clauses.push(
      `${integer.format(left.thirdParty)} third-party ${left.thirdParty === 1 ? "part" : "parts"}`,
    );
  }
  return clauses.length === 0 ? "" : ` (it leaves out ${clauses.join(" and ")})`;
}

function leavesNothingOut(left: LeftOutOfFile): boolean {
  return left.noId === 0 && left.thirdParty === 0;
}

function foldReduction({ stickers, sheets }: StickerFold): number {
  return stickers - sheets;
}

function stickersText(stickers: number): string {
  return `${integer.format(stickers)} ${stickers === 1 ? "sticker" : "stickers"}`;
}

function sheetsText(sheets: number): string {
  return `${integer.format(sheets)} ${sheets === 1 ? "sheet" : "sheets"}`;
}

function onSheetsText({ stickers, sheets }: StickerFold): string {
  return `${stickersText(stickers)} on ${sheetsText(sheets)}`;
}

function foldDifferenceClause(fold: StickerFold, basis: StickerFold): string {
  const difference = foldReduction(fold) - foldReduction(basis);
  if (difference === 0) return "";
  const fewerOrMore = difference > 0 ? "fewer" : "more";
  return ` and counts ${stickersText(fold.stickers)} as ${sheetsText(fold.sheets)}, ${integer.format(Math.abs(difference))} ${fewerOrMore}`;
}

function plainClause(toBuy: string, plainParts: number, fold: StickerFold): string {
  if (foldReduction(fold) === 0) return `the plain CSV lists all ${toBuy}`;
  return `the plain CSV lists them all, with the ${onSheetsText(fold)} one by one, so it counts ${integer.format(plainParts)}`;
}

function toBuyText({ buy, inFiles, leftOut, folded, plainParts }: OwnVsBuyReport): string {
  const toBuy = integer.format(buy);
  const plain = plainClause(toBuy, plainParts, folded.rebrickable);
  if (
    inFiles.rebrickable === inFiles.bricklink &&
    leavesNothingOut(leftOut.rebrickable) &&
    leavesNothingOut(leftOut.bricklink) &&
    foldReduction(folded.bricklink) === foldReduction(folded.rebrickable)
  ) {
    const both = `Of the ${toBuy} to buy, ${integer.format(inFiles.rebrickable)} are in both to-buy files`;
    return foldReduction(folded.rebrickable) === 0 ? `${both}.` : `${both}; ${plain}.`;
  }
  const rebrickable = `the Rebrickable to-buy file has ${integer.format(inFiles.rebrickable)}${leftOutClause("Rebrickable", leftOut.rebrickable)}`;
  const bricklink = `the BrickLink one has ${integer.format(inFiles.bricklink)}${leftOutClause("BrickLink", leftOut.bricklink)}${foldDifferenceClause(folded.bricklink, folded.rebrickable)}`;
  return `Of the ${toBuy} to buy, ${rebrickable} and ${bricklink}; ${plain}.`;
}

function Report({
  report,
  tables,
  stem,
}: {
  readonly report: OwnVsBuyReport;
  readonly tables: TableNeeds | null;
  readonly stem: string;
}) {
  const needed = report.own + report.buy;
  return (
    <>
      <p data-own-buy-summary>
        Own {integer.format(report.own)} of {integer.format(needed)} · buy{" "}
        {integer.format(report.buy)}
        {tables && tables.toGet > 0 && ` · ${tablesToGetText(tables)}`}
      </p>
      {report.buy > 0 && <p className="bom-note">{toBuyText(report)}</p>}
      {report.custom > 0 && (
        <p className="bom-note">
          {integer.format(report.custom)} custom {report.custom === 1 ? "part" : "parts"} from your
          own files can't be bought, so {report.custom === 1 ? "it isn't" : "they aren't"} counted
          here.
        </p>
      )}
      {report.unknown.length > 0 && (
        <details>
          <summary>Unmapped owned rows ({integer.format(report.unknown.length)})</summary>
          <ul>
            {report.unknown.map((row) => (
              <li key={`${row.part} ${row.color}`}>
                {row.quantity}× part {row.part} colour {row.color}: {missingText(row)}
              </li>
            ))}
          </ul>
        </details>
      )}
      <details>
        <summary>Per line ({integer.format(report.lines.length)})</summary>
        <table className="own-buy-lines">
          <thead>
            <tr>
              <th>LDraw part</th>
              <th>Colour</th>
              <th>Rebrickable</th>
              <th>Need</th>
              <th>Own</th>
              <th>Buy</th>
            </tr>
          </thead>
          <tbody>
            {report.lines.map((line, i) => (
              <tr key={`${i} ${line.part} ${line.ldrawColor}`} data-buy={line.buy}>
                <td>{line.part.replace("ldraw:", "")}</td>
                <td>{line.ldrawColor}</td>
                <td>
                  {line.rebrickable
                    ? `${line.rebrickable.part} / ${line.rebrickable.color}`
                    : "none"}
                </td>
                <td>{integer.format(line.quantity)}</td>
                <td>{integer.format(line.own)}</td>
                <td>{integer.format(line.buy)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
      {report.buy > 0 && (
        <PartsListDownloads title="To buy" files={report.shortfall} stem={`${stem}.to-buy`} />
      )}
    </>
  );
}

export function OwnVsBuy({
  service,
  ownedParts,
  bom,
  stem,
}: {
  readonly service: IBomService;
  readonly ownedParts: IOwnedParts;
  readonly bom: BillOfMaterials | null;
  readonly stem: string;
}) {
  const view = useOwnedParts(ownedParts);
  const comparison = useComparison(service, bom, view.owned);
  const report = comparison?.report ?? null;
  return (
    <div
      className="own-vs-buy"
      data-loaded={view.loaded ? "1" : "0"}
      data-owned={view.owned?.total ?? 0}
      data-rejected={view.owned?.rejected.length ?? 0}
      data-own={report?.own ?? ""}
      data-buy={report?.buy ?? ""}
      data-unknown={report?.unknown.length ?? ""}
    >
      <h3>Own vs buy</h3>
      <label title="Rebrickable CSV: Part, Color, Quantity">
        Parts I own
        <input
          type="file"
          accept=".csv,text/csv"
          onChange={(event) => {
            const input = event.currentTarget;
            const file = input.files?.[0];
            if (!file) return;
            void ownedParts.importFile(file);
            input.value = "";
          }}
        />
      </label>
      {view.owned && <OwnedSummary owned={view.owned} ownedParts={ownedParts} />}
      {view.problem && <p className="error">{view.problem}</p>}
      {comparison?.error && <p className="error">{comparison.error}</p>}
      {report && <Report report={report} tables={bom?.tables ?? null} stem={stem} />}
    </div>
  );
}
