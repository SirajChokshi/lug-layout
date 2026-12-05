import {
  type BillOfMaterials,
  type BomScope,
  type CatalogBom,
  type StickerFold,
  type IBomService,
  type IBomSource,
  type IPaletteThumbnails,
  type IPlanService,
  type IOwnedParts,
  type LeftOutLine,
  type PlacementRegion,
  type PlanRegion,
  type UnloadedLine,
} from "@brr/client";
import { useEffect, useMemo, useState } from "react";
import { useActivePlan, usePlanVersion } from "./use-plan-version.ts";
import { BomTables } from "./bom-tables.tsx";
import { OwnVsBuy } from "./own-vs-buy.tsx";
import { PartsListDownloads } from "./parts-list-downloads.tsx";
import { ShoppingLines } from "./shopping-list.tsx";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

interface BomPanelProps {
  readonly service: IBomService;
  readonly ownedParts: IOwnedParts;
  readonly source: IBomSource;
  readonly region?: PlacementRegion | null;
  readonly selectionLabel: string | null;
  readonly plans: IPlanService | null;
  readonly thumbnails: IPaletteThumbnails | null;
}

const REGION_FIELDS = ["minX", "minZ", "maxX", "maxZ"] as const;
type RegionField = (typeof REGION_FIELDS)[number];
type RegionDraft = Record<RegionField, string>;

function draftOf(region: PlacementRegion | null): RegionDraft {
  return {
    minX: String(region?.minX ?? 0),
    minZ: String(region?.minZ ?? 0),
    maxX: String(region?.maxX ?? 0),
    maxZ: String(region?.maxZ ?? 0),
  };
}

function regionOf(draft: RegionDraft): PlacementRegion | string {
  const [minX, minZ, maxX, maxZ] = REGION_FIELDS.map((field) => Number(draft[field]));
  if (
    minX === undefined ||
    minZ === undefined ||
    maxX === undefined ||
    maxZ === undefined ||
    ![minX, minZ, maxX, maxZ].every(Number.isInteger) ||
    minX >= maxX ||
    minZ >= maxZ
  ) {
    return "Region bounds must be integer LDU with min < max on both axes";
  }
  return { minX, minZ, maxX, maxZ };
}

function counted(count: number, one: string, many: string): string {
  return `${integer.format(count)} ${count === 1 ? one : many}`;
}

function quantityOf(lines: ReadonlyArray<{ readonly quantity: number }>): number {
  let quantity = 0;
  for (const line of lines) quantity += line.quantity;
  return quantity;
}

function placementsText(bom: BillOfMaterials): string {
  const placed = counted(
    bom.placements - bom.vehicles,
    "model or track piece",
    "models and track pieces",
  );
  return bom.vehicles === 0
    ? placed
    : `${placed}, ${counted(bom.vehicles, "rail vehicle", "rail vehicles")}`;
}

function foldReduction({ stickers, sheets }: StickerFold): number {
  return stickers - sheets;
}

function onSheetsText({ stickers, sheets }: StickerFold): string {
  return `${counted(stickers, "sticker", "stickers")} on ${counted(sheets, "sheet", "sheets")}`;
}

function toGetText(bom: BillOfMaterials): string {
  const toGet =
    quantityOf(bom.rebrickable.lines) +
    quantityOf(bom.rebrickable.unmapped) +
    quantityOf(bom.rebrickable.custom) +
    quantityOf(bom.rebrickable.thirdParty);
  const fewer = foldReduction(bom.rebrickable.folded);
  const changes: string[] = [];
  if (bom.splitParts > 0) {
    changes.push(
      `${integer.format(bom.splitParts)} more for the ${counted(bom.splitAssemblies, "assembly counted as the parts it's sold as", "assemblies counted as the parts they're sold as")}`,
    );
  }
  if (fewer > 0) {
    changes.push(
      `${integer.format(fewer)} fewer for the ${onSheetsText(bom.rebrickable.folded)}, each sheet counted once`,
    );
  }
  const total = integer.format(toGet);
  const placed = `the ${integer.format(bom.parts)} placed`;
  if (changes.length === 0) return `${total}, as placed`;
  if (changes.length === 1) return `${total}: ${placed} and ${changes[0] ?? ""}`;
  return `${total}: ${placed}, ${changes.join(", and ")}`;
}

function foldDifferenceText(catalog: CatalogBom, basis: StickerFold): string | null {
  const difference = foldReduction(catalog.folded) - foldReduction(basis);
  if (difference === 0) return null;
  const fewerOrMore = difference > 0 ? "fewer" : "more";
  const { stickers, sheets } = catalog.folded;
  return `it counts ${counted(stickers, "sticker", "stickers")} as ${counted(sheets, "sheet", "sheets")}, ${integer.format(Math.abs(difference))} ${fewerOrMore} than Parts to get`;
}

interface LeftOut {
  readonly count: number;
  readonly one: string;
  readonly many: string;
}

function listed(clauses: ReadonlyArray<string>): string {
  const last = clauses.at(-1) ?? "";
  return clauses.length < 2 ? last : `${clauses.slice(0, -1).join(", ")} and ${last}`;
}

function leftOutText(reasons: ReadonlyArray<LeftOut>): string | null {
  const given = reasons.filter((reason) => reason.count > 0);
  if (given.length === 0) return null;
  const clauses = given.map((reason, index) => {
    const verb = reason.count === 1 ? reason.one : reason.many;
    return index === 0
      ? `${counted(reason.count, "part", "parts")} ${verb}`
      : `${integer.format(reason.count)} ${verb}`;
  });
  const total = given.reduce((sum, reason) => sum + reason.count, 0);
  const which = given.length > 1 ? integer.format(total) : total === 1 ? "it" : "them";
  return `${listed(clauses)}, so the file leaves ${which} out`;
}

function catalogText(catalog: CatalogBom, name: string, basis: StickerFold): string {
  const parts = quantityOf(catalog.lines);
  const keywordOnly = quantityOf(catalog.lines.filter((line) => line.fromKeywordOnly));
  const notes: string[] = [];
  const leftOut = leftOutText([
    { count: quantityOf(catalog.unmapped), one: `has no ${name} id`, many: `have no ${name} id` },
    { count: quantityOf(catalog.custom), one: "is custom", many: "are custom" },
    { count: quantityOf(catalog.thirdParty), one: "is third-party", many: "are third-party" },
  ]);
  if (leftOut !== null) notes.push(leftOut);
  const folding = foldDifferenceText(catalog, basis);
  if (folding !== null) notes.push(folding);
  if (keywordOnly > 0) {
    notes.push(`${integer.format(keywordOnly)} with an id from an LDraw keyword only`);
  }
  const inFile = `${counted(parts, "part", "parts")} in ${counted(catalog.lines.length, "lot", "lots")}`;
  return notes.length === 0 ? inFile : `${inFile} · ${notes.join(" · ")}`;
}

function scopeOf(
  kind: BomScope["kind"],
  draft: RegionDraft,
  planId: string | null,
): BomScope | string {
  switch (kind) {
    case "world":
      return { kind: "world" };
    case "selection":
      return { kind: "selection" };
    case "region": {
      const parsed = regionOf(draft);
      return typeof parsed === "string" ? parsed : { kind: "region", region: parsed };
    }
    case "plan":
      return planId === null ? { kind: "world" } : { kind: "plan", planId };
    default: {
      const unhandled: never = kind;
      throw new Error(`unhandled scope ${String(unhandled)}`);
    }
  }
}

function scopeKeyOf(
  kind: BomScope["kind"],
  draft: RegionDraft,
  plan: PlanRegion | null,
  selectionLabel: string | null,
): string {
  switch (kind) {
    case "world":
      return kind;
    case "selection":
      return `${kind}:${selectionLabel ?? ""}`;
    case "region":
      return `${kind}:${REGION_FIELDS.map((field) => draft[field]).join(",")}`;
    case "plan":
      return planScopeKey(plan?.id ?? "");
    default: {
      const unhandled: never = kind;
      throw new Error(`unhandled scope ${String(unhandled)}`);
    }
  }
}

function planScopeKey(planId: string): string {
  return `plan:${planId}`;
}

interface LiveList {
  readonly scopeKey: string;
  readonly key: string;
  readonly bom: BillOfMaterials | null;
  readonly error: string | null;
}

interface LiveView {
  readonly bom: BillOfMaterials | null;
  readonly error: string | null;
  readonly updating: boolean;
}

function useLiveList(
  service: IBomService,
  source: IBomSource,
  scope: BomScope | string,
  scopeKey: string,
  key: string,
): LiveView {
  const [list, setList] = useState<LiveList | null>(null);
  useEffect(() => {
    if (typeof scope === "string") return;
    let current = true;
    service.billOfMaterials(source, scope).then(
      (bom) => current && setList({ scopeKey, key, bom, error: null }),
      (error: unknown) => current && setList({ scopeKey, key, bom: null, error: String(error) }),
    );
    return () => {
      current = false;
    };
  }, [service, source, scope, scopeKey, key]);
  if (typeof scope === "string") return { bom: null, error: scope, updating: false };
  const shown = list?.scopeKey === scopeKey ? list : null;
  return { bom: shown?.bom ?? null, error: shown?.error ?? null, updating: shown?.key !== key };
}

function UnloadedLines({ lines }: { readonly lines: ReadonlyArray<UnloadedLine> }) {
  if (lines.length === 0) return null;
  const placements = lines.reduce((sum, line) => sum + line.quantity, 0);
  return (
    <details className="bom-unloaded" data-unloaded={placements} open>
      <summary className="plan-errors">
        {integer.format(placements)} {placements === 1 ? "placement" : "placements"} not loaded
      </summary>
      <p>
        The world file holds {placements === 1 ? "a placement" : "placements"} this catalog has no
        part or colour for, so {placements === 1 ? "its" : "their"} parts aren't in this list or the
        Rebrickable and BrickLink files. The plain CSV lists {placements === 1 ? "it" : "them"}.
      </p>
      <ul>
        {lines.map((line) => (
          <li key={`${line.ref}-${line.ldrawColor}`} data-part={line.ref}>
            {line.quantity}× {line.label}
          </li>
        ))}
      </ul>
    </details>
  );
}

function LeftOutLines({ lines }: { readonly lines: ReadonlyArray<LeftOutLine> }) {
  if (lines.length === 0) return null;
  const one = lines.length === 1;
  return (
    <details className="bom-unloaded bom-left-out" data-left-out={lines.length} open>
      <summary className="plan-errors">
        {integer.format(lines.length)} {one ? "layout piece" : "layout pieces"} left out
      </summary>
      <p>
        {one ? "A piece" : "Pieces"} of an imported layout couldn't be placed where the file puts{" "}
        {one ? "it" : "them"}, so {one ? "its" : "their"} parts aren't in this list or the
        Rebrickable and BrickLink files. The plain CSV lists {one ? "it" : "them"}.
      </p>
      <ul>
        {lines.map((line) => (
          <li key={`${line.layout}-${line.name}-${line.reason}`} data-piece={line.name}>
            {line.name} from {line.layout}: {line.reason}
          </li>
        ))}
      </ul>
    </details>
  );
}

function UnmappedLines({ catalog, name }: { readonly catalog: CatalogBom; readonly name: string }) {
  if (catalog.unmapped.length === 0) return null;
  return (
    <details>
      <summary>
        Unmapped in {name} ({integer.format(catalog.unmapped.length)})
      </summary>
      <ul>
        {catalog.unmapped.map((line) => (
          <li key={`${line.part}-${line.ldrawColor}`}>
            {line.quantity}× {line.part} colour {line.ldrawColor}{" "}
            {line.notSoldAlone ? "(not sold alone)" : `(no ${line.missing} id)`}
          </li>
        ))}
      </ul>
    </details>
  );
}

export function BomPanel({
  service,
  ownedParts,
  source,
  region,
  selectionLabel,
  plans,
  thumbnails,
}: BomPanelProps) {
  const plan = useActivePlan(plans);
  const offersRegion = region !== undefined;
  const [chosenKind, setScopeKind] = useState<BomScope["kind"]>(region ? "region" : "world");
  const scopeKind = chosenKind === "plan" && !plan ? "world" : chosenKind;
  const [draft, setDraft] = useState<RegionDraft>(() => draftOf(region ?? null));
  const planVersion = usePlanVersion(plans);
  const scopeKey = scopeKeyOf(scopeKind, draft, plan, selectionLabel);
  const key = `${scopeKey} ${source.bomRevision()} ${scopeKind === "plan" ? planVersion : 0}`;
  const planId = plan?.id ?? null;
  const scope = useMemo(() => scopeOf(scopeKind, draft, planId), [scopeKind, draft, planId]);
  const { bom, error, updating } = useLiveList(service, source, scope, scopeKey, key);

  return (
    <section
      className="bom"
      aria-label="Parts list"
      aria-busy={updating}
      data-parts-list={updating ? "updating" : "current"}
      data-scope={scopeKey}
    >
      <h2>Parts list</h2>
      <div className="bom-controls" role="radiogroup" aria-label="Count parts in">
        <label>
          <input
            type="radio"
            name="bom-scope"
            value="world"
            checked={scopeKind === "world"}
            onChange={() => setScopeKind("world")}
          />
          World
        </label>
        {offersRegion && (
          <label>
            <input
              type="radio"
              name="bom-scope"
              value="region"
              checked={scopeKind === "region"}
              onChange={() => setScopeKind("region")}
            />
            Region (LDU, placement origins)
          </label>
        )}
        {selectionLabel !== null && (
          <label>
            <input
              type="radio"
              name="bom-scope"
              value="selection"
              checked={scopeKind === "selection"}
              onChange={() => setScopeKind("selection")}
            />
            Selection ({selectionLabel})
          </label>
        )}
        {plan !== null && (
          <label>
            <input
              type="radio"
              name="bom-scope"
              value="plan"
              checked={scopeKind === "plan"}
              onChange={() => setScopeKind("plan")}
            />
            Plan ({plan.name})
          </label>
        )}
      </div>
      {scopeKind === "region" && (
        <div className="bom-region">
          {REGION_FIELDS.map((field) => (
            <label key={field}>
              {field}
              <input
                name={field}
                inputMode="numeric"
                value={draft[field]}
                onChange={(event) => setDraft({ ...draft, [field]: event.target.value })}
              />
            </label>
          ))}
        </div>
      )}
      {error && <p className="error">{error}</p>}
      {bom && <UnloadedLines lines={bom.unloaded} />}
      {bom && <LeftOutLines lines={bom.leftOut} />}
      {bom?.shopping && <ShoppingLines list={bom.shopping} thumbnails={thumbnails} />}
      <div role="status">
        {bom && (
          <dl>
            <div>
              <dt>Placements</dt>
              <dd data-placements={bom.placements - bom.vehicles} data-vehicles={bom.vehicles}>
                {placementsText(bom)}
              </dd>
            </div>
            <div>
              <dt>Parts placed</dt>
              <dd data-parts={bom.parts}>
                {integer.format(bom.parts)} in{" "}
                {counted(bom.ldraw.length, "part and colour line", "part and colour lines")}
              </dd>
            </div>
            <div>
              <dt>Parts to get</dt>
              <dd>{toGetText(bom)}</dd>
            </div>
            <div>
              <dt>Rebrickable file</dt>
              <dd>{catalogText(bom.rebrickable, "Rebrickable", bom.rebrickable.folded)}</dd>
            </div>
            <div>
              <dt>BrickLink file</dt>
              <dd>{catalogText(bom.bricklink, "BrickLink", bom.rebrickable.folded)}</dd>
            </div>
          </dl>
        )}
      </div>
      {bom && (
        <>
          {bom.tables && <BomTables needs={bom.tables} />}
          <PartsListDownloads title="Whole list" files={bom.files} stem={bom.name} />
          {bom.rebrickable.custom.length > 0 && (
            <details data-kind="customParts" open>
              <summary>Custom parts ({integer.format(bom.rebrickable.custom.length)})</summary>
              <ul>
                {bom.rebrickable.custom.map((line) => (
                  <li key={`${line.part}-${line.ldrawColor}`} data-part={line.part}>
                    <span className="part-badge" data-badge="custom">
                      custom
                    </span>{" "}
                    {line.quantity}× {line.part} colour {line.ldrawColor}
                  </li>
                ))}
              </ul>
            </details>
          )}
          {bom.rebrickable.thirdParty.length > 0 && (
            <details data-kind="thirdPartyParts" open>
              <summary>
                Third-party parts ({integer.format(bom.rebrickable.thirdParty.length)})
              </summary>
              <ul>
                {bom.rebrickable.thirdParty.map((line) => (
                  <li key={`${line.part}-${line.ldrawColor}`} data-part={line.part}>
                    <span className="part-badge" data-badge="third-party">
                      third-party
                    </span>{" "}
                    {line.quantity}× {line.part} · {line.vendor}
                  </li>
                ))}
              </ul>
            </details>
          )}
          <UnmappedLines catalog={bom.rebrickable} name="Rebrickable" />
          <UnmappedLines catalog={bom.bricklink} name="BrickLink" />
          {bom.uncounted.length > 0 && (
            <details>
              <summary>Not counted ({integer.format(bom.uncounted.length)})</summary>
              <ul>
                {bom.uncounted.map((item) => (
                  <li key={`${item.source}-${item.item}-${item.ldrawColor ?? ""}`}>
                    {item.quantity === null ? "" : `${item.quantity}× `}
                    {item.item}
                    {item.ldrawColor === null ? "" : ` colour ${item.ldrawColor}`} ({item.source}:{" "}
                    {item.reason})
                  </li>
                ))}
              </ul>
            </details>
          )}
        </>
      )}
      <OwnVsBuy service={service} ownedParts={ownedParts} bom={bom} stem={bom?.name ?? ""} />
    </section>
  );
}
