import {
  LAYER_NAME_MAX_LENGTH,
  type BuilderHoldings,
  type IContributorRoster,
  type IEditor,
} from "@brr/client";
import type { ContributorRecordV2 } from "@brr/schema/world";
import { useState, useSyncExternalStore, type FormEvent } from "react";
import { InspectorSection } from "./inspector-section.tsx";
import { useShellSnapshot } from "./use-editor.ts";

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
  readonly disabled: boolean;
  readonly onChange: (owner: number | null, timeStamp: number) => void;
}

export function OwnerField({
  roster,
  owner,
  mixed,
  fromGroup = false,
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
          <option value={NO_OWNER}>
            {fromGroup && owner !== null
              ? `From its group: ${builders.find((builder) => builder.id === owner)?.name ?? ""}`
              : "No owner"}
          </option>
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
  readonly editor: IEditor;
  readonly holdings: BuilderHoldings;
  readonly disabled: boolean;
}

const NOTHING_HELD: BuilderHoldings = { models: 0, track: 0 };

function BuilderRow({ builder, roster, editor, holdings, disabled }: BuilderRowProps) {
  const [draft, setDraft] = useState<string | null>(null);
  const holds = holdings.models + holdings.track > 0;
  return (
    <li className="builder-row" data-builder={builder.id}>
      <div className="builder-names">
        <input
          type="color"
          aria-label={`Colour of ${builder.name}`}
          key={builder.color}
          defaultValue={builder.color}
          disabled={disabled}
          ref={(input) => {
            if (!input) return;
            const commit = () => roster.update(builder.id, { color: input.value });
            input.addEventListener("change", commit);
            return () => input.removeEventListener("change", commit);
          }}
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
    </li>
  );
}

interface BuildersPanelProps {
  readonly roster: IContributorRoster;
  readonly editor: IEditor;
  readonly readOnly: boolean;
}

export function BuildersPanel({ roster, editor, readOnly }: BuildersPanelProps) {
  const builders = useRoster(roster);
  const snapshot = useShellSnapshot(editor);
  const holdings = editor.builderHoldings();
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
      defaultOpen={false}
      {...(glance === undefined ? {} : { glance })}
    >
      <>
        {builders.length > 0 && (
          <label className="builder-colour-mode">
            <input
              type="checkbox"
              checked={snapshot.colourByBuilder}
              onChange={(event) => editor.setColourByBuilder(event.currentTarget.checked)}
            />
            Colour by builder
          </label>
        )}
        <ul className="builder-list">
          {builders.map((builder) => (
            <BuilderRow
              key={builder.id}
              builder={builder}
              roster={roster}
              editor={editor}
              holdings={holdings.get(builder.id) ?? NOTHING_HELD}
              disabled={readOnly}
            />
          ))}
        </ul>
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
    </InspectorSection>
  );
}
