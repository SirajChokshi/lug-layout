import {
  EVENT_BUDGET,
  colourLabel,
  eventBudget,
  inventoryViews,
  partLabel,
  type IContributorRoster,
  type BillOfMaterials,
  type IBomService,
  type IOwnedParts,
  type LeftOutOfFile,
  type OwnBuyLine,
  type OwnedParts,
  type OwnVsBuyReport,
  type PartNames,
  type StickerFold,
  type TableNeeds,
  type UnknownOwnedPart,
} from "@brr/client";
import type { ContributorRecordV2 } from "@brr/schema/world";
import { memo, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { tablesToGetText } from "./bom-tables.tsx";
import { PartsListDownloads } from "./parts-list-downloads.tsx";
import { useOwnedParts } from "./use-owned-parts.ts";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

interface Comparison {
  readonly bom: BillOfMaterials;
  readonly context: string;
  readonly owned: OwnedParts;
  readonly report: OwnVsBuyReport | null;
  readonly error: string | null;
}

function useComparison(
  service: IBomService,
  bom: BillOfMaterials | null,
  context: string,
  owned: OwnedParts | null,
): Comparison | null {
  const [comparison, setComparison] = useState<Comparison | null>(null);
  useEffect(() => {
    if (!bom || !owned) return;
    let current = true;
    service.ownVsBuy(bom, owned).then(
      (report) => current && setComparison({ bom, context, owned, report, error: null }),
      (error: unknown) =>
        current && setComparison({ bom, context, owned, report: null, error: String(error) }),
    );
    return () => {
      current = false;
    };
  }, [service, bom, context, owned]);
  return bom !== null && comparison?.context === context && comparison.owned === owned
    ? comparison
    : null;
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
  if (difference === 0 || fold.stickers === 0) return "";
  const fewerOrMore = difference > 0 ? "fewer" : "more";
  return ` and counts ${stickersText(fold.stickers)} as ${sheetsText(fold.sheets)}, ${integer.format(Math.abs(difference))} ${fewerOrMore}`;
}

function soldWholeClause(soldWhole: number): string {
  if (soldWhole === 0) return "";
  const fewerOrMore = soldWhole > 0 ? "fewer" : "more";
  return ` and counts each assembly BrickLink sells whole as one, ${integer.format(Math.abs(soldWhole))} ${fewerOrMore}`;
}

function plainClause(toBuy: string, plainParts: number, fold: StickerFold): string {
  if (foldReduction(fold) === 0) return `the spreadsheet lists all ${toBuy}`;
  return `the spreadsheet lists them all, with the ${onSheetsText(fold)} one by one, so it counts ${integer.format(plainParts)}`;
}

function toBuyText({
  buy,
  inFiles,
  leftOut,
  folded,
  soldWhole,
  plainParts,
}: OwnVsBuyReport): string {
  const toBuy = integer.format(buy);
  const plain = plainClause(toBuy, plainParts, folded.rebrickable);
  if (
    inFiles.rebrickable === inFiles.bricklink &&
    leavesNothingOut(leftOut.rebrickable) &&
    leavesNothingOut(leftOut.bricklink) &&
    foldDifferenceClause(folded.bricklink, folded.rebrickable) === "" &&
    soldWhole === 0
  ) {
    const both = `Of the ${toBuy} to buy, ${integer.format(inFiles.rebrickable)} are in both to-buy files`;
    return foldReduction(folded.rebrickable) === 0 ? `${both}.` : `${both}; ${plain}.`;
  }
  const rebrickable = `the Rebrickable to-buy file has ${integer.format(inFiles.rebrickable)}${leftOutClause("Rebrickable", leftOut.rebrickable)}`;
  const bricklink = `the BrickLink one has ${integer.format(inFiles.bricklink)}${leftOutClause("BrickLink", leftOut.bricklink)}${foldDifferenceClause(folded.bricklink, folded.rebrickable)}${soldWholeClause(soldWhole)}`;
  return `Of the ${toBuy} to buy, ${rebrickable} and ${bricklink}; ${plain}.`;
}

type LineOrder = "buy" | "part" | "colour";

const LINE_ORDERS: ReadonlyArray<{ readonly id: LineOrder; readonly label: string }> = [
  { id: "buy", label: "Most to buy first" },
  { id: "part", label: "Part" },
  { id: "colour", label: "Colour" },
];

interface NamedLine {
  readonly line: OwnBuyLine;
  readonly part: string;
  readonly colour: string;
}

function isLineOrder(value: string): value is LineOrder {
  return LINE_ORDERS.some((order) => order.id === value);
}

const PART_ORDER = new Intl.Collator("en", { numeric: true });
const COLOUR_ORDER = new Intl.Collator("en");

function byPart(a: NamedLine, b: NamedLine): number {
  return PART_ORDER.compare(a.part, b.part);
}

function byColour(a: NamedLine, b: NamedLine): number {
  return COLOUR_ORDER.compare(a.colour, b.colour);
}

function compareLines(order: LineOrder): (a: NamedLine, b: NamedLine) => number {
  switch (order) {
    case "buy":
      return (a, b) => b.line.buy - a.line.buy || byPart(a, b) || byColour(a, b);
    case "part":
      return (a, b) => byPart(a, b) || byColour(a, b);
    case "colour":
      return (a, b) => byColour(a, b) || byPart(a, b);
    default: {
      const unhandled: never = order;
      throw new Error(`unhandled line order ${String(unhandled)}`);
    }
  }
}

function rebrickableText({ rebrickable, inOtherMoulds }: OwnBuyLine): string {
  if (rebrickable === null) return "no Rebrickable id";
  return [
    `Rebrickable ${rebrickable.part} / ${rebrickable.color}`,
    ...inOtherMoulds.map(({ part, quantity }) => `${integer.format(quantity)} owned as ${part}`),
  ].join(" · ");
}

const LineRow = memo(function LineRow({
  part,
  colour,
  mapped,
  need,
  own,
  buy,
}: {
  readonly part: string;
  readonly colour: string;
  readonly mapped: string;
  readonly need: number;
  readonly own: number;
  readonly buy: number;
}) {
  return (
    <tr data-buy={buy}>
      <td>
        {part}
        <span className="bom-meta">{mapped}</span>
      </td>
      <td>{colour}</td>
      <td>{integer.format(need)}</td>
      <td>{integer.format(own)}</td>
      <td>{integer.format(buy)}</td>
    </tr>
  );
});

interface KeyedLine extends NamedLine {
  readonly key: string;
}

function keyedLines(lines: ReadonlyArray<OwnBuyLine>, names: PartNames): ReadonlyArray<KeyedLine> {
  const seen = new Map<string, number>();
  return lines.map((line) => {
    const id = `${line.part} ${line.ldrawColor}`;
    const nth = seen.get(id) ?? 0;
    seen.set(id, nth + 1);
    return {
      key: `${id} ${nth}`,
      line,
      part: partLabel(names, line.part),
      colour: colourLabel(names, line.ldrawColor),
    };
  });
}

const PerLine = memo(function PerLine({
  lines,
  names,
  shown,
}: {
  readonly lines: ReadonlyArray<OwnBuyLine>;
  readonly names: PartNames;
  readonly shown: boolean;
}) {
  const [toBuyOnly, setToBuyOnly] = useState(false);
  const [order, setOrder] = useState<LineOrder>("buy");
  const [open, setOpen] = useState(false);
  const rowsShown = shown && open;
  const named = useMemo(() => keyedLines(lines, names), [lines, names]);
  const rows = useMemo(
    () =>
      rowsShown
        ? named.filter(({ line }) => !toBuyOnly || line.buy > 0).toSorted(compareLines(order))
        : [],
    [rowsShown, named, toBuyOnly, order],
  );
  return (
    <details className="own-buy-details" onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary onClick={() => setOpen(true)}>Per line ({integer.format(lines.length)})</summary>
      <div className="own-buy-controls">
        <label>
          <input
            type="checkbox"
            name="to-buy-only"
            checked={toBuyOnly}
            onChange={(event) => setToBuyOnly(event.currentTarget.checked)}
          />
          Only parts to buy
        </label>
        <label>
          Sort
          <select
            name="line-order"
            value={order}
            onChange={(event) => {
              const value = event.currentTarget.value;
              if (isLineOrder(value)) setOrder(value);
            }}
          >
            {LINE_ORDERS.map((option) => (
              <option key={option.id} value={option.id}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div className="own-buy-scroll">
        <table className="own-buy-lines">
          <thead>
            <tr>
              <th>Part</th>
              <th>Colour</th>
              <th>Need</th>
              <th>Own</th>
              <th>Buy</th>
            </tr>
          </thead>
          <tbody>
            {rows.map(({ key, line, part, colour }) => (
              <LineRow
                key={key}
                part={part}
                colour={colour}
                mapped={rebrickableText(line)}
                need={line.quantity}
                own={line.own}
                buy={line.buy}
              />
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
});

function Report({
  report,
  tables,
  stem,
  names,
  shown,
}: {
  readonly report: OwnVsBuyReport;
  readonly tables: TableNeeds | null;
  readonly stem: string;
  readonly names: PartNames;
  readonly shown: boolean;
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
      {!report.equivalentsRead && (
        <p className="bom-note">
          Only exact part numbers were compared: the list of assemblies and other moulds didn't
          load.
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
      <PerLine lines={report.lines} names={names} shown={shown} />
      {report.buy > 0 && (
        <PartsListDownloads title="To buy" files={report.shortfall} stem={`${stem}.to-buy`} />
      )}
    </>
  );
}

const MINE = "mine";
const BUDGET = "budget";

function useBudget(roster: IContributorRoster): {
  readonly builders: ReadonlyArray<ContributorRecordV2>;
  readonly budget: OwnedParts | null;
} {
  const builders = useSyncExternalStore(
    (listener) => roster.subscribe(listener),
    () => roster.contributors(),
  );
  const budget = useMemo(() => eventBudget(builders), [builders]);
  return { builders, budget };
}

function chosenOwned(
  choice: string,
  mine: OwnedParts | null,
  builders: ReadonlyArray<ContributorRecordV2>,
  budget: OwnedParts | null,
): OwnedParts | null {
  if (budget === null) return mine;
  if (choice === MINE) return mine ?? budget;
  if (choice === BUDGET) return budget;
  const builder = builders.find((candidate) => String(candidate.id) === choice);
  if (!builder?.inventory) return budget;
  return [...inventoryViews([builder]).values()][0]?.owned ?? budget;
}

export const OwnVsBuy = memo(function OwnVsBuy({
  service,
  ownedParts,
  roster,
  bom,
  context,
  stem,
  shown,
}: {
  readonly service: IBomService;
  readonly ownedParts: IOwnedParts;
  readonly roster: IContributorRoster;
  readonly bom: BillOfMaterials | null;
  readonly context: string;
  readonly stem: string;
  readonly shown: boolean;
}) {
  const view = useOwnedParts(ownedParts);
  const { builders, budget } = useBudget(roster);
  const [choice, setChoice] = useState(MINE);
  const owned = useMemo(
    () => chosenOwned(choice, view.owned, builders, budget),
    [choice, view.owned, builders, budget],
  );
  const comparison = useComparison(service, bom, context, owned);
  const report = comparison?.report ?? null;
  return (
    <div
      className="own-vs-buy"
      data-loaded={view.loaded ? "1" : "0"}
      data-owned={view.owned?.total ?? 0}
      data-compared={owned?.total ?? 0}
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
      {budget !== null && (
        <label className="own-vs-buy-choice">
          Compare with
          <select
            value={
              (choice === MINE && view.owned === null) ||
              (choice !== MINE &&
                choice !== BUDGET &&
                !builders.some(
                  (builder) => String(builder.id) === choice && builder.inventory !== undefined,
                ))
                ? BUDGET
                : choice
            }
            onChange={(event) => setChoice(event.currentTarget.value)}
          >
            {view.owned !== null && <option value={MINE}>Parts I own</option>}
            <option value={BUDGET}>
              {EVENT_BUDGET} ({integer.format(budget.total)} parts)
            </option>
            {builders
              .filter((builder) => builder.inventory !== undefined)
              .map((builder) => (
                <option key={builder.id} value={String(builder.id)}>
                  {builder.name}'s inventory
                </option>
              ))}
          </select>
        </label>
      )}
      {view.problem && (
        <p className="error" role="alert">
          {view.problem}
        </p>
      )}
      {comparison?.error && (
        <p className="error" role="alert">
          {comparison.error}
        </p>
      )}
      {comparison && report && (
        <Report
          report={report}
          tables={comparison.bom.tables}
          stem={stem}
          names={comparison.bom.names}
          shown={shown}
        />
      )}
    </div>
  );
});
