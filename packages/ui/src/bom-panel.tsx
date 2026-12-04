import {
  followedPlanId,
  type BillOfMaterials,
  type BomScope,
  type CatalogBom,
  type IBomService,
  type IBomSource,
  type IPaletteThumbnails,
  type IPlanService,
  type IOwnedParts,
  type LeftOutLine,
  type PlacementRegion,
  type PlanRegion,
  type PlanRenames,
  type UnloadedLine,
} from "@brr/client";
import { useEffect, useState } from "react";
import { useActivePlan } from "./use-plan-version.ts";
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

function catalogText(catalog: CatalogBom): string {
  const parts = catalog.lines.reduce((sum, line) => sum + line.quantity, 0);
  const unmapped = catalog.unmapped.reduce((sum, line) => sum + line.quantity, 0);
  const keywordOnly = catalog.lines
    .filter((line) => line.fromKeywordOnly)
    .reduce((sum, line) => sum + line.quantity, 0);
  const keywordText =
    keywordOnly > 0 ? `, ${integer.format(keywordOnly)} with an id from an LDraw keyword only` : "";
  return `${integer.format(parts)} parts in ${integer.format(catalog.lines.length)} lots, ${integer.format(unmapped)} unmapped${keywordText}`;
}

function scopeOf(
  kind: BomScope["kind"],
  draft: RegionDraft,
  plan: PlanRegion | null,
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
      return plan ? { kind: "plan", planId: plan.id } : { kind: "world" };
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

interface BuiltList {
  readonly scopeKey: string;
  readonly bom: BillOfMaterials;
}

function followedList(built: BuiltList | null, renames: PlanRenames): BuiltList | null {
  const scope = built?.bom.scope;
  if (!built || scope?.kind !== "plan") return built;
  const planId = followedPlanId(scope.planId, renames);
  if (planId === null) return null;
  if (planId === scope.planId) return built;
  return {
    scopeKey: planScopeKey(planId),
    bom: { ...built.bom, scope: { kind: "plan", planId } },
  };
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
            {line.quantity}× {line.part} colour {line.ldrawColor} (no {line.missing} id)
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
  const [built, setBuilt] = useState<BuiltList | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(
    () => plans?.onRenamed((renames) => setBuilt((shown) => followedList(shown, renames))),
    [plans],
  );
  const scopeKey = scopeKeyOf(scopeKind, draft, plan, selectionLabel);
  const bom = built?.scopeKey === scopeKey ? built.bom : null;

  const build = (): void => {
    setError(null);
    const scope = scopeOf(scopeKind, draft, plan);
    if (typeof scope === "string") {
      setError(scope);
      return;
    }
    const renamedWhileBuilding: PlanRenames[] = [];
    const unfollow = plans?.onRenamed((renames) => renamedWhileBuilding.push(renames));
    service
      .billOfMaterials(source, scope)
      .then(
        (list) =>
          setBuilt(
            renamedWhileBuilding.reduce<BuiltList | null>(followedList, { scopeKey, bom: list }),
          ),
        (e: unknown) => setError(String(e)),
      )
      .finally(() => unfollow?.());
  };

  return (
    <section className="bom" aria-label="Parts list">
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
      <div className="bom-controls">
        <button type="button" onClick={build}>
          Build parts list
        </button>
      </div>
      {error && <p className="error">{error}</p>}
      {bom && <UnloadedLines lines={bom.unloaded} />}
      {bom && <LeftOutLines lines={bom.leftOut} />}
      {bom?.shopping && <ShoppingLines list={bom.shopping} thumbnails={thumbnails} />}
      <div role="status">
        {bom && (
          <dl>
            <div>
              <dt>Placements</dt>
              <dd>{integer.format(bom.placements)}</dd>
            </div>
            <div>
              <dt>Parts (lines)</dt>
              <dd>
                {integer.format(bom.parts)} ({integer.format(bom.ldraw.length)})
              </dd>
            </div>
            <div>
              <dt>Rebrickable</dt>
              <dd>{catalogText(bom.rebrickable)}</dd>
            </div>
            <div>
              <dt>BrickLink</dt>
              <dd>{catalogText(bom.bricklink)}</dd>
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
