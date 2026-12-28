import {
  LAYER_NAME_MAX_LENGTH,
  type BuilderHoldings,
  inventoryViews,
  type IBomService,
  type IBuilderColours,
  type IContributorRoster,
  type IEditor,
  type InventoryView,
  type SelectionLabels,
} from "@brr/client";
import { downloadBlob } from "./download.ts";
import { BuilderHandoff } from "./builder-handoff.tsx";
import type { ContributorRecordV2 } from "@brr/schema/world";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import { InspectorSection } from "./inspector-section.tsx";
import { useDraftText } from "./use-draft-text.ts";

const NO_OWNER = "";
const NEW_BUILDER = "new";
const SEVERAL_OWNERS = "several";

export function useRoster(roster: IContributorRoster): ReadonlyArray<ContributorRecordV2> {
  return useSyncExternalStore(
    (listener) => roster.subscribe(listener),
    () => roster.contributors(),
  );
}

function rosterGlance(count: number): string | undefined {
  if (count === 0) return undefined;
  return `${count} ${count === 1 ? "builder" : "builders"}`;
}

function holdingsText({ models, track }: BuilderHoldings): string {
  const parts = [
    models > 0 ? `${models} ${models === 1 ? "model" : "models"}` : null,
    track > 0 ? `${track} track ${track === 1 ? "piece" : "pieces"}` : null,
  ].filter((part) => part !== null);
  return parts.join(", ");
}

interface OwnerFieldProps {
  readonly roster: IContributorRoster;
  readonly owner: number | null;
  readonly mixed: boolean;
  readonly fromGroup?: boolean;
  readonly groupMembers?: SelectionLabels["groupMembers"];
  readonly disabled: boolean;
  readonly onChange: (owner: number | null, timeStamp: number) => void;
}

type GroupMembers = NonNullable<SelectionLabels["groupMembers"]>;

function ownerName(builders: ReadonlyArray<ContributorRecordV2>, owner: number | null): string {
  return owner === null
    ? "No owner"
    : (builders.find((builder) => builder.id === owner)?.name ?? "No owner");
}

const VISIBLE_MEMBER_ROWS = 6;

function memberRows(
  members: GroupMembers["members"],
  builders: ReadonlyArray<ContributorRecordV2>,
): ReadonlyArray<string> {
  return members.flatMap((entry) => {
    const owner = ownerName(builders, entry.owner);
    const source = entry.nestedGroup === null ? "" : ` (from nested group "${entry.nestedGroup}")`;
    return [
      ...entry.models.map(
        ({ name, count }) => `${name}${count > 1 ? ` × ${count}` : ""} — ${owner}${source}`,
      ),
      ...(entry.track > 0
        ? [`${entry.track} track ${entry.track === 1 ? "piece" : "pieces"} — ${owner}${source}`]
        : []),
    ];
  });
}

function MemberOwnerList({
  title,
  rows,
  kind,
}: {
  readonly title: string;
  readonly rows: ReadonlyArray<string>;
  readonly kind: "kept" | "inherited";
}) {
  if (rows.length === 0) return null;
  return (
    <div className="group-member-owners" data-ownership={kind}>
      <p className="selection-field-label">{title}</p>
      <MemberRows rows={rows.slice(0, VISIBLE_MEMBER_ROWS)} />
      {rows.length > VISIBLE_MEMBER_ROWS && (
        <details>
          <summary>{`${rows.length - VISIBLE_MEMBER_ROWS} more`}</summary>
          <MemberRows rows={rows.slice(VISIBLE_MEMBER_ROWS)} />
        </details>
      )}
    </div>
  );
}

function MemberRows({ rows }: { readonly rows: ReadonlyArray<string> }) {
  return (
    <ul>
      {rows.map((row, index) => (
        <li key={index}>{row}</li>
      ))}
    </ul>
  );
}

function GroupMembersOwners({
  members,
  builders,
}: {
  readonly members: GroupMembers;
  readonly builders: ReadonlyArray<ContributorRecordV2>;
}) {
  if (members.members.length === 0) return null;
  return (
    <div className="group-owners" role="group" aria-label="Members' owners">
      <div className="selection-field">
        <span className="selection-field-label">Members' owners</span>
        <span className="group-owners-summary">
          {members.mixed ? "Several owners" : ownerName(builders, members.owner)}
        </span>
      </div>
      <MemberOwnerList
        title="Keeps its existing owner"
        kind="kept"
        rows={memberRows(
          members.members.filter((entry) => !entry.inherits),
          builders,
        )}
      />
      <MemberOwnerList
        title="Follows the group owner"
        kind="inherited"
        rows={memberRows(
          members.members.filter((entry) => entry.inherits),
          builders,
        )}
      />
    </div>
  );
}

export function OwnerField({
  roster,
  owner,
  mixed,
  fromGroup = false,
  groupMembers,
  disabled,
  onChange,
}: OwnerFieldProps) {
  const builders = useRoster(roster);
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const [issue, setIssue] = useState<string | null>(null);
  const onAdd = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const added = roster.add(name);
    if (!added.ok) {
      setIssue(added.issues.map((found) => found.message).join("; "));
      return;
    }
    setAdding(false);
    setName("");
    setIssue(null);
    onChange(added.value, event.timeStamp);
  };
  const shown = adding
    ? NEW_BUILDER
    : mixed
      ? SEVERAL_OWNERS
      : owner === null || fromGroup
        ? NO_OWNER
        : String(owner);
  let empty = "No owner";
  if (fromGroup && owner !== null) {
    empty = `From its group: ${builders.find((builder) => builder.id === owner)?.name ?? ""}`;
  } else if (groupMembers && owner === null) {
    if (groupMembers.mixed) empty = "Not set · members have several owners";
    else if (groupMembers.owner !== null)
      empty = `Not set · members share ${ownerName(builders, groupMembers.owner)}`;
  }
  return (
    <div className="owner-field">
      <label className="selection-field">
        <span className="selection-field-label">{groupMembers ? "Group owner" : "Owner"}</span>
        <select
          value={shown}
          disabled={disabled}
          onChange={(event) => {
            const chosen = event.currentTarget.value;
            if (chosen === NEW_BUILDER) {
              setAdding(true);
              return;
            }
            setAdding(false);
            onChange(chosen === NO_OWNER ? null : Number(chosen), event.timeStamp);
          }}
        >
          {mixed && (
            <option value={SEVERAL_OWNERS} disabled>
              Several owners
            </option>
          )}
          <option value={NO_OWNER}>{empty}</option>
          {builders.map((builder) => (
            <option key={builder.id} value={String(builder.id)}>
              {builder.name}
            </option>
          ))}
          <option value={NEW_BUILDER}>New builder…</option>
        </select>
      </label>
      {adding && (
        <form className="owner-add" aria-label="Add a builder" onSubmit={onAdd}>
          <input
            type="text"
            aria-label="New builder's name"
            placeholder="Name"
            maxLength={LAYER_NAME_MAX_LENGTH}
            value={name}
            autoFocus
            onChange={(event) => setName(event.currentTarget.value)}
          />
          <button type="submit" disabled={name.trim() === ""}>
            Add
          </button>
          <button
            type="button"
            onClick={() => {
              setAdding(false);
              setIssue(null);
            }}
          >
            Cancel
          </button>
        </form>
      )}
      {issue !== null && <p role="alert">{issue}</p>}
      {groupMembers && <GroupMembersOwners members={groupMembers} builders={builders} />}
    </div>
  );
}

function inventoryText(view: InventoryView): string {
  const lots = view.owned.parts.length;
  const parts = `${view.owned.total} ${view.owned.total === 1 ? "part" : "parts"}`;
  return `Brings ${parts} in ${lots} ${lots === 1 ? "lot" : "lots"}`;
}

function exportName(builder: ContributorRecordV2): string {
  const stem = builder.name.trim().replaceAll(/[^\p{L}\p{N}_-]+/gu, "-");
  return `${stem || "builder"}.inventory.csv`;
}

function InventoryLots({
  view,
  builder,
}: {
  readonly view: InventoryView;
  readonly builder: string;
}) {
  return (
    <table className="builder-inventory-lots" aria-label={`Parts ${builder} brings`}>
      <thead>
        <tr>
          <th>Part</th>
          <th>Colour</th>
          <th>Brings</th>
        </tr>
      </thead>
      <tbody>
        {view.owned.parts.map((lot) => (
          <tr key={`${lot.part} ${lot.color}`}>
            <td>{lot.part}</td>
            <td>{lot.color}</td>
            <td>{lot.quantity}</td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

const LEFT_OUT_KINDS = {
  custom: "Custom",
  unmatched: "No Rebrickable id",
  "third-party": "Third-party",
  unloaded: "Didn't load",
} as const;

function LeftOutLots({
  view,
  builder,
}: {
  readonly view: InventoryView;
  readonly builder: string;
}) {
  const parts = view.leftOut.reduce((sum, line) => sum + line.quantity, 0);
  return (
    <>
      <p role="status">
        {`${parts} ${parts === 1 ? "part" : "parts"} of ${builder}'s ${parts === 1 ? "isn't" : "aren't"} in the inventory: custom, third-party, unmatched or unloaded parts.`}
      </p>
      <table
        className="builder-inventory-lots"
        aria-label={`Parts ${builder} brings that aren't in the inventory`}
      >
        <thead>
          <tr>
            <th>Part</th>
            <th>Kind</th>
            <th>Brings</th>
          </tr>
        </thead>
        <tbody>
          {view.leftOut.map((line) => (
            <tr key={`${line.kind} ${line.part} ${line.color}`}>
              <td>{line.part.slice(line.part.lastIndexOf("/") + 1)}</td>
              <td>{LEFT_OUT_KINDS[line.kind]}</td>
              <td>{line.quantity}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

function unchangedSince(roster: IContributorRoster, id: number): () => boolean {
  const world = roster.generation();
  const inventory = roster.contributor(id)?.inventory;
  return () => roster.generation() === world && roster.contributor(id)?.inventory === inventory;
}

interface BuilderInventoryProps {
  readonly builder: ContributorRecordV2;
  readonly roster: IContributorRoster;
  readonly editor: IEditor;
  readonly bom: IBomService;
  readonly holds: boolean;
  readonly disabled: boolean;
}

function BuilderInventory({
  builder,
  roster,
  editor,
  bom,
  holds,
  disabled,
}: BuilderInventoryProps) {
  const [issue, setIssue] = useState<string | null>(null);
  const view = inventoryViews([builder]).get(builder.id);
  const keep = (issues: ReadonlyArray<{ readonly message: string }>) =>
    setIssue(issues.length === 0 ? null : issues.map((found) => found.message).join("; "));
  const stored = builder.inventory;
  return (
    <div className="builder-inventory" role="group" aria-label={`${builder.name}'s inventory`}>
      {view && <span className="builder-inventory-count">{inventoryText(view)}</span>}
      <label className="builder-inventory-import">
        {view ? "Replace inventory" : "Import inventory"}
        <input
          type="file"
          accept=".csv,text/csv"
          aria-label={`Import ${builder.name}'s inventory`}
          disabled={disabled}
          onChange={async (event) => {
            const input = event.currentTarget;
            const file = input.files?.[0];
            if (!file) return;
            const unchanged = unchangedSince(roster, builder.id);
            try {
              const csv = await file.text();
              if (unchanged()) keep(roster.setInventory(builder.id, { name: file.name, csv }));
            } catch {
              setIssue(
                `${file.name} couldn't be read: check it's still on this device, then try again`,
              );
            } finally {
              input.value = "";
            }
          }}
        />
      </label>
      {holds && (
        <button
          type="button"
          disabled={disabled}
          onClick={async () => {
            const unchanged = unchangedSince(roster, builder.id);
            try {
              const counted = await bom.billOfMaterials(editor, {
                kind: "builder",
                builder: builder.id,
              });
              if (unchanged()) keep(roster.countInventory(builder.id, counted).issues);
            } catch {
              setIssue(
                `${builder.name}'s parts couldn't be counted: check your connection, then try again`,
              );
            }
          }}
        >
          Count their parts
        </button>
      )}
      {stored && (
        <>
          <button
            type="button"
            onClick={() =>
              downloadBlob(exportName(builder), new Blob([stored.csv], { type: "text/csv" }))
            }
          >
            Export inventory
          </button>
          <button
            type="button"
            disabled={disabled}
            onClick={() => keep(roster.setInventory(builder.id, null))}
          >
            Clear inventory
          </button>
        </>
      )}
      {view && view.owned.parts.length > 0 && <InventoryLots view={view} builder={builder.name} />}
      {view && view.leftOut.length > 0 && <LeftOutLots view={view} builder={builder.name} />}
      {view && view.owned.rejected.length > 0 && (
        <p role="status">
          {`${view.owned.rejected.length} ${view.owned.rejected.length === 1 ? "row" : "rows"} of ${view.name} couldn't be read.`}
        </p>
      )}
      {issue !== null && <p role="alert">{issue}</p>}
    </div>
  );
}

interface BuilderRowProps {
  readonly builder: ContributorRecordV2;
  readonly roster: IContributorRoster;
  readonly editor: IEditor;
  readonly holdings: BuilderHoldings;
  readonly bom: IBomService;
  readonly disabled: boolean;
}

const NOTHING_HELD: BuilderHoldings = { models: 0, track: 0 };

function BuilderRow({ builder, roster, editor, holdings, bom, disabled }: BuilderRowProps) {
  const name = useDraftText(builder.name, (draft) => {
    if (draft.trim() !== "") roster.update(builder.id, { name: draft });
  });
  const [listing, setListing] = useState(false);
  const holds = holdings.models + holdings.track > 0;
  return (
    <li className="builder-row" data-builder={builder.id}>
      <div className="builder-names">
        <input
          type="color"
          aria-label={`Colour of ${builder.name}`}
          value={builder.color}
          disabled={disabled}
          onChange={(event) => roster.update(builder.id, { color: event.currentTarget.value })}
        />
        <input
          type="text"
          aria-label={`Name of builder ${builder.name}`}
          maxLength={LAYER_NAME_MAX_LENGTH}
          disabled={disabled}
          {...name}
        />
      </div>
      {holds && (
        <div className="builder-holdings">
          <span className="builder-holdings-count">{holdingsText(holdings)}</span>
          <button
            type="button"
            aria-label={`Select ${builder.name}'s parts`}
            onClick={() => editor.selectBuilder(builder.id)}
          >
            Select
          </button>
          <button
            type="button"
            aria-label={`Move ${builder.name}'s parts to their own layer`}
            disabled={disabled}
            onClick={(event) => editor.moveBuilderToOwnLayer(builder.id, event.timeStamp)}
          >
            Own layer
          </button>
        </div>
      )}
      <button
        type="button"
        className="builder-inventory-toggle"
        aria-expanded={listing}
        onClick={() => setListing(!listing)}
      >
        {builder.inventory ? "Inventory" : "Add inventory"}
      </button>
      {listing && (
        <BuilderInventory
          builder={builder}
          roster={roster}
          editor={editor}
          bom={bom}
          holds={holds}
          disabled={disabled}
        />
      )}
    </li>
  );
}

function ColourToggle({ colours }: { readonly colours: IBuilderColours }) {
  const wanted = useSyncExternalStore(
    (listener) => colours.subscribe(listener),
    () => colours.wanted(),
  );
  return (
    <label className="builders-colour-plan">
      <input
        type="checkbox"
        checked={wanted}
        onChange={(event) => colours.show(event.currentTarget.checked)}
      />
      Colour by builder
    </label>
  );
}

interface BuildersPanelProps {
  readonly roster: IContributorRoster;
  readonly colours: IBuilderColours;
  readonly editor: IEditor;
  readonly bom: IBomService;
  readonly readOnly: boolean;
}

export function BuildersPanel({ roster, colours, editor, bom, readOnly }: BuildersPanelProps) {
  const builders = useRoster(roster);
  const holdings = useSyncExternalStore(
    (listener) => editor.subscribe(listener),
    () => editor.builderHoldings(),
  );
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [issue, setIssue] = useState<string | null>(null);
  const onAdd = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const added = roster.add(name);
    setIssue(added.ok ? null : added.issues.map((found) => found.message).join("; "));
    if (added.ok) setName("");
  };
  const glance = rosterGlance(builders.length);
  return (
    <InspectorSection
      title="Builders"
      className="builders-panel"
      open={open}
      onOpenChange={setOpen}
      {...(glance === undefined ? {} : { glance })}
    >
      {open && (
        <>
          <p className="builders-note">
            The people who build this layout. Give a module, group, train or laid track an owner in
            the Selection panel.
          </p>
          <ul className="builder-list">
            {builders.map((builder) => (
              <BuilderRow
                key={builder.id}
                builder={builder}
                roster={roster}
                editor={editor}
                holdings={holdings.get(builder.id) ?? NOTHING_HELD}
                bom={bom}
                disabled={readOnly}
              />
            ))}
          </ul>
          {builders.length > 0 && <ColourToggle colours={colours} />}
          {builders.length > 0 && (
            <BuilderHandoff editor={editor} builders={builders} readOnly={readOnly} />
          )}
          <form className="builder-add" aria-label="Add a builder" onSubmit={onAdd}>
            <input
              type="text"
              aria-label="New builder's name"
              placeholder="Name"
              maxLength={LAYER_NAME_MAX_LENGTH}
              value={name}
              disabled={readOnly}
              onChange={(event) => setName(event.currentTarget.value)}
              onKeyDown={(event) => {
                if (event.key === "Enter") event.stopPropagation();
              }}
            />
            <button type="submit" disabled={readOnly || name.trim() === ""}>
              Add builder
            </button>
          </form>
          {issue !== null && <p role="alert">{issue}</p>}
        </>
      )}
    </InspectorSection>
  );
}
