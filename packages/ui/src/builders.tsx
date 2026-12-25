import { LAYER_NAME_MAX_LENGTH, type IBuilderColours, type IContributorRoster } from "@brr/client";
import type { ContributorRecordV2 } from "@brr/schema/world";
import { useState, useSyncExternalStore, type FormEvent } from "react";

const NO_OWNER = "";
const NEW_BUILDER = "new";
const SEVERAL_OWNERS = "several";

export function useRoster(roster: IContributorRoster): ReadonlyArray<ContributorRecordV2> {
  return useSyncExternalStore(
    (listener) => roster.subscribe(listener),
    () => roster.contributors(),
  );
}

function rosterGlance(count: number): string {
  if (count === 0) return "None yet";
  return `${count} ${count === 1 ? "builder" : "builders"}`;
}

interface OwnerFieldProps {
  readonly roster: IContributorRoster;
  readonly owner: number | null;
  readonly mixed: boolean;
  readonly disabled: boolean;
  readonly onChange: (owner: number | null, timeStamp: number) => void;
}

export function OwnerField({ roster, owner, mixed, disabled, onChange }: OwnerFieldProps) {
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
      : owner === null
        ? NO_OWNER
        : String(owner);
  return (
    <div className="owner-field">
      <label className="selection-field">
        <span className="selection-field-label">Owner</span>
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
          <option value={NO_OWNER}>No owner</option>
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
    </div>
  );
}

interface BuilderRowProps {
  readonly builder: ContributorRecordV2;
  readonly roster: IContributorRoster;
  readonly disabled: boolean;
}

function BuilderRow({ builder, roster, disabled }: BuilderRowProps) {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <li className="builder-row" data-builder={builder.id}>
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
        value={draft ?? builder.name}
        disabled={disabled}
        onChange={(event) => setDraft(event.currentTarget.value)}
        onBlur={() => {
          if (draft !== null && draft.trim() !== "") roster.update(builder.id, { name: draft });
          setDraft(null);
        }}
        onKeyDown={(event) => {
          if (event.key === "Escape") setDraft(builder.name);
          if (event.key === "Enter" || event.key === "Escape") event.currentTarget.blur();
        }}
      />
    </li>
  );
}

function ColourPlanToggle({ colours }: { readonly colours: IBuilderColours }) {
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
      Colour the 2D plan by builder
    </label>
  );
}

interface BuildersPanelProps {
  readonly roster: IContributorRoster;
  readonly colours: IBuilderColours;
  readonly readOnly: boolean;
}

export function BuildersPanel({ roster, colours, readOnly }: BuildersPanelProps) {
  const builders = useRoster(roster);
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [issue, setIssue] = useState<string | null>(null);
  const onAdd = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    const added = roster.add(name);
    setIssue(added.ok ? null : added.issues.map((found) => found.message).join("; "));
    if (added.ok) setName("");
  };
  return (
    <details
      className="builders-panel"
      aria-label="Builders"
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
    >
      <summary>
        <h2>Builders</h2>
        <span className="builders-glance">{rosterGlance(builders.length)}</span>
      </summary>
      {open && (
        <>
          <p className="builders-note">
            The people who build this layout. Give a module, group or train an owner in the
            Selection panel.
          </p>
          <ul className="builder-list">
            {builders.map((builder) => (
              <BuilderRow key={builder.id} builder={builder} roster={roster} disabled={readOnly} />
            ))}
          </ul>
          {builders.length > 0 && <ColourPlanToggle colours={colours} />}
          <form className="builder-add" aria-label="Add a builder" onSubmit={onAdd}>
            <input
              type="text"
              aria-label="New builder's name"
              placeholder="Name"
              maxLength={LAYER_NAME_MAX_LENGTH}
              value={name}
              disabled={readOnly}
              onChange={(event) => setName(event.currentTarget.value)}
            />
            <button type="submit" disabled={readOnly || name.trim() === ""}>
              Add builder
            </button>
          </form>
          {issue !== null && <p role="alert">{issue}</p>}
        </>
      )}
    </details>
  );
}
