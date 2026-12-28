import type { MemberContribution, MemberReview } from "@brr/client";
import { useEffect, useId, useRef, useState } from "react";
import { useDialogFocus } from "./use-dialog-focus.ts";

const PAGE_SIZE = 100;
const integer = new Intl.NumberFormat("en-US");

function count(value: number, one: string, many: string): string {
  return `${integer.format(value)} ${value === 1 ? one : many}`;
}

function GroupCheckbox({
  items,
  selected,
  disabled,
  label,
  onChange,
}: {
  readonly items: ReadonlyArray<MemberContribution>;
  readonly selected: ReadonlySet<string>;
  readonly disabled: boolean;
  readonly label: string;
  readonly onChange: (items: ReadonlyArray<MemberContribution>, checked: boolean) => void;
}) {
  const ref = useRef<HTMLInputElement>(null);
  const available = items.filter((item) => item.unavailable === null);
  const chosen = available.filter((item) => selected.has(item.id)).length;
  const partial = chosen > 0 && chosen < available.length;
  useEffect(() => {
    if (ref.current) ref.current.indeterminate = partial;
  }, [partial]);
  return (
    <input
      ref={ref}
      type="checkbox"
      aria-label={label}
      checked={available.length > 0 && chosen === available.length}
      disabled={disabled || available.length === 0}
      onChange={(event) => onChange(available, event.currentTarget.checked)}
    />
  );
}

function ContributionList({
  title,
  kind,
  review,
  items,
  selected,
  conflicts,
  disabled,
  builders,
  onChange,
}: {
  readonly title: string;
  readonly kind: MemberContribution["kind"];
  readonly review: MemberReview;
  readonly items: ReadonlyArray<MemberContribution>;
  readonly selected: ReadonlySet<string>;
  readonly conflicts: ReadonlyMap<string, string>;
  readonly disabled: boolean;
  readonly builders: ReadonlyMap<number, string>;
  readonly onChange: (items: ReadonlyArray<MemberContribution>, checked: boolean) => void;
}) {
  const [limit, setLimit] = useState(PAGE_SIZE);
  const all = review.contributions.filter((item) => item.kind === kind);
  const chosen = all.filter((item) => selected.has(item.id)).length;
  return (
    <section className="member-preview-section" aria-label={title}>
      <h3>
        <label className="member-preview-heading">
          <GroupCheckbox
            items={all}
            selected={selected}
            disabled={disabled}
            label={`Select all ${title.toLowerCase()}`}
            onChange={onChange}
          />
          {title}
          <span className="member-preview-meta">
            {integer.format(chosen)} of {integer.format(all.length)} selected
          </span>
        </label>
      </h3>
      {items.length === 0 ? (
        <p className="member-preview-meta">None</p>
      ) : (
        <ul className="member-preview-list">
          {items.slice(0, limit).map((item) => {
            const conflict = conflicts.get(item.id);
            const details = [
              item.builder === null ? "No builder" : (builders.get(item.builder) ?? "No builder"),
              ...(item.group === null ? [] : [item.group]),
              item.location,
            ];
            return (
              <li key={item.id} data-member-contribution={item.id}>
                <label>
                  <input
                    type="checkbox"
                    checked={selected.has(item.id)}
                    disabled={disabled || item.unavailable !== null}
                    onChange={(event) => onChange([item], event.currentTarget.checked)}
                  />
                  <span className="member-preview-text">
                    <span>{item.name}</span>
                    <span className="member-preview-meta">{details.join(" · ")}</span>
                    {item.unavailable !== null && (
                      <span className="member-preview-warning">
                        Can't be added: {item.unavailable}
                      </span>
                    )}
                    {conflict !== undefined && (
                      <span className="member-preview-warning">{conflict}</span>
                    )}
                  </span>
                </label>
              </li>
            );
          })}
        </ul>
      )}
      {items.length > limit && (
        <button type="button" onClick={() => setLimit((current) => current + PAGE_SIZE)}>
          Show more ({integer.format(items.length - limit)} remaining)
        </button>
      )}
    </section>
  );
}

export function MemberPreviewDialog({
  review,
  onClose,
}: {
  readonly review: MemberReview;
  readonly onClose: () => void;
}) {
  const titleId = useId();
  const dialog = useRef<HTMLElement>(null);
  useDialogFocus(dialog);
  const [state, setState] = useState(() => {
    const selected = new Set(
      review.contributions.filter((item) => item.unavailable === null).map((item) => item.id),
    );
    return { selected, check: review.initialCheck };
  });
  const [checking, setChecking] = useState(false);
  const latestCheck = useRef(0);
  const [onlyConflicts, setOnlyConflicts] = useState(false);
  const [knownConflicts, setKnownConflicts] = useState(() => new Map(state.check.items));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { selected, check } = state;

  const refresh = async (next: Set<string>): Promise<void> => {
    const request = ++latestCheck.current;
    setChecking(true);
    try {
      const checked = await review.check([...next]);
      if (request !== latestCheck.current) return;
      setState({ selected: next, check: checked });
      setKnownConflicts((previous) => new Map([...previous, ...checked.items]));
      setChecking(false);
    } catch (failure) {
      if (request !== latestCheck.current) return;
      setError(failure instanceof Error ? failure.message : String(failure));
    }
  };
  const setSelected = (next: Set<string>): void => {
    setState((previous) => ({ ...previous, selected: next }));
    setError(null);
    void refresh(next);
  };
  const change = (items: ReadonlyArray<MemberContribution>, checked: boolean): void => {
    const next = new Set(selected);
    for (const item of items) {
      if (checked && item.unavailable === null) next.add(item.id);
      else if (!checked) next.delete(item.id);
    }
    setSelected(next);
  };
  const apply = async (placement: "hold" | "saved"): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const failure = await review.apply({ selected: [...selected], placement });
      if (failure === null) {
        onClose();
        return;
      }
      setError(failure);
      await refresh(selected);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : String(failure));
    }
    setBusy(false);
  };

  const builderConflicts = [
    ...new Set(
      check.builders.flatMap((builder) => (builder.conflict === null ? [] : [builder.conflict])),
    ),
  ];
  const conflictCount = check.items.size;
  const visible = (kind: MemberContribution["kind"]): ReadonlyArray<MemberContribution> =>
    review.contributions.filter(
      (item) =>
        item.kind === kind &&
        (!onlyConflicts || knownConflicts.has(item.id) || item.unavailable !== null),
    );
  const chosenModels = review.contributions.filter(
    (item) => item.kind === "model" && selected.has(item.id),
  ).length;
  const chosenTrack = selected.size - chosenModels;

  return (
    <div className="overlay member-preview-overlay">
      <section
        ref={dialog}
        className="worlds-dialog member-preview-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === "Escape" && !busy) {
            event.preventDefault();
            onClose();
          }
        }}
      >
        <header className="dialog-head">
          <div>
            <h2 id={titleId}>Review {review.name}</h2>
            <p className="member-preview-meta">
              Choose what to add to {review.destination || "this world"}. Nothing has been added
              yet.
            </p>
          </div>
        </header>
        <div className="member-preview-body">
          <section
            className="member-preview-conflicts"
            aria-label="Conflicts"
            aria-live="polite"
            data-conflicts={conflictCount > 0 || check.refusal !== null ? "yes" : "no"}
          >
            <h3>
              {checking
                ? "Checking saved positions…"
                : conflictCount > 0
                  ? `${count(conflictCount, "conflict", "conflicts")} at saved positions`
                  : check.refusal !== null
                    ? "Conflict at saved positions"
                    : "No conflicts at saved positions"}
            </h3>
            {check.refusal !== null && ![...check.items.values()].includes(check.refusal) && (
              <p>{check.refusal}</p>
            )}
            {check.refusal !== null || conflictCount > 0 ? (
              <p>
                Leave out conflicting items, or choose another position on the layout. The existing
                layout stays as it is.
              </p>
            ) : null}
            {builderConflicts.length > 0 && (
              <ul>
                {builderConflicts.map((conflict) => (
                  <li key={conflict}>{conflict}</li>
                ))}
              </ul>
            )}
            <div className="member-preview-actions">
              {conflictCount > 0 && (
                <button
                  type="button"
                  disabled={busy || checking}
                  onClick={() =>
                    setSelected(new Set([...selected].filter((id) => !check.items.has(id))))
                  }
                >
                  Leave out conflicting items
                </button>
              )}
              <label className="member-preview-filter">
                <input
                  type="checkbox"
                  checked={onlyConflicts}
                  onChange={(event) => setOnlyConflicts(event.currentTarget.checked)}
                />
                Show only conflicts and unavailable items
              </label>
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  setSelected(
                    new Set(
                      review.contributions
                        .filter((item) => item.unavailable === null)
                        .map((item) => item.id),
                    ),
                  )
                }
              >
                Select all
              </button>
              <button type="button" disabled={busy} onClick={() => setSelected(new Set())}>
                Select none
              </button>
            </div>
          </section>

          {review.leftBehind !== null && (
            <section className="member-preview-section" aria-label="Stays behind">
              <h3>Stays behind</h3>
              <p className="member-preview-meta">{review.leftBehind}</p>
            </section>
          )}

          <section className="member-preview-section" aria-label="Builders">
            <h3>Builders</h3>
            {check.builders.length === 0 ? (
              <p className="member-preview-meta">
                No builders are assigned to these contributions.
              </p>
            ) : (
              <ul className="member-preview-list">
                {check.builders.map((builder) => {
                  const items = review.contributions.filter((item) => item.builder === builder.id);
                  return (
                    <li key={builder.id}>
                      <label>
                        <GroupCheckbox
                          items={items}
                          selected={selected}
                          disabled={busy}
                          label={`Contributions by ${builder.name}`}
                          onChange={change}
                        />
                        <span
                          className="builder-key-swatch"
                          style={{ backgroundColor: builder.color }}
                          aria-hidden="true"
                        />
                        <span className="member-preview-text">
                          <span>{builder.name}</span>
                          <span className="member-preview-meta">
                            {builder.status} ·{" "}
                            {integer.format(items.filter((item) => selected.has(item.id)).length)}{" "}
                            of {count(items.length, "contribution", "contributions")} selected
                          </span>
                        </span>
                      </label>
                    </li>
                  );
                })}
              </ul>
            )}
          </section>

          {(["model", "track"] as const).map((kind) => (
            <ContributionList
              key={kind}
              title={kind === "model" ? "Models" : "Track"}
              kind={kind}
              review={review}
              items={visible(kind)}
              selected={selected}
              conflicts={onlyConflicts ? knownConflicts : check.items}
              disabled={busy}
              builders={new Map(check.builders.map((builder) => [builder.id, builder.name]))}
              onChange={change}
            />
          ))}
        </div>
        <footer className="member-preview-footer">
          {error !== null && (
            <p className="member-preview-error" role="alert">
              {error}
            </p>
          )}
          <span className="member-preview-meta" aria-live="polite">
            {count(chosenModels, "model", "models")} and{" "}
            {count(chosenTrack, "track piece", "track pieces")} selected
          </span>
          <div className="member-preview-actions">
            <button type="button" disabled={busy} onClick={onClose}>
              Cancel
            </button>
            <button
              type="button"
              className="button-primary"
              disabled={busy || selected.size === 0}
              onClick={() => void apply("hold")}
            >
              Choose position
            </button>
            <button
              type="button"
              className="button-primary"
              disabled={busy || checking || selected.size === 0 || check.refusal !== null}
              onClick={() => void apply("saved")}
            >
              Add at saved positions
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}
