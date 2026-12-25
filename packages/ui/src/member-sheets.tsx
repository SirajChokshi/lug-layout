import {
  broughtTableCount,
  memberSheetsHtml,
  type BillOfMaterials,
  type IBomService,
  type IBomSource,
  type MemberSheet,
} from "@brr/client";
import type { ContributorRecordV2 } from "@brr/schema/world";
import { useEffect, useState } from "react";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });
const UNOWNED = "No owner";

interface Member {
  readonly builder: number | null;
  readonly name: string;
  readonly color: string | null;
}

function membersOf(builders: ReadonlyArray<ContributorRecordV2>): ReadonlyArray<Member> {
  return [
    ...builders.map((builder) => ({
      builder: builder.id,
      name: builder.name,
      color: builder.color,
    })),
    { builder: null, name: UNOWNED, color: null },
  ];
}

export function memberName(
  builders: ReadonlyArray<ContributorRecordV2>,
  builder: number | null,
): string {
  if (builder === null) return UNOWNED;
  return builders.find((found) => found.id === builder)?.name ?? UNOWNED;
}

export function memberColor(
  builders: ReadonlyArray<ContributorRecordV2>,
  builder: number | null,
): string | null {
  if (builder === null) return null;
  return builders.find((found) => found.id === builder)?.color ?? null;
}

function counted(count: number, one: string, many: string): string {
  return `${integer.format(count)} ${count === 1 ? one : many}`;
}

const SHEET_URL_LIFETIME_MS = 60_000;

export function openMemberSheets(sheets: ReadonlyArray<MemberSheet>): void {
  const layout = sheets[0]?.bom.layout ?? "";
  const url = URL.createObjectURL(
    new Blob([memberSheetsHtml(sheets, layout)], { type: "text/html" }),
  );
  setTimeout(() => URL.revokeObjectURL(url), SHEET_URL_LIFETIME_MS);
  const opened = window.open(url, "_blank");
  if (opened === null) {
    const link = document.createElement("a");
    link.href = url;
    link.download = `${sheets.map((sheet) => sheet.bom.name).join("-")}.member-sheet.html`;
    link.click();
  }
}

export function MemberSwatch({ color }: { readonly color: string | null }) {
  return (
    <span
      className="member-swatch"
      data-unowned={color === null}
      style={color === null ? undefined : { background: color }}
      aria-hidden="true"
    />
  );
}

interface OverviewList {
  readonly key: string;
  readonly boms: ReadonlyArray<BillOfMaterials>;
  readonly error: string | null;
}

export function MemberOverview({
  service,
  source,
  builders,
  revision,
  onOpen,
}: {
  readonly service: IBomService;
  readonly source: IBomSource;
  readonly builders: ReadonlyArray<ContributorRecordV2>;
  readonly revision: string;
  readonly onOpen: (builder: number | null) => void;
}) {
  const members = membersOf(builders);
  const key = `${revision} ${members.map((member) => `${member.builder}:${member.name}`).join(",")}`;
  const [list, setList] = useState<OverviewList | null>(null);
  useEffect(() => {
    let current = true;
    Promise.all(
      membersOf(builders).map((member) =>
        service.billOfMaterials(source, { kind: "builder", builder: member.builder }),
      ),
    ).then(
      (boms) => current && setList({ key, boms, error: null }),
      (error: unknown) => current && setList({ key, boms: [], error: String(error) }),
    );
    return () => {
      current = false;
    };
  }, [service, source, builders, key]);
  const shown = list?.key === key ? list : null;
  const sheets = members.flatMap((member, at) => {
    const bom = shown?.boms[at];
    return bom === undefined ? [] : [{ member, bom }];
  });
  const listed = sheets.filter(
    ({ member, bom }) =>
      member.builder !== null ||
      bom.placements > 0 ||
      bom.notCounted.length > 0 ||
      bom.broughtTables.length > 0,
  );
  return (
    <div className="member-sheets" aria-busy={shown === null}>
      <p className="bom-note">
        Each builder's sheet is the models and tables they bring. Open one for its wanted list. Laid
        track and trains have no owner yet, so they stay with No owner.
      </p>
      {shown?.error && <p className="error">{shown.error}</p>}
      {shown === null && <p className="bom-meta">Counting each builder…</p>}
      <ul className="member-list">
        {listed.map(({ member, bom }) => (
          <li
            key={member.builder ?? "unowned"}
            className="member-row"
            data-member={member.builder ?? "unowned"}
          >
            <button type="button" className="member-open" onClick={() => onOpen(member.builder)}>
              <MemberSwatch color={member.color} />
              <span className="member-name">{member.name}</span>
              <span className="bom-meta" data-member-parts={bom.parts}>
                {counted(bom.placements, "model or track piece", "models and track pieces")} ·{" "}
                {counted(bom.parts, "part", "parts")}
                {bom.broughtTables.length > 0 &&
                  ` · ${counted(broughtTableCount(bom.broughtTables), "table", "tables")}`}
              </span>
            </button>
          </li>
        ))}
      </ul>
      {listed.length > 0 && (
        <div className="member-actions">
          <button
            type="button"
            onClick={() =>
              openMemberSheets(
                listed.map(({ member, bom }) => ({
                  member: member.name,
                  color: member.color,
                  bom,
                })),
              )
            }
          >
            Open all member sheets
          </button>
        </div>
      )}
    </div>
  );
}
