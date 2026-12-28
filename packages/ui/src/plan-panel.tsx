import { BridgeHeadroom } from "./bridge-headroom.tsx";
import {
  fillGridText,
  freeFloorSpot,
  OWN_SIZE_FILL_STUDS,
  type TableFillPlate,
  AISLE_SIDES,
  DEFAULT_TABLE_HEIGHT_MM,
  boxInContext,
  MM_PER_CM,
  MM_PER_STUD,
  OBSTACLE_KINDS,
  UNSTATED_OBSTACLE_KIND,
  REAL_SET_TITLE,
  cmText,
  latticeStudsText,
  realSetsText,
  issueTallyText,
  lduFromMm,
  loopKey,
  lowestFreeName,
  PLAN_NOUN,
  notMadeReach,
  notMadeSummary,
  placedTableCounts,
  placementKeyText,
  planVerdictReason,
  planVerdictText,
  roomOriginCentredOn,
  studsText,
  shortTableTypes,
  tableNeeds,
  tableShortText,
  mmRectFromWorld,
  wallBounds,
  type HeldItemView,
  type IEditor,
  type IEditorCamera,
  type IContributorRoster,
  type IPlanService,
  type IPlanSheetService,
  type ISheetSets,
  type IUnderlayService,
  type EndMark,
  type IssueSeverity,
  type IssueTally,
  type MarkedEndView,
  type MmRect,
  type NotMadeReach,
  type NotMadeRow,
  type PlanIssue,
  type PlanRegion,
  type PlacementKey,
  type PlanRuleRow,
  type PlanTable,
  type RuleCoverage,
  type SeamTally,
  type TableTop,
  type TableTurn,
  type TableType,
  type TablePatch,
  type WallGap,
  type TableTypeInput,
  type VenueInput,
  type VenueItems,
  type VenueList,
} from "@brr/client";
import { UnderlaySection } from "./underlay-section.tsx";
import { InspectorSection, NamedGlance } from "./inspector-section.tsx";
import {
  createContext,
  memo,
  useContext,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from "react";
import { OwnerField } from "./builders.tsx";
import { SetupChecklistEntry } from "./setup-checklist-entry.tsx";
import { checkWords, tallyClass, type CheckWords } from "./plan-checks.tsx";
import { PrintSheets } from "./print-sheets.tsx";
import { usePlanVersion, useTableFitVersion } from "./use-plan-version.ts";
import { useCanvasReveal } from "./canvas-reveal.ts";
import { usePrintRequest } from "./print-request.ts";
import { useFocusFirstField } from "./use-focus-first-field.ts";
import { useSettledText } from "./use-settled-text.ts";

const DEFAULT_ROOM_MM = { width: 4000, depth: 3000 } as const;
const DEFAULT_OBSTACLE: MmRect = { x: 0, z: 0, width: 400, depth: 400 };
const DEFAULT_AISLE_DEPTH_MM = 1000;
const FOLDED_PAST = 8;
const ITEM_OPENING_FRAMES = 10;
const VERDICT_HOLD_MS = 1000;

function CommitInput<T>({
  value,
  name,
  type = "number",
  step,
  maxLength,
  className,
  ariaLabel,
  parse,
  onCommit,
  onEscape,
}: {
  readonly value: string;
  readonly name: string;
  readonly type?: "number" | "text";
  readonly step?: string;
  readonly maxLength?: number;
  readonly className?: string;
  readonly ariaLabel?: string;
  readonly parse: (text: string) => T | null;
  readonly onCommit: (parsed: T) => void;
  readonly onEscape?: () => void;
}) {
  const [draft, setDraft] = useState(value);
  const [shown, setShown] = useState(value);
  const [typing, setTyping] = useState(false);
  const pending = useRef(false);
  if (shown !== value) {
    setShown(value);
    if (!typing) setDraft(value);
  }
  const revert = (): void => {
    pending.current = false;
    setTyping(false);
    setDraft(value);
  };
  const commit = (): void => {
    if (!pending.current) return;
    const parsed = draft.trim() === "" ? null : parse(draft);
    revert();
    if (parsed !== null && draft !== value) onCommit(parsed);
  };
  return (
    <input
      type={type}
      step={step}
      maxLength={maxLength}
      className={className}
      name={name}
      aria-label={ariaLabel}
      value={draft}
      onChange={(event) => {
        pending.current = true;
        setTyping(true);
        setDraft(event.target.value);
      }}
      onBlur={commit}
      onKeyDown={(event) => {
        if (event.key === "Enter") commit();
        if (event.key !== "Escape" || (!typing && !onEscape)) return;
        event.stopPropagation();
        revert();
        onEscape?.();
      }}
    />
  );
}

function namedText(text: string): string | null {
  const trimmed = text.trim();
  return trimmed === "" ? null : trimmed;
}

function wholeNumber(text: string): number | null {
  const parsed = Number(text);
  return Number.isInteger(parsed) ? parsed : null;
}

function MmField({
  label,
  value,
  onCommit,
  name,
}: {
  readonly label: string;
  readonly value: number;
  readonly onCommit: (mm: number) => void;
  readonly name: string;
}) {
  return (
    <label className="mm-field">
      <span>{label}</span>
      <CommitInput
        value={String(value)}
        name={name}
        step="1"
        parse={wholeNumber}
        onCommit={onCommit}
      />
    </label>
  );
}

function ScaledField({
  label,
  unit,
  text,
  mmPerUnit,
  name,
  onCommit,
}: {
  readonly label: string;
  readonly unit: string;
  readonly text: string;
  readonly mmPerUnit: number;
  readonly name: string;
  readonly onCommit: (mm: number) => void;
}) {
  return (
    <label className="scaled-field">
      <CommitInput
        value={text}
        name={name}
        step="any"
        ariaLabel={`${label} in ${unit}`}
        parse={(typed) => {
          const parsed = Number(typed);
          return Number.isFinite(parsed) ? Math.round(parsed * mmPerUnit) : null;
        }}
        onCommit={onCommit}
      />
      <span className="scaled-unit">{unit}</span>
    </label>
  );
}

function StudCmFields({
  label,
  name,
  mm,
  onCommit,
}: {
  readonly label: string;
  readonly name: string;
  readonly mm: number;
  readonly onCommit: (mm: number) => void;
}) {
  const ldu = lduFromMm(mm);
  return (
    <div className="stud-cm" data-field={name}>
      <span className="stud-cm-label">{label}</span>
      <ScaledField
        label={label}
        unit="studs"
        text={studsText(ldu)}
        name={`${name}-studs`}
        mmPerUnit={MM_PER_STUD}
        onCommit={onCommit}
      />
      <ScaledField
        label={label}
        unit="cm"
        text={cmText(ldu)}
        name={`${name}-cm`}
        mmPerUnit={MM_PER_CM}
        onCommit={onCommit}
      />
    </div>
  );
}

function positive(mm: number): boolean {
  return mm > 0;
}

function TableFields({
  table,
  leftWallMm,
  backWallMm,
  typed,
  onChange,
  onWallGap,
}: {
  readonly table: PlanTable;
  readonly leftWallMm: number;
  readonly backWallMm: number;
  readonly typed: boolean;
  readonly onChange: (patch: TablePatch) => void;
  readonly onWallGap: (gapMm: WallGap) => void;
}) {
  const { rect } = table;
  return (
    <div className="table-fields">
      <fieldset className="plan-edits" disabled={typed}>
        <StudCmFields
          label="Width"
          name={`${table.id}-width`}
          mm={rect.width}
          onCommit={(width) => positive(width) && onChange({ rect: { width } })}
        />
        <StudCmFields
          label="Depth"
          name={`${table.id}-depth`}
          mm={rect.depth}
          onCommit={(depth) => positive(depth) && onChange({ rect: { depth } })}
        />
      </fieldset>
      <StudCmFields
        label="From left wall"
        name={`${table.id}-x`}
        mm={rect.x - leftWallMm}
        onCommit={(left) => onWallGap({ left })}
      />
      <StudCmFields
        label="From back wall"
        name={`${table.id}-z`}
        mm={rect.z - backWallMm}
        onCommit={(back) => onWallGap({ back })}
      />
      <fieldset className="plan-edits" disabled={typed}>
        <div className="stud-cm">
          <span className="stud-cm-label">Height</span>
          <ScaledField
            label="Height"
            unit="cm"
            text={cmText(lduFromMm(table.heightMm))}
            name={`${table.id}-height`}
            mmPerUnit={MM_PER_CM}
            onCommit={(heightMm) => positive(heightMm) && onChange({ heightMm })}
          />
        </div>
      </fieldset>
    </div>
  );
}

function DrawTablesButton({
  editor,
  drawing,
  label,
  title,
}: {
  readonly editor: IEditor;
  readonly drawing: boolean;
  readonly label: string;
  readonly title?: string;
}) {
  return (
    <button
      type="button"
      data-action="draw-table"
      title={title}
      aria-pressed={drawing}
      onClick={() => editor.setTableTool(!drawing)}
    >
      {drawing ? "Done drawing tables" : label}
      <span className="key-hint"> (B)</span>
    </button>
  );
}

function RectFields({
  prefix,
  rect,
  onChange,
}: {
  readonly prefix: string;
  readonly rect: MmRect;
  readonly onChange: (rect: Readonly<Partial<MmRect>>) => void;
}) {
  return (
    <>
      <MmField name={`${prefix}-x`} label="x mm" value={rect.x} onCommit={(x) => onChange({ x })} />
      <MmField name={`${prefix}-z`} label="z mm" value={rect.z} onCommit={(z) => onChange({ z })} />
      <MmField
        name={`${prefix}-width`}
        label="width mm"
        value={rect.width}
        onCommit={(width) => onChange({ width })}
      />
      <MmField
        name={`${prefix}-depth`}
        label="depth mm"
        value={rect.depth}
        onCommit={(depth) => onChange({ depth })}
      />
    </>
  );
}

function reachFrom(plan: PlanRegion): string {
  return plan.footprint.aisles.some((aisle) => aisle.side === "crew")
    ? "a crew aisle"
    : "a table edge you can stand at";
}

function counted(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

function PlanItems({
  list,
  count,
  one,
  many,
  children,
}: {
  readonly list: string;
  readonly count: number;
  readonly one: string;
  readonly many: string;
  readonly children: ReactNode | (() => ReactNode);
}) {
  const [open, setOpen] = useState(count <= FOLDED_PAST);
  if (count === 0) return null;
  return (
    <details
      className="plan-items"
      data-list={list}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{counted(count, one, many)}</summary>
      {open && (typeof children === "function" ? children() : children)}
    </details>
  );
}

function planGlance(active: PlanRegion | null, plans: IPlanService): ReactNode {
  if (!active) return null;
  const verdict = planVerdictText(plans.displayedCoverage(active.id).verdict);
  return <NamedGlance name={active.name} after={` · ${verdict}`} />;
}

const STAGE_NOTE =
  "The ground under the layout is a display stage, not a planned table. Check this layout or Draw a table plans real ones, and they stand on the stage.";

function NewPlanForm({
  camera,
  plans,
  onMade,
}: {
  readonly camera: IEditorCamera;
  readonly plans: IPlanService;
  readonly onMade: (planId: string) => void;
}) {
  const [width, setWidth] = useState<number>(DEFAULT_ROOM_MM.width);
  const [depth, setDepth] = useState<number>(DEFAULT_ROOM_MM.depth);
  return (
    <div className="plan-new">
      <MmField name="room-width" label="Room width mm" value={width} onCommit={setWidth} />
      <MmField name="room-depth" label="Room depth mm" value={depth} onCommit={setDepth} />
      <button
        type="button"
        data-action="new-plan"
        onClick={() => {
          const target = camera.target();
          const id = plans.createPlan({
            name: lowestFreeName(PLAN_NOUN, plans.plans()),
            roomWidthMm: width,
            roomDepthMm: depth,
            ...roomOriginCentredOn(target.x, target.z, width, depth),
          });
          camera.viewPlan(id);
          onMade(id);
        }}
      >
        New plan here
      </button>
    </div>
  );
}

function latticeText(tables: ReadonlyArray<TableTop>, tableId: string): string {
  const top = tables.find((t) => t.id === tableId);
  if (!top) return "";
  return latticeStudsText(top.studs);
}

const HOLD_TO_FILL = "Hold a baseplate";
const DRAW_TO_FILL = "Draw a table first";

function fillTablesText(
  held: HeldItemView | null,
  plate: TableFillPlate | null,
  fillGridStuds: number,
  tables: number,
): string {
  if (held === null) {
    if (plate === null) return `Fill tables: ${HOLD_TO_FILL.toLowerCase()}`;
    if (tables === 0) return `Fill tables: ${DRAW_TO_FILL.toLowerCase()}`;
    const grid = fillGridStuds === OWN_SIZE_FILL_STUDS ? "" : ` (${fillGridText(fillGridStuds)})`;
    return `Fill tables with ${plate.label}${grid}`;
  }
  if (held.tables === "loading") return "Fill tables: loading…";
  if (tables === 0) return `Fill tables: ${DRAW_TO_FILL.toLowerCase()}`;
  return `Fill tables (${fillGridText(fillGridStuds)})`;
}

function fillTablesTitle(
  held: HeldItemView | null,
  plate: TableFillPlate | null,
  tables: number,
): string | undefined {
  if (held === null && plate === null) return HOLD_TO_FILL;
  if (tables === 0) return DRAW_TO_FILL;
  if (held !== null || plate === null) return undefined;
  return plate.onTable
    ? `Uses ${plate.label}, the baseplate these tables already use`
    : `Uses ${plate.label}`;
}

function FillTablesButton({
  editor,
  held,
  fillGridStuds,
  tables,
}: {
  readonly editor: IEditor;
  readonly held: HeldItemView | null;
  readonly fillGridStuds: number;
  readonly tables: number;
}) {
  const plate = held === null ? editor.tableFillPlate() : null;
  const ready = held === null ? plate !== null : held.tables === "ready";
  return (
    <button
      type="button"
      data-action="fill-tables"
      disabled={!ready || tables === 0}
      title={fillTablesTitle(held, plate, tables)}
      onClick={(event) => editor.fillTables(event.timeStamp)}
    >
      {fillTablesText(held, plate, fillGridStuds, tables)}
    </button>
  );
}

const FIT_TABLE_HINT = "Sizes this table round the models on it, on the 8-stud grid";
const FIT_TABLE_OFF =
  "Off: this table already fits the models standing mostly on it, none stands on it, or fitting it would run into a table, obstacle, aisle or wall beside it";

const TableRow = memo(function TableRow({
  planId,
  table,
  leftWallMm,
  backWallMm,
  type,
  studs,
  fittable,
  editor,
  plans,
  roster,
}: {
  readonly planId: string;
  readonly table: PlanTable;
  readonly leftWallMm: number;
  readonly backWallMm: number;
  readonly type: TableType | undefined;
  readonly studs: string;
  readonly fittable: boolean;
  readonly editor: IEditor;
  readonly plans: IPlanService;
  readonly roster: IContributorRoster;
}) {
  const headId = useId();
  return (
    <div
      className="plan-item"
      data-table={table.id}
      role="group"
      aria-labelledby={headId}
      tabIndex={-1}
    >
      <div className="plan-item-head">
        <strong id={headId} data-table-number={table.number}>
          {type && <span className="table-swatch" style={{ background: type.color }} />}
          {table.number} · {table.name}
        </strong>
        <button
          type="button"
          data-action="turn-table"
          title="Turn 90°"
          onClick={() =>
            editor.editTables(planId, (followed) =>
              plans.turnTable(followed.id, followed.item(table.id)),
            )
          }
        >
          Turn
        </button>
        <button
          type="button"
          onClick={() =>
            editor.editTables(planId, (followed) =>
              plans.removeTable(followed.id, followed.item(table.id)),
            )
          }
        >
          Remove
        </button>
      </div>
      <TableFields
        table={table}
        leftWallMm={leftWallMm}
        backWallMm={backWallMm}
        typed={type !== undefined}
        onChange={(patch) =>
          editor.editTables(planId, (followed) =>
            plans.updateTable(followed.id, followed.item(table.id), patch),
          )
        }
        onWallGap={(gapMm) =>
          editor.editTables(planId, (followed) =>
            plans.placeFromWalls(followed.id, followed.item(table.id), gapMm),
          )
        }
      />
      <OwnerField
        roster={roster}
        owner={table.owner ?? null}
        mixed={false}
        disabled={false}
        onChange={(owner) => plans.setTableOwner(planId, table.id, owner)}
      />
      <p className="plan-meta" data-table-studs={table.id}>
        {studs}
      </p>
      {table.typeId === undefined && (
        <button
          type="button"
          data-action="fit-table"
          title={fittable ? FIT_TABLE_HINT : FIT_TABLE_OFF}
          disabled={!fittable}
          onClick={() => plans.fitTable(planId, table.id)}
        >
          Fit to models
        </button>
      )}
    </div>
  );
});

const ADD_TABLE_HINT =
  "Adds one the size of the last, beside it in the room. Or draw tables on the plan (B).";
const ADD_TABLE_FLOOR_FULL =
  "No free spot on the room's floor for a table this size. Add a room, or draw tables on the plan (B).";
const PLACE_NEEDS_PLAN = "This world has no plan yet. Choose New plan here, then Place again.";

function TablesEditor({
  editor,
  drawing,
  held,
  fillGridStuds,
  plan,
  tops,
  plans,
  roster,
}: {
  readonly editor: IEditor;
  readonly drawing: boolean;
  readonly held: HeldItemView | null;
  readonly fillGridStuds: number;
  readonly plan: PlanRegion;
  readonly tops: ReadonlyArray<TableTop>;
  readonly plans: IPlanService;
  readonly roster: IContributorRoster;
}) {
  const [fullFootprint, setFullFootprint] = useState<PlanRegion["footprint"] | null>(null);
  useTableFitVersion(plans);
  const walls = mmRectFromWorld(plan, wallBounds(plan));
  const refused = fullFootprint === plan.footprint;
  const addTable = () =>
    editor.editTables(plan.id, (followed) => {
      const added = plans.addNextTable(followed.id);
      const now = plans.plans().find(({ id }) => id === followed.id);
      setFullFootprint(added === null ? (now?.footprint ?? null) : null);
    });
  return (
    <section className="plan-section">
      <h3>Tables</h3>
      <DrawTablesButton editor={editor} drawing={drawing} label="Draw tables" />
      <FillTablesButton
        editor={editor}
        held={held}
        fillGridStuds={fillGridStuds}
        tables={plan.footprint.tables.length}
      />
      <label className="plan-layout-toggle">
        <input
          type="checkbox"
          name="tables-take-layout"
          checked={plans.tablesTakeLayout()}
          onChange={(event) => plans.takeLayoutWithTables(event.target.checked)}
        />{" "}
        Dragging a table moves what stands on it
      </label>
      <PlanItems
        key={plan.id}
        list="tables"
        count={plan.footprint.tables.length}
        one="table"
        many="tables"
      >
        {() =>
          plan.footprint.tables.map((table) => (
            <TableRow
              key={table.id}
              planId={plan.id}
              table={table}
              leftWallMm={walls.x}
              backWallMm={walls.z}
              type={plans.tableTypes().find((t) => t.id === table.typeId)}
              studs={latticeText(tops, table.id)}
              fittable={table.typeId === undefined && plans.fittedTable(plan.id, table.id) !== null}
              editor={editor}
              plans={plans}
              roster={roster}
            />
          ))
        }
      </PlanItems>
      <button type="button" data-action="add-table" onClick={addTable}>
        Add table
      </button>
      <p className="plan-meta" data-add-table-hint aria-live="polite" data-refused={refused}>
        {refused ? ADD_TABLE_FLOOR_FULL : ADD_TABLE_HINT}
      </p>
      <TableJoints plan={plan} plans={plans} />
    </section>
  );
}

function jointText(low: number, high: number, butted: boolean): string {
  const tables = `Tables ${low} and ${high} are one top`;
  return butted ? tables : `${tables}, though they don't touch now`;
}

function TableJoints({ plan, plans }: { readonly plan: PlanRegion; readonly plans: IPlanService }) {
  const joints = plans.tableJoints(plan.id);
  if (joints.length === 0) return null;
  return (
    <div className="plan-joints" aria-label="Table joints">
      <h4>Joints between tables</h4>
      <p className="plan-meta">
        Butted tables are a seam unless they're one fixed top, like a shelf round a room&apos;s
        corner. Tick the joints that are one top.
      </p>
      <ul className="plan-joint-list">
        {joints.map(({ low, high, butted, oneTop }) => (
          <li key={`${low}-${high}`} data-joint={`${low}-${high}`} data-one-top={oneTop}>
            <label>
              <input
                type="checkbox"
                name={`joint-${low}-${high}`}
                checked={oneTop}
                onChange={(event) => plans.joinTables(plan.id, low, high, event.target.checked)}
              />{" "}
              {jointText(low, high, butted)}
            </label>
          </li>
        ))}
      </ul>
    </div>
  );
}

const TABLE_TYPE_FIELDS = [
  ["name", "Name", "text", ""],
  ["widthMm", "Width mm", "number", ""],
  ["depthMm", "Depth mm", "number", ""],
  ["heightMm", "Height mm", "number", String(DEFAULT_TABLE_HEIGHT_MM)],
  ["owned", "Owned", "number", "1"],
  ["color", "Colour", "color", "#b58b5a"],
] as const;

function issuesText(issues: ReadonlyArray<{ readonly path: string; readonly message: string }>) {
  return issues
    .map((issue) => {
      const key = issue.path.split(".").at(-1);
      const label = TABLE_TYPE_FIELDS.find(([field]) => field === key)?.[1] ?? "The library";
      return `${label} ${issue.message}`;
    })
    .join("; ");
}

function newTableType(form: HTMLFormElement): TableTypeInput {
  const data = new FormData(form);
  const text = (key: string): string => String(data.get(`new-table-type-${key}`) ?? "");
  const mm = (key: string): number => (text(key).trim() === "" ? Number.NaN : Number(text(key)));
  return {
    name: text("name"),
    widthMm: mm("widthMm"),
    depthMm: mm("depthMm"),
    heightMm: mm("heightMm"),
    owned: mm("owned"),
    color: text("color"),
  };
}

function placedText(type: TableType, placed: number | null): string {
  if (placed === null) return `${type.owned} owned`;
  return `${placed} placed / ${type.owned} owned`;
}

type ReportIssues = (issues: Parameters<typeof issuesText>[0]) => void;

function pressedWithoutPointer(click: MouseEvent): boolean {
  if (click.detail === 0) return true;
  if ("pointerType" in click && click.pointerType === "") return true;
  return "sourceCapabilities" in click && click.sourceCapabilities === null;
}

function focusPlaceOnRemoval(button: HTMLButtonElement | null): (() => void) | undefined {
  if (button === null) return undefined;
  return () => {
    if (document.activeElement !== button) return;
    button
      .closest(".plan-item")
      ?.querySelector<HTMLElement>('[data-action="place-table-type"]')
      ?.focus();
  };
}

function TableTypeRow({
  editor,
  plans,
  type,
  placed,
  armed,
  addNext,
  report,
  readOnly,
}: {
  readonly editor: IEditor;
  readonly plans: IPlanService;
  readonly type: TableType;
  readonly placed: number | null;
  readonly armed: boolean;
  readonly addNext: (typeId: number, turn?: TableTurn) => void;
  readonly report: ReportIssues;
  readonly readOnly: boolean;
}) {
  const [editing, setEditing] = useState(false);
  const form = useRef<HTMLDivElement>(null);
  const toggle = useRef<HTMLButtonElement>(null);
  useFocusFirstField(form, editing);
  const close = (revert: boolean): void => {
    if (revert) {
      const row = toggle.current?.closest(".plan-item");
      for (const [key, stored] of [
        ["name", type.name],
        ["color", type.color],
      ] as const) {
        const input = row?.querySelector<HTMLInputElement>(`input[name="${field(key)}"]`);
        if (input) input.value = stored;
      }
    }
    toggle.current?.focus();
    setEditing(false);
  };
  const field = (key: string): string => `table-type-${type.id}-${key}`;
  const update = (patch: Partial<TableTypeInput>): void =>
    report(plans.updateTableType(type.id, patch));
  return (
    <div
      className="plan-item"
      data-table-type={type.id}
      role="group"
      aria-label={type.name}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !editing) return;
        event.stopPropagation();
        close(true);
      }}
    >
      <div
        className={
          editing || armed
            ? "plan-item-head table-type-head wrapping"
            : "plan-item-head table-type-head"
        }
      >
        {editing ? (
          <>
            <input
              key={type.color}
              type="color"
              name={field("color")}
              aria-label="Table type colour"
              defaultValue={type.color}
              onBlur={(event) =>
                event.target.value !== type.color && update({ color: event.target.value })
              }
            />
            <CommitInput
              type="text"
              className="table-type-name"
              name={field("name")}
              ariaLabel="Table type name"
              value={type.name}
              parse={namedText}
              onCommit={(name) => update({ name })}
              onEscape={() => close(true)}
            />
          </>
        ) : (
          <strong>
            <span className="table-swatch" style={{ background: type.color }} />
            {type.name}
          </strong>
        )}
        <span
          className={placed !== null && placed > type.owned ? "plan-warnings" : "plan-meta"}
          data-placed={placed ?? 0}
        >
          {placedText(type, placed)}
        </span>
        <button
          type="button"
          data-action="place-table-type"
          aria-pressed={armed || undefined}
          onClick={(event) => {
            if (!armed && pressedWithoutPointer(event.nativeEvent)) addNext(type.id);
            else editor.armTableType(armed ? null : type.id);
          }}
        >
          {armed ? "Placing" : "Place"}
          {armed && <span className="key-hint"> (Esc)</span>}
        </button>
        <button
          ref={toggle}
          type="button"
          data-action="edit-table-type"
          aria-expanded={editing}
          onClick={() => (editing ? close(false) : setEditing(true))}
        >
          {editing ? "Done" : "Edit…"}
        </button>
      </div>
      {armed && placed !== null && (
        <button
          ref={focusPlaceOnRemoval}
          type="button"
          data-action="add-table-of-type"
          onClick={() => addNext(type.id, editor.snapshot().armedTable?.turn ?? 0)}
        >
          Add one to the plan
        </button>
      )}
      {readOnly && !editing && (
        <p className="plan-meta">
          {type.widthMm} × {type.depthMm} mm · {type.heightMm} mm high
        </p>
      )}
      {editing && (
        <div ref={form} className="table-type-edit">
          <div className="plan-grid">
            <MmField
              name={field("widthMm")}
              label="Width mm"
              value={type.widthMm}
              onCommit={(widthMm) => update({ widthMm })}
            />
            <MmField
              name={field("depthMm")}
              label="Depth mm"
              value={type.depthMm}
              onCommit={(depthMm) => update({ depthMm })}
            />
            <MmField
              name={field("heightMm")}
              label="Height mm"
              value={type.heightMm}
              onCommit={(heightMm) => update({ heightMm })}
            />
            <MmField
              name={field("owned")}
              label="Owned"
              value={type.owned}
              onCommit={(owned) => update({ owned })}
            />
          </div>
          <button type="button" onClick={() => plans.removeTableType(type.id)}>
            Remove
          </button>
        </div>
      )}
    </div>
  );
}

function NewTableType({
  report,
  add,
}: {
  readonly report: ReportIssues;
  readonly add: (input: TableTypeInput) => boolean;
}) {
  const [open, setOpen] = useState(false);
  const form = useRef<HTMLFormElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  useFocusFirstField(form, open);
  const close = (): void => {
    setOpen(false);
    report([]);
    requestAnimationFrame(() => opener.current?.focus());
  };
  return (
    <>
      {!open && (
        <button
          ref={opener}
          type="button"
          data-action="new-table-type"
          onClick={() => setOpen(true)}
        >
          New table type…
        </button>
      )}
      {open && (
        <form
          ref={form}
          className="table-type-new"
          aria-label="New table type"
          onKeyDown={(event) => {
            if (event.key !== "Escape") return;
            event.stopPropagation();
            close();
          }}
          onSubmit={(event) => {
            event.preventDefault();
            if (add(newTableType(event.currentTarget))) close();
          }}
        >
          {TABLE_TYPE_FIELDS.map(([key, label, type, initial]) => (
            <label className="mm-field" key={key}>
              <span>{label}</span>
              <input type={type} name={`new-table-type-${key}`} defaultValue={initial} />
            </label>
          ))}
          <div className="table-type-actions">
            <button type="button" onClick={close}>
              Cancel
            </button>
            <button type="submit" className="button-primary" data-action="add-table-type">
              Add table type
            </button>
          </div>
        </form>
      )}
    </>
  );
}

function TableLibrary({
  editor,
  plans,
  planId,
  armedType,
  readOnly,
}: {
  readonly editor: IEditor;
  readonly plans: IPlanService;
  readonly planId: string | null;
  readonly armedType: number | null;
  readonly readOnly: boolean;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [fullFootprint, setFullFootprint] = useState<PlanRegion["footprint"] | null>(null);
  const report: ReportIssues = (issues) =>
    setProblem(issues.length === 0 ? null : issuesText(issues));
  const region = plans.plans().find((plan) => plan.id === planId);
  const addNext = (typeId: number, turn?: TableTurn): void => {
    setProblem(region ? null : PLACE_NEEDS_PLAN);
    if (!region) {
      setFullFootprint(null);
      return;
    }
    editor.editTables(region.id, (followed) => {
      const added = plans.addNextTable(followed.id, typeId, turn);
      const now = plans.plans().find(({ id }) => id === followed.id);
      setFullFootprint(added === null ? (now?.footprint ?? null) : null);
    });
  };
  const full = region !== undefined && region.footprint === fullFootprint;
  const told = problem ?? (full ? ADD_TABLE_FLOOR_FULL : null);
  const counts = region ? placedTableCounts(region) : null;
  return (
    <section
      className="plan-section"
      aria-label="Table library"
      onChange={() => {
        setProblem(null);
        setFullFootprint(null);
      }}
    >
      <h3>Table library</h3>
      {plans.tableTypes().map((type) => (
        <TableTypeRow
          key={type.id}
          editor={editor}
          plans={plans}
          type={type}
          placed={counts ? (counts.get(type.id) ?? 0) : null}
          armed={armedType === type.id}
          addNext={addNext}
          report={report}
          readOnly={readOnly}
        />
      ))}
      <NewTableType
        report={report}
        add={(input) => {
          const added = plans.addTableType(input);
          report(added.ok ? [] : added.issues);
          return added.ok;
        }}
      />
      {told && (
        <p className="plan-errors" role="alert">
          {told}
        </p>
      )}
    </section>
  );
}

function Choice<T extends string>({
  name,
  label,
  value,
  options,
  onChange,
}: {
  readonly name: string;
  readonly label: string;
  readonly value: T;
  readonly options: ReadonlyArray<T>;
  readonly onChange: (value: T) => void;
}) {
  return (
    <label className="mm-field">
      <span>{label}</span>
      <select
        name={name}
        value={value}
        onChange={(event) => {
          const picked = options.find((option) => option === event.target.value);
          if (picked !== undefined) onChange(picked);
        }}
      >
        {options.map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    </label>
  );
}

interface VenueChoice<L extends VenueList, T extends string> {
  readonly label: string;
  readonly options: ReadonlyArray<T>;
  readonly of: (item: VenueItems[L]) => T;
  readonly patch: (value: T) => Partial<VenueInput<L>>;
}

function VenueSection<L extends VenueList, T extends string>({
  plan,
  plans,
  list,
  items,
  title,
  noun,
  nouns,
  newItem,
  choice,
  action,
}: {
  readonly plan: PlanRegion;
  readonly plans: IPlanService;
  readonly list: L;
  readonly items: ReadonlyArray<VenueItems[L]>;
  readonly title: string;
  readonly noun: string;
  readonly nouns: string;
  readonly newItem?: (name: string) => VenueInput<L>;
  readonly choice?: VenueChoice<L, T>;
  readonly action?: ReactNode;
}) {
  const ids = useId();
  return (
    <section className="plan-section" aria-label={title}>
      <h3>{title}</h3>
      <PlanItems
        key={plan.id}
        list={list}
        count={items.length}
        one={noun.toLowerCase()}
        many={nouns}
      >
        {items.map((item) => (
          <div
            className="plan-item"
            key={item.id}
            data-venue={list}
            data-venue-item={item.id}
            role="group"
            aria-labelledby={`${ids}-${item.id}`}
            tabIndex={-1}
          >
            <div className="plan-item-head">
              <strong id={`${ids}-${item.id}`}>{item.name}</strong>
              <button type="button" onClick={() => plans.removeVenueItem(plan.id, list, item.id)}>
                Remove
              </button>
            </div>
            <div className="plan-grid">
              {choice && (
                <Choice
                  name={`${item.id}-${choice.label.toLowerCase()}`}
                  label={choice.label}
                  value={choice.of(item)}
                  options={choice.options}
                  onChange={(value) =>
                    plans.updateVenueItem(plan.id, list, item.id, choice.patch(value))
                  }
                />
              )}
              <RectFields
                prefix={item.id}
                rect={item.rect}
                onChange={(rect) =>
                  plans.updateVenueItem<VenueList>(plan.id, list, item.id, { rect })
                }
              />
            </div>
          </div>
        ))}
      </PlanItems>
      {action}{" "}
      {newItem && (
        <button
          type="button"
          data-action={`add-${list}`}
          onClick={() => plans.addVenueItem(plan.id, list, newItem(lowestFreeName(noun, items)))}
        >
          Add {noun.toLowerCase()}
        </button>
      )}
    </section>
  );
}

function floorArea({ width, depth }: MmRect): number {
  return width * depth;
}

function newAisleRect({ rooms, roomWidthMm, roomDepthMm }: PlanRegion["footprint"]): MmRect {
  const [first, ...rest] = rooms.map(({ rect }) => rect);
  const hall = first
    ? rest.reduce((largest, rect) => (floorArea(rect) > floorArea(largest) ? rect : largest), first)
    : { x: 0, z: 0, width: roomWidthMm, depth: roomDepthMm };
  const depth = Math.min(hall.depth, DEFAULT_AISLE_DEPTH_MM);
  return { x: hall.x, z: hall.z + hall.depth - depth, width: hall.width, depth };
}

function VenueEditors({
  plan,
  plans,
  editor,
  drawingAisles,
}: {
  readonly plan: PlanRegion;
  readonly plans: IPlanService;
  readonly editor: IEditor;
  readonly drawingAisles: boolean;
}) {
  const { rooms, obstacles, aisles, roomWidthMm, roomDepthMm } = plan.footprint;
  return (
    <>
      <VenueSection
        plan={plan}
        plans={plans}
        list="rooms"
        items={rooms}
        title="Rooms"
        noun="Room"
        nouns="rooms"
        newItem={(name) => ({
          name,
          rect:
            rooms.length === 0
              ? { x: 0, z: 0, width: roomWidthMm, depth: roomDepthMm }
              : {
                  ...DEFAULT_ROOM_MM,
                  x: Math.max(...rooms.map(({ rect }) => rect.x + rect.width)),
                  z: 0,
                },
        })}
      />
      <VenueSection
        plan={plan}
        plans={plans}
        list="obstacles"
        items={obstacles}
        title="Obstacles"
        noun="Obstacle"
        nouns="obstacles"
        newItem={(name) => ({
          name,
          rect: freeFloorSpot(plan, DEFAULT_OBSTACLE) ?? DEFAULT_OBSTACLE,
          kind: UNSTATED_OBSTACLE_KIND,
        })}
        choice={{
          label: "Kind",
          options: OBSTACLE_KINDS,
          of: (obstacle) => obstacle.kind,
          patch: (kind) => ({ kind }),
        }}
      />
      <VenueSection
        plan={plan}
        plans={plans}
        list="aisles"
        items={aisles}
        title="Aisles"
        noun="Aisle"
        nouns="aisles"
        newItem={(name): VenueInput<"aisles"> => ({
          name,
          rect: newAisleRect(plan.footprint),
          side: "crew",
        })}
        action={
          <button
            type="button"
            data-action="draw-aisles"
            aria-pressed={drawingAisles}
            onClick={() => editor.armAisles(!drawingAisles)}
          >
            {drawingAisles ? "Done drawing aisles" : "Draw aisles"}
          </button>
        }
        choice={{
          label: "Side",
          options: AISLE_SIDES,
          of: (aisle) => aisle.side,
          patch: (side) => ({ side }),
        }}
      />
    </>
  );
}

const END_MARK_ACTIONS: ReadonlyArray<readonly [EndMark, string]> = [
  ["continues", "Continues to the next module"],
  ["dead-end", "Dead end by design"],
];

function endMarkAction(kind: EndMark): string {
  return END_MARK_ACTIONS.find(([mark]) => mark === kind)?.[1] ?? kind;
}

type MarkEnd = (issue: PlanIssue, kind: EndMark) => void;
type MarkLoop = (issue: PlanIssue, isolated: boolean) => void;

const MARK_LOOP_ISOLATED = "Mark as isolated (insulated section or auto-reverser)";

type PlanItem = NonNullable<PlanIssue["item"]>;

function itemSelector({ list, id }: PlanItem): string {
  const escaped = CSS.escape(id);
  return list === "tables"
    ? `[data-table="${escaped}"]`
    : `[data-venue="${list}"][data-venue-item="${escaped}"]`;
}

function focusItem(from: HTMLElement, planId: string, item: PlanItem): void {
  const page = from.ownerDocument;
  let frames = 0;
  const attempt = (): void => {
    const panel = page.querySelector<HTMLDetailsElement>(
      `details.plan-panel[data-active-plan="${CSS.escape(planId)}"]`,
    );
    const shown = panel !== null && panel.closest("[hidden]") === null;
    if (shown) {
      if (!panel.open) panel.open = true;
      const list = panel.querySelector<HTMLDetailsElement>(
        `details.plan-items[data-list="${item.list}"]`,
      );
      if (list && !list.open) list.open = true;
      const target = panel.querySelector<HTMLElement>(itemSelector(item));
      target?.focus();
      if (target && page.activeElement === target) return;
    }
    if (frames++ < ITEM_OPENING_FRAMES) requestAnimationFrame(attempt);
  };
  attempt();
}

export type ShowPlacements = (placements: PlanIssue["placements"]) => void;
type ShowItem = (from: HTMLElement, item: PlanItem) => void;
type IssueGroup = NonNullable<PlanIssue["group"]>;

type IssueEntry =
  | { readonly kind: "single"; readonly issue: PlanIssue }
  | { readonly kind: "group"; readonly group: IssueGroup; readonly issues: PlanIssue[] };

const OFF_THE_TABLES: IssueGroup = {
  id: "off-the-tables",
  label: "Entirely off the tables",
  order: 0,
};

function issueEntries(issues: ReadonlyArray<PlanIssue>): ReadonlyArray<IssueEntry> {
  const singles: IssueEntry[] = [];
  const groups = new Map<string, { readonly group: IssueGroup; readonly issues: PlanIssue[] }>();
  const severalOffTheTables = issues.filter((issue) => issue.entirelyOffTables).length > 1;
  for (const issue of issues) {
    const group =
      issue.group ?? (severalOffTheTables && issue.entirelyOffTables ? OFF_THE_TABLES : undefined);
    if (group === undefined) {
      singles.push({ kind: "single", issue });
      continue;
    }
    const members = groups.get(group.id);
    if (members) members.issues.push(issue);
    else groups.set(group.id, { group, issues: [issue] });
  }
  const grouped = [...groups.values()]
    .toSorted((a, b) => a.group.order - b.group.order)
    .map(({ group, issues: members }): IssueEntry => ({ kind: "group", group, issues: members }));
  return [...singles, ...grouped];
}

function placementsText(count: number): string {
  return `${count} ${count === 1 ? "placement" : "placements"}`;
}

const SEVERITY_WORDS: Readonly<Record<IssueSeverity, string>> = {
  error: "Error",
  warning: "Warning",
};

function SeverityMark({ severity }: { readonly severity: IssueSeverity }) {
  switch (severity) {
    case "error":
      return (
        <svg className="plan-severity-mark" viewBox="0 0 16 16" aria-hidden="true">
          <circle cx="8" cy="8" r="7" />
          <path d="M5.5 5.5l5 5m0-5l-5 5" />
        </svg>
      );
    case "warning":
      return (
        <svg className="plan-severity-mark" viewBox="0 0 16 16" aria-hidden="true">
          <path d="M8 1 15.5 14.5H.5z" />
          <path d="M8 6v4.5m0 1.75v.5" />
        </svg>
      );
    default: {
      const unhandled: never = severity;
      throw new Error(`unhandled issue severity ${String(unhandled)}`);
    }
  }
}

function SeverityTag({ severity }: { readonly severity: IssueSeverity }) {
  return (
    <span className="plan-severity" data-severity={severity}>
      <SeverityMark severity={severity} />
      {SEVERITY_WORDS[severity]}
    </span>
  );
}

function worstSeverity(issues: ReadonlyArray<PlanIssue>): IssueSeverity {
  return issues.some((issue) => issue.severity === "error") ? "error" : "warning";
}

export const MarksLocked = createContext(false);

function MarkButton({
  action,
  onMark,
  children,
}: {
  readonly action: string;
  readonly onMark: () => void;
  readonly children: ReactNode;
}) {
  return (
    <button type="button" data-action={action} disabled={useContext(MarksLocked)} onClick={onMark}>
      {children}
    </button>
  );
}

function LoopActions({
  issue,
  onMarkLoop,
}: {
  readonly issue: PlanIssue;
  readonly onMarkLoop: MarkLoop;
}) {
  const isolated = issue.loop?.isolated === true;
  return (
    <span className="plan-end-actions">
      {isolated && <span className="plan-note">Marked as isolated</span>}
      <MarkButton
        action={isolated ? "unmark-loop" : "mark-loop-isolated"}
        onMark={() => onMarkLoop(issue, !isolated)}
      >
        {isolated ? "Unmark" : MARK_LOOP_ISOLATED}
      </MarkButton>
    </span>
  );
}

function IssueRow({
  issue,
  selected,
  currentRow,
  onShow,
  onShowItem,
  onMarkEnd,
  onMarkLoop,
}: {
  readonly issue: PlanIssue;
  readonly selected: ReadonlySet<string>;
  readonly currentRow: RefObject<HTMLButtonElement | null>;
  readonly onShow: ShowPlacements;
  readonly onShowItem?: ShowItem | undefined;
  readonly onMarkEnd?: MarkEnd | undefined;
  readonly onMarkLoop?: MarkLoop | undefined;
}) {
  const { item } = issue;
  const current = coversExactly(selected, issue.placements);
  const text = (
    <>
      <SeverityTag severity={issue.severity} /> {issue.message}
    </>
  );
  return (
    <li data-rule={issue.rule} data-severity={issue.severity}>
      {issue.placements.length > 0 ? (
        <button
          type="button"
          className="plan-issue"
          title="Select and frame"
          aria-current={current ? "true" : undefined}
          ref={current ? currentRow : undefined}
          onClick={() => onShow(issue.placements)}
        >
          {text}
        </button>
      ) : item === undefined ? (
        <span className="plan-issue">{text}</span>
      ) : (
        <button
          type="button"
          className="plan-issue"
          onClick={(event) => {
            onShowItem?.(event.currentTarget, item);
          }}
        >
          {text}
        </button>
      )}
      {issue.end && onMarkEnd && (
        <span className="plan-end-actions">
          {END_MARK_ACTIONS.map(([kind, label]) => (
            <MarkButton
              key={kind}
              action={`mark-end-${kind}`}
              onMark={() => onMarkEnd(issue, kind)}
            >
              {label}
            </MarkButton>
          ))}
        </span>
      )}
      {issue.loop && onMarkLoop && <LoopActions issue={issue} onMarkLoop={onMarkLoop} />}
    </li>
  );
}

function IssueGroupRow({
  group,
  issues,
  selected,
  currentRow,
  onShow,
  onShowItem,
}: {
  readonly group: IssueGroup;
  readonly issues: ReadonlyArray<PlanIssue>;
  readonly selected: ReadonlySet<string>;
  readonly currentRow: RefObject<HTMLButtonElement | null>;
  readonly onShow: ShowPlacements;
  readonly onShowItem: ShowItem | undefined;
}) {
  const [open, setOpen] = useState(false);
  const [first] = issues;
  const all = issues.flatMap((issue) => issue.placements);
  const current = coversExactly(selected, all);
  const severity = worstSeverity(issues);
  return (
    <li
      data-rule={first?.rule}
      data-severity={severity}
      data-issue-group={group.label}
      data-issue-group-count={issues.length}
    >
      <details onToggle={(event) => setOpen(event.currentTarget.open)}>
        <summary>
          <SeverityTag severity={severity} /> {group.label} · {placementsText(issues.length)}
        </summary>
        {open && (
          <>
            <button
              type="button"
              className="plan-issue"
              aria-current={current ? "true" : undefined}
              ref={current ? currentRow : undefined}
              onClick={() => onShow(all)}
            >
              Select and frame all {issues.length}
            </button>
            <ul className="plan-issues">
              {issues.map((issue, i) => (
                <IssueRow
                  key={i}
                  issue={issue}
                  selected={selected}
                  currentRow={currentRow}
                  onShow={onShow}
                  onShowItem={onShowItem}
                />
              ))}
            </ul>
          </>
        )}
      </details>
    </li>
  );
}

function coversExactly(selected: ReadonlySet<string>, placements: ReadonlyArray<PlacementKey>) {
  return (
    placements.length > 0 &&
    placements.length === selected.size &&
    placements.every((key) => selected.has(placementKeyText(key)))
  );
}

export function IssueRows({
  issues,
  selection,
  currentRow,
  onShow,
  onShowItem,
  onMarkEnd,
  onMarkLoop,
}: {
  readonly issues: ReadonlyArray<PlanIssue>;
  readonly selection: ReadonlyArray<PlacementKey>;
  readonly currentRow: RefObject<HTMLButtonElement | null>;
  readonly onShow: ShowPlacements;
  readonly onShowItem?: ShowItem | undefined;
  readonly onMarkEnd?: MarkEnd;
  readonly onMarkLoop?: MarkLoop;
}) {
  if (issues.length === 0) return null;
  const selected = new Set(selection.map(placementKeyText));
  return (
    <ul className="plan-issues">
      {issueEntries(issues).map((entry, i) =>
        entry.kind === "single" ? (
          <IssueRow
            key={i}
            issue={entry.issue}
            selected={selected}
            currentRow={currentRow}
            onShow={onShow}
            onShowItem={onShowItem}
            onMarkEnd={onMarkEnd}
            onMarkLoop={onMarkLoop}
          />
        ) : (
          <IssueGroupRow
            key={i}
            group={entry.group}
            issues={entry.issues}
            selected={selected}
            currentRow={currentRow}
            onShow={onShow}
            onShowItem={onShowItem}
          />
        ),
      )}
    </ul>
  );
}

const TABLES_OWNED: CheckWords = { passing: "Tables owned", failing: "Tables to get" };

function tablesOwnedState(plans: IPlanService, region: PlanRegion): "none" | "owned" | "short" {
  const types = plans.tableTypes();
  if (tableNeeds(region, types).types.length === 0) return "none";
  return shortTableTypes(region, types).length > 0 ? "short" : "owned";
}

function TablesOwned({ plans, planId }: { readonly plans: IPlanService; readonly planId: string }) {
  const region = plans.plans().find((plan) => plan.id === planId);
  if (!region) return null;
  const types = plans.tableTypes();
  if (tableNeeds(region, types).types.length === 0) return null;
  const short = shortTableTypes(region, types);
  const counts = { errors: 0, warnings: short.length };
  return (
    <li data-check="tablesOwned" data-check-errors={0} data-check-warnings={short.length}>
      <span className={tallyClass(counts)}>{issueTallyText(counts)}</span>{" "}
      {checkWords(TABLES_OWNED, short.length)}
      {short.length > 0 && (
        <ul className="plan-issues">
          {short.map((need) => (
            <li key={need.typeId} data-rule="tablesOwned" data-severity="warning">
              <span className="plan-issue">
                <SeverityTag severity="warning" /> {tableShortText(need)}
              </span>
            </li>
          ))}
        </ul>
      )}
    </li>
  );
}

function StaleLoops({ plan, plans }: { readonly plan: PlanRegion; readonly plans: IPlanService }) {
  const stale = plans.isolatedLoops(plan.id).filter((loop) => loop.stale);
  if (stale.length === 0) return null;
  return (
    <ul className="plan-marked-list">
      {stale.map((loop) => (
        <li key={loopKey(loop.pieces)} data-stale-loop={loop.pieces.length}>
          <span>
            A loop of {counted(loop.pieces.length, "placement", "placements")} marked as isolated:
            no reversing loop is made of those placements now, so the mark doesn&apos;t apply
          </span>
          <span className="plan-end-actions">
            <MarkButton
              action="unmark-loop"
              onMark={() => plans.markLoopIsolated(plan.id, loop.pieces, false)}
            >
              Unmark
            </MarkButton>
          </span>
        </li>
      ))}
    </ul>
  );
}

function MarkedEnds({ plan, plans }: { readonly plan: PlanRegion; readonly plans: IPlanService }) {
  const marks = plans.markedEnds(plan.id);
  if (marks.length === 0) return null;
  const { continues, deadEnds } = plans.markedEndCounts(plan.id);
  return (
    <div className="plan-marked-ends">
      <p className="plan-note" data-ends-continue={continues} data-dead-ends={deadEnds}>
        {counted(continues, "end continues", "ends continue")} to the next module ·{" "}
        {counted(deadEnds, "dead end", "dead ends")} by design
      </p>
      <ul className="plan-marked-list">
        {marks.map((mark) => (
          <MarkedEndRow key={`${mark.x}:${mark.z}`} plan={plan} plans={plans} mark={mark} />
        ))}
      </ul>
    </div>
  );
}

function MarkedEndRow({
  plan,
  plans,
  mark,
}: {
  readonly plan: PlanRegion;
  readonly plans: IPlanService;
  readonly mark: MarkedEndView;
}) {
  const other: EndMark = mark.kind === "continues" ? "dead-end" : "continues";
  const what = mark.kind === "continues" ? "Continues to the next module" : "Dead end by design";
  return (
    <li data-marked-end={mark.kind} data-stale={mark.stale}>
      <span>
        {what} {plans.location(mark.x, mark.z, plan.id)}
        {mark.stale ? ": no open track end is there now, so the mark doesn't apply" : ""}
      </span>
      <span className="plan-end-actions">
        <MarkButton action={`mark-end-${other}`} onMark={() => plans.markEnd(plan.id, mark, other)}>
          {endMarkAction(other)}
        </MarkButton>
        <MarkButton action="unmark-end" onMark={() => plans.markEnd(plan.id, mark, null)}>
          Unmark
        </MarkButton>
      </span>
    </li>
  );
}

function OneTopNote({ plan, plans }: { readonly plan: PlanRegion; readonly plans: IPlanService }) {
  const oneTop = plans.tableJoints(plan.id).filter((joint) => joint.butted && joint.oneTop).length;
  if (oneTop === 0) return null;
  return (
    <p className="plan-note" data-one-top-joints={oneTop}>
      {oneTop === 1 ? "1 joint between tables is" : `${oneTop} joints between tables are`} one top,
      so not a seam
    </p>
  );
}

function useFocusKeptOnCurrentRow(
  section: RefObject<HTMLElement | null>,
  currentRow: RefObject<HTMLButtonElement | null>,
): () => void {
  const holding = useRef(false);
  useEffect(() => {
    const letGo = (event: Event): void => {
      if (!(event.target instanceof Node) || !section.current?.contains(event.target)) {
        holding.current = false;
      }
    };
    document.addEventListener("pointerdown", letGo, true);
    document.addEventListener("focusin", letGo, true);
    return () => {
      document.removeEventListener("pointerdown", letGo, true);
      document.removeEventListener("focusin", letGo, true);
    };
  }, [section]);
  useLayoutEffect(() => {
    const row = currentRow.current;
    if (!holding.current || row === null) return;
    const focused = document.activeElement;
    const strayed =
      focused === null ||
      focused === document.body ||
      (focused !== row &&
        focused.classList.contains("plan-issue") &&
        section.current?.contains(focused));
    if (strayed) row.focus();
  });
  return () => {
    holding.current = true;
  };
}

function SeamsMet({ tally }: { readonly tally: SeamTally }) {
  if (tally.joined + tally.butted === 0) return null;
  return (
    <p
      className="plan-note plan-seams"
      data-seams-joined={tally.joined}
      data-seams-butted={tally.butted}
    >
      Seams: {tally.joined} joined · {tally.butted} butted
    </p>
  );
}

const NO_TALLY: IssueTally = { errors: 0, warnings: 0 };

function coverageTally(coverage: RuleCoverage): IssueTally {
  return coverage.kind === "failing" ? coverage.tally : NO_TALLY;
}

function coverageStatus(coverage: RuleCoverage): string {
  switch (coverage.kind) {
    case "failing":
      return issueTallyText(coverage.tally);
    case "ok":
      return "ok";
    case "partly":
      return "partly checked";
    case "notChecked":
      return "not checked";
    case "nothingToCheck":
      return "nothing to check";
    default: {
      const exhaustive: never = coverage;
      throw new Error(`unhandled coverage ${String(exhaustive)}`);
    }
  }
}

function coverageClass(coverage: RuleCoverage): string {
  switch (coverage.kind) {
    case "failing":
      return tallyClass(coverage.tally);
    case "ok":
      return "plan-ok";
    case "partly":
    case "notChecked":
      return "plan-unchecked";
    case "nothingToCheck":
      return "plan-idle";
    default: {
      const exhaustive: never = coverage;
      throw new Error(`unhandled coverage ${String(exhaustive)}`);
    }
  }
}

function coverageNote(coverage: RuleCoverage): string | null {
  switch (coverage.kind) {
    case "partly":
      return `${coverage.notChecked.text} ${coverage.why}`;
    case "notChecked":
      return coverage.notChecked === null
        ? coverage.why
        : `${coverage.notChecked.text}: ${coverage.why}`;
    case "failing":
    case "ok":
    case "nothingToCheck":
      return null;
    default: {
      const exhaustive: never = coverage;
      throw new Error(`unhandled coverage ${String(exhaustive)}`);
    }
  }
}

function RuleRow({
  row,
  seams,
  plan,
  plans,
  selection,
  currentRow,
  onShow,
  onShowItem,
  onMarkEnd,
  onMarkLoop,
}: {
  readonly row: PlanRuleRow;
  readonly seams: SeamTally;
  readonly plan: PlanRegion;
  readonly plans: IPlanService;
  readonly selection: ReadonlyArray<PlacementKey>;
  readonly currentRow: RefObject<HTMLButtonElement | null>;
  readonly onShow: ShowPlacements;
  readonly onShowItem: ShowItem;
  readonly onMarkEnd: MarkEnd;
  readonly onMarkLoop: MarkLoop;
}) {
  const { coverage } = row;
  const counts = coverageTally(coverage);
  const note = coverageNote(coverage);
  return (
    <li
      data-check={row.rule}
      data-coverage={coverage.kind}
      data-check-errors={counts.errors}
      data-check-warnings={counts.warnings}
    >
      <span className={coverageClass(coverage)}>{coverageStatus(coverage)}</span>{" "}
      {row.issues.length === 0 ? row.label : row.failingLabel}
      {note !== null && <p className="plan-note plan-coverage-note">{note}</p>}
      {row.rule === "clearance" && (
        <BridgeHeadroom view={plans.headroom(plan.id)} onShow={onShow} />
      )}
      {row.rule === "seam" && <SeamsMet tally={seams} />}
      {row.rule === "seam" && <OneTopNote plan={plan} plans={plans} />}
      {row.rule === "trackOpenEnd" && <MarkedEnds plan={plan} plans={plans} />}
      {row.rule === "trackReversing" && <StaleLoops plan={plan} plans={plans} />}
      <IssueRows
        issues={row.issues}
        selection={selection}
        currentRow={currentRow}
        onShow={onShow}
        onShowItem={onShowItem}
        {...(row.rule === "trackOpenEnd" ? { onMarkEnd } : {})}
        {...(row.rule === "trackReversing" ? { onMarkLoop } : {})}
      />
    </li>
  );
}

const NOT_MADE_STATUS: Record<NotMadeReach, { readonly className: string; readonly text: string }> =
  {
    applies: { className: "plan-unchecked", text: "not checked" },
    nothingToCheck: { className: "plan-idle", text: "nothing to check" },
    notKnownYet: { className: "plan-idle", text: "not checked" },
  };

function NotMadeChecks({
  rows,
  open,
}: {
  readonly rows: ReadonlyArray<NotMadeRow>;
  readonly open: boolean;
}) {
  if (rows.length === 0) return null;
  return (
    <details className="plan-not-made" open={open} data-not-made={rows.length}>
      <summary>{notMadeSummary(rows)}</summary>
      <ul>
        {rows.map((row) => {
          const reach = notMadeReach(row);
          const { className, text } = NOT_MADE_STATUS[reach];
          return (
            <li key={row.id} data-not-made-check={row.id} data-applies={reach === "applies"}>
              <details className="plan-not-made-check">
                <summary>
                  <span className={className}>{text}</span> {row.label}
                  {reach === "applies" && row.scope !== null && (
                    <span className="plan-idle"> · {row.scope.text}</span>
                  )}
                </summary>
                <p className="plan-note plan-coverage-note">{row.detail}</p>
              </details>
            </li>
          );
        })}
      </ul>
    </details>
  );
}

function quiet(coverage: RuleCoverage): boolean {
  return coverage.kind === "ok" || coverage.kind === "nothingToCheck";
}

function holdsMarks(row: PlanRuleRow, plan: PlanRegion, plans: IPlanService): boolean {
  if (row.rule === "clearance") return plans.headroom(plan.id) !== null;
  if (row.rule === "trackOpenEnd") return plans.markedEnds(plan.id).length > 0;
  if (row.rule === "trackReversing") {
    return plans.isolatedLoops(plan.id).some((loop) => loop.stale);
  }
  return false;
}

function quietText(passed: number, idle: number): string {
  const passes = `${counted(passed, "check", "checks")} ${passed === 1 ? "passes" : "pass"}`;
  if (idle === 0) return passes;
  const idles = `${idle === 1 ? "has" : "have"} nothing to check`;
  if (passed === 0) return `${counted(idle, "check", "checks")} ${idles}`;
  return `${passes} · ${idle} ${idles}`;
}

function QuietChecks({
  passed,
  idle,
  noted,
  children,
}: {
  readonly passed: number;
  readonly idle: number;
  readonly noted: boolean;
  readonly children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  if (passed + idle === 0 && !noted) return null;
  return (
    <details
      className="plan-quiet"
      data-passed={passed}
      data-idle={idle}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>{passed + idle > 0 ? quietText(passed, idle) : "Plan notes"}</summary>
      <ul className="plan-checks plan-checks-quiet">{children}</ul>
    </details>
  );
}

export function PlanChecks({
  camera,
  editor,
  plans,
  plan,
  onShowPlan,
}: {
  readonly camera: IEditorCamera;
  readonly editor: IEditor;
  readonly plans: IPlanService;
  readonly plan: PlanRegion;
  readonly onShowPlan: (planId: string) => void;
}) {
  const planId = plan.id;
  const showItem: ShowItem = (from, item) => {
    onShowPlan(planId);
    focusItem(from, planId, item);
  };
  const coverage = plans.displayedCoverage(planId);
  const { verdict } = coverage;
  const unmeasured = plans.unmeasuredCount(planId);
  const customParts = plans.customParts(planId);
  const seams = plans.seamTally(planId);
  const reason = planVerdictReason(verdict);
  const announced = useSettledText(
    `${plan.name} rules: ${planVerdictText(verdict)}`,
    VERDICT_HOLD_MS,
    planId,
  );
  const realSets = realSetsText(plans.realSets(planId));
  const selected = editor.selectedPlacements();
  const section = useRef<HTMLElement>(null);
  const currentRow = useRef<HTMLButtonElement>(null);
  const hold = useFocusKeptOnCurrentRow(section, currentRow);
  const revealCanvas = useCanvasReveal();
  const show: ShowPlacements = (placements) => {
    hold();
    editor.selectPlacements(placements);
    const box = editor.placementsBox(placements);
    if (box) camera.focus(boxInContext(box));
    revealCanvas();
  };
  const markEnd: MarkEnd = (issue, kind) => {
    if (issue.end) plans.markEnd(planId, issue.end, kind);
  };
  const markLoop: MarkLoop = (issue, isolated) => {
    if (issue.loop) plans.markLoopIsolated(planId, issue.loop.pieces, isolated);
  };
  const folds = (row: PlanRuleRow): boolean =>
    quiet(row.coverage) && row.issues.length === 0 && !holdsMarks(row, plan, plans);
  const folded = coverage.rules.filter(folds);
  const listed = coverage.rules.filter((row) => !folds(row));
  const tablesOwned = tablesOwnedState(plans, plan);
  const passed = folded.filter((row) => row.coverage.kind === "ok").length;
  const idle = folded.length - passed;
  const ruleRow = (row: PlanRuleRow) => (
    <RuleRow
      key={row.rule}
      row={row}
      seams={seams}
      plan={plan}
      plans={plans}
      onMarkEnd={markEnd}
      onMarkLoop={markLoop}
      onShowItem={showItem}
      selection={selected}
      currentRow={currentRow}
      onShow={show}
    />
  );
  return (
    <section className="plan-section" aria-label={`${plan.name} checks`} ref={section}>
      <p className="visually-hidden" role="status" aria-atomic="true">
        {announced}
      </p>
      {reason !== null && <p className="plan-note plan-verdict-reason">{reason}</p>}
      {verdict.kind === "waiting" && <NotMadeChecks rows={coverage.notMade} open={true} />}
      <IssueRows
        issues={coverage.unchecked}
        selection={selected}
        currentRow={currentRow}
        onShow={show}
        onShowItem={showItem}
      />
      <ul className="plan-checks">
        {listed.map(ruleRow)}
        {tablesOwned === "short" && <TablesOwned plans={plans} planId={planId} />}
      </ul>
      <QuietChecks
        passed={passed + (tablesOwned === "owned" ? 1 : 0)}
        idle={idle}
        noted={customParts > 0 || realSets !== null}
      >
        {folded.map(ruleRow)}
        {tablesOwned === "owned" && <TablesOwned plans={plans} planId={planId} />}
        {customParts > 0 && (
          <li className="plan-note" data-custom-parts={customParts}>
            {customParts} custom {customParts === 1 ? "part" : "parts"}, not buyable
          </li>
        )}
        {realSets !== null && (
          <li className="plan-note" data-real-sets={plans.realSets(planId).length}>
            {REAL_SET_TITLE}: {realSets}
          </li>
        )}
      </QuietChecks>
      {unmeasured > 0 && (
        <p className="plan-errors" data-unmeasured={unmeasured}>
          {counted(unmeasured, "placement", "placements")} not measured yet
        </p>
      )}
      {verdict.kind !== "waiting" && <NotMadeChecks rows={coverage.notMade} open={false} />}
    </section>
  );
}

function PlanEdits({
  readOnly,
  children,
}: {
  readonly readOnly: boolean;
  readonly children: ReactNode;
}) {
  return (
    <fieldset className="plan-edits" disabled={readOnly}>
      {children}
    </fieldset>
  );
}

function ActivePlan({
  camera,
  editor,
  drawing,
  held,
  fillGridStuds,
  plans,
  roster,
  sheets,
  sheetSets,
  plan,
  readOnly,
  armedType,
  drawingAisles,
}: {
  readonly camera: IEditorCamera;
  readonly editor: IEditor;
  readonly drawing: boolean;
  readonly drawingAisles: boolean;
  readonly held: HeldItemView | null;
  readonly fillGridStuds: number;
  readonly plans: IPlanService;
  readonly roster: IContributorRoster;
  readonly sheets: IPlanSheetService;
  readonly sheetSets: ISheetSets;
  readonly plan: PlanRegion;
  readonly readOnly: boolean;
  readonly armedType: number | null;
}) {
  const printRequest = usePrintRequest();
  const revealCanvas = useCanvasReveal();
  return (
    <>
      <div className="plan-actions">
        <button
          type="button"
          data-action="view-plan"
          onClick={() => {
            camera.viewPlan(plan.id);
            revealCanvas();
          }}
        >
          View from above
        </button>
        <button type="button" data-action="print-sheets" onClick={printRequest.request}>
          Print sheets
        </button>
        <button
          type="button"
          disabled={readOnly}
          onClick={() => editor.editTables(plan.id, (followed) => plans.removePlan(followed.id))}
        >
          Delete plan
        </button>
      </div>
      <SetupChecklistEntry
        editor={editor}
        plans={plans}
        sheets={sheets}
        sheetSets={sheetSets}
        plan={plan}
      />
      <PlanEdits readOnly={readOnly}>
        <CommitInput
          key={plan.id}
          type="text"
          className="plan-name"
          name="plan-name"
          ariaLabel="Plan name"
          value={plan.name}
          maxLength={editor.worldNameMaxLength}
          parse={namedText}
          onCommit={(name) => plans.updatePlan(plan.id, { name })}
        />
        <div className="plan-grid">
          <MmField
            name="room-width"
            label="Room width mm"
            value={plan.footprint.roomWidthMm}
            onCommit={(roomWidthMm) => plans.updatePlan(plan.id, { roomWidthMm })}
          />
          <MmField
            name="room-depth"
            label="Room depth mm"
            value={plan.footprint.roomDepthMm}
            onCommit={(roomDepthMm) => plans.updatePlan(plan.id, { roomDepthMm })}
          />
          <MmField
            name="max-overhang"
            label="Overhang limit mm"
            value={plan.maxOverhangMm}
            onCommit={(maxOverhangMm) => plans.updatePlan(plan.id, { maxOverhangMm })}
          />
          <MmField
            name="max-reach"
            label="Reach limit mm"
            value={plan.maxReachMm}
            onCommit={(maxReachMm) => plans.updatePlan(plan.id, { maxReachMm })}
          />
        </div>
      </PlanEdits>
      <label className="plan-reach-toggle">
        <input
          type="checkbox"
          name="show-reach"
          checked={plans.reachShown()}
          onChange={(event) => plans.showReach(event.target.checked)}
        />{" "}
        Shade the reach band on the 2D plan: blue within {plan.maxReachMm} mm of {reachFrom(plan)}.
        What&apos;s beyond it is always shaded orange.
      </label>
      <p className="plan-meta">
        {counted(plans.insideCount(plan.id), "placement", "placements")} in this plan ·{" "}
        {plans.sandboxCount()} in the sandbox
        {plans.unloadedCount(plan.id) > 0 && (
          <span className="plan-errors" data-unloaded={plans.unloadedCount(plan.id)}>
            {" "}
            · {plans.unloadedCount(plan.id)} not loaded
          </span>
        )}
        {plans.leftOutCount(plan.id) > 0 && (
          <span className="plan-errors" data-left-out={plans.leftOutCount(plan.id)}>
            {" "}
            · {plans.leftOutCount(plan.id)} left out
          </span>
        )}
      </p>
      <PlanEdits readOnly={readOnly}>
        <TableLibrary
          editor={editor}
          plans={plans}
          planId={plan.id}
          armedType={armedType}
          readOnly={readOnly}
        />
        <TablesEditor
          editor={editor}
          drawing={drawing}
          held={held}
          fillGridStuds={fillGridStuds}
          plan={plan}
          tops={plans.regionView(plan.id).tables}
          plans={plans}
          roster={roster}
        />
        <VenueEditors plan={plan} plans={plans} editor={editor} drawingAisles={drawingAisles} />
      </PlanEdits>
      <PrintSheets editor={editor} sheets={sheets} sheetSets={sheetSets} plan={plan} />
    </>
  );
}

export function PlanPanel({
  camera,
  editor,
  drawing,
  held,
  fillGridStuds,
  plans,
  roster,
  sheets,
  sheetSets,
  underlay,
  ready,
  readOnly,
  armedType,
  drawingAisles,
  reveals = 0,
}: {
  readonly camera: IEditorCamera;
  readonly editor: IEditor;
  readonly drawing: boolean;
  readonly drawingAisles: boolean;
  readonly held: HeldItemView | null;
  readonly fillGridStuds: number;
  readonly plans: IPlanService;
  readonly roster: IContributorRoster;
  readonly sheets: IPlanSheetService;
  readonly sheetSets: ISheetSets;
  readonly underlay: IUnderlayService;
  readonly ready: boolean;
  readonly readOnly: boolean;
  readonly armedType: number | null;
  readonly reveals?: number;
}) {
  usePlanVersion(plans);
  const regions = plans.plans();
  const activePlanId = plans.activePlanId();
  const active = regions.find((p) => p.id === activePlanId) ?? null;
  const [open, setOpen] = useState(true);
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const activeId = active?.id ?? null;
  const panel = useRef<HTMLDetailsElement>(null);
  const headingToFocus = useRef<string | null>(null);
  useEffect(() => {
    if (headingToFocus.current === null || headingToFocus.current !== activeId) return;
    headingToFocus.current = null;
    panel.current?.querySelector("summary")?.focus();
  });
  if (activeId !== openedFor) {
    setOpenedFor(activeId);
    if (activeId !== null) setOpen(true);
  }
  const printRequest = usePrintRequest();
  const printRequests = printRequest.count;
  const [openedForPrint, setOpenedForPrint] = useState(printRequests);
  if (printRequests !== openedForPrint) {
    setOpenedForPrint(printRequests);
    setOpen(true);
  }
  const canPlan = ready && !readOnly && plans.placementCount() > 0;
  const revealedPrint = useRef(0);
  useEffect(() => {
    if (printRequests === revealedPrint.current) return;
    if (activeId === null) {
      if (canPlan) editor.checkLayout();
      else revealedPrint.current = printRequests;
      return;
    }
    const printing = panel.current?.querySelector(".print-sheets");
    if (!printing) return;
    revealedPrint.current = printRequests;
    printing.scrollIntoView({ block: "start" });
    printing.querySelector<HTMLElement>("select, button")?.focus({ preventScroll: true });
  }, [activeId, canPlan, editor, printRequests]);
  const [openedForReveal, setOpenedForReveal] = useState(reveals);
  if (reveals !== openedForReveal) {
    setOpenedForReveal(reveals);
    setOpen(true);
  }
  return (
    <InspectorSection
      ref={panel}
      title="Plan"
      className="plan-panel"
      glance={<span className="plan-glance">{planGlance(active, plans)}</span>}
      data-active-plan={active?.id ?? ""}
      open={open}
      onOpenChange={setOpen}
    >
      {regions.length > 1 && (
        <select
          aria-label="Active plan"
          value={activePlanId ?? ""}
          onChange={(event) => plans.activatePlan(event.target.value)}
        >
          {regions.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
      )}
      {active ? (
        <ActivePlan
          camera={camera}
          editor={editor}
          drawing={drawing}
          held={held}
          fillGridStuds={fillGridStuds}
          plans={plans}
          roster={roster}
          sheets={sheets}
          sheetSets={sheetSets}
          plan={active}
          readOnly={readOnly}
          armedType={armedType}
          drawingAisles={drawingAisles}
        />
      ) : (
        <>
          <PlanEdits readOnly={readOnly}>
            <div className="plan-actions">
              <button
                type="button"
                data-action="check-layout"
                title={STAGE_NOTE}
                disabled={!ready || plans.placementCount() === 0}
                onClick={() => editor.checkLayout()}
              >
                Check this layout
              </button>
              <button
                type="button"
                data-action="print-sheets"
                disabled={!canPlan}
                onClick={printRequest.request}
              >
                Print sheets
              </button>
            </div>
            <p className="plan-note">
              {plans.placementCount() === 0
                ? "Place a model or lay track first, then check the layout or print its sheets."
                : "Draws a table under everything you've laid and checks it against the plan rules."}
            </p>
            <DrawTablesButton
              editor={editor}
              drawing={drawing}
              label="Draw a table"
              title={STAGE_NOTE}
            />
            <TableLibrary
              editor={editor}
              plans={plans}
              planId={null}
              armedType={armedType}
              readOnly={readOnly}
            />
          </PlanEdits>
        </>
      )}
      <UnderlaySection key={editor.snapshot().world?.id} underlay={underlay} readOnly={readOnly} />
      <PlanEdits readOnly={readOnly}>
        <NewPlanForm
          camera={camera}
          plans={plans}
          onMade={(planId) => {
            headingToFocus.current = planId;
          }}
        />
      </PlanEdits>
    </InspectorSection>
  );
}
