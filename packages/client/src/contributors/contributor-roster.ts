import { decode, type Decoded, type Issue } from "@brr/schema/decode";
import { readOwnedPartsCsv, summedOwnedParts, type OwnedParts } from "@brr/domain";
import {
  CONTRIBUTOR_ID_MAX,
  ContributorRecordV2,
  ContributorTableV2,
  LABEL_MAX_LENGTH,
  type ContributorRecordV2 as Contributor,
} from "@brr/schema/world";
import { injectable } from "inversify";

export interface InventoryFile {
  readonly name: string;
  readonly csv: string;
}

export interface InventoryView {
  readonly name: string;
  readonly owned: OwnedParts;
}

export const EVENT_BUDGET = "Event budget";

function inventoryOf(file: InventoryFile): Decoded<InventoryView> {
  const read = readOwnedPartsCsv(file.name, file.csv);
  if (!read.ok) return { ok: false, issues: [{ path: "inventory", message: read.problem }] };
  return { ok: true, value: { name: file.name, owned: read.owned } };
}

export function inventoryViews(
  roster: ReadonlyArray<Contributor>,
): ReadonlyMap<number, InventoryView> {
  const views = new Map<number, InventoryView>();
  for (const builder of roster) {
    if (!builder.inventory) continue;
    const view = inventoryOf(builder.inventory);
    if (view.ok) views.set(builder.id, view.value);
  }
  return views;
}

export function eventBudget(roster: ReadonlyArray<Contributor>): OwnedParts | null {
  const lists = [...inventoryViews(roster).values()].map((view) => view.owned);
  return lists.length === 0 ? null : summedOwnedParts(EVENT_BUDGET, lists);
}

export const CONTRIBUTOR_COLORS: ReadonlyArray<string> = [
  "#1f77b4",
  "#d62728",
  "#2ca02c",
  "#ff7f0e",
  "#9467bd",
  "#8c564b",
  "#e377c2",
  "#17becf",
];

export interface ContributorPatch {
  readonly name?: string;
  readonly color?: string;
}

export interface IContributorRoster {
  subscribe(listener: () => void): () => void;
  contributors(): ReadonlyArray<Contributor>;
  contributor(id: number): Contributor | undefined;
  add(name: string): Decoded<number>;
  update(id: number, patch: ContributorPatch): ReadonlyArray<Issue>;
  setInventory(id: number, file: InventoryFile | null): ReadonlyArray<Issue>;
  onEdit(listener: () => void): () => void;
  restore(contributors: ReadonlyArray<Contributor>): void;
}

function contributorPath(id: number): string {
  return `contributor ${id}`;
}

function freeId(roster: ReadonlyArray<Contributor>): number | null {
  const used = new Set(roster.map((contributor) => contributor.id));
  for (let id = 0; id <= CONTRIBUTOR_ID_MAX; id++) if (!used.has(id)) return id;
  return null;
}

function nextColor(roster: ReadonlyArray<Contributor>): string {
  const used = new Set(roster.map((contributor) => contributor.color));
  return (
    CONTRIBUTOR_COLORS.find((color) => !used.has(color)) ??
    CONTRIBUTOR_COLORS[roster.length % CONTRIBUTOR_COLORS.length] ??
    "#000000"
  );
}

@injectable()
export class ContributorRoster implements IContributorRoster {
  private readonly listeners = new Set<() => void>();
  private readonly editListeners = new Set<() => void>();
  private roster: ReadonlyArray<Contributor> = [];

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onEdit(listener: () => void): () => void {
    this.editListeners.add(listener);
    return () => this.editListeners.delete(listener);
  }

  contributors(): ReadonlyArray<Contributor> {
    return this.roster;
  }

  contributor(id: number): Contributor | undefined {
    return this.roster.find((contributor) => contributor.id === id);
  }

  add(name: string): Decoded<number> {
    const id = freeId(this.roster);
    if (id === null) {
      return {
        ok: false,
        issues: [{ path: "contributors", message: `already use every id 0-${CONTRIBUTOR_ID_MAX}` }],
      };
    }
    const record = decode(
      ContributorRecordV2,
      { id, name: name.trim(), color: nextColor(this.roster) },
      contributorPath(id),
    );
    if (!record.ok) return record;
    this.edit([...this.roster, record.value]);
    return { ok: true, value: id };
  }

  update(id: number, patch: ContributorPatch): ReadonlyArray<Issue> {
    const current = this.contributor(id);
    if (!current) return [{ path: contributorPath(id), message: "isn't on the roster" }];
    const record = decode(
      ContributorRecordV2,
      {
        ...current,
        ...(patch.name === undefined ? {} : { name: patch.name.trim() }),
        ...(patch.color === undefined ? {} : { color: patch.color.toLowerCase() }),
      },
      contributorPath(id),
    );
    if (!record.ok) return record.issues;
    const next = record.value;
    if (next.name === current.name && next.color === current.color) return [];
    this.edit(this.roster.map((contributor) => (contributor.id === id ? next : contributor)));
    return [];
  }

  setInventory(id: number, file: InventoryFile | null): ReadonlyArray<Issue> {
    const current = this.contributor(id);
    if (!current) return [{ path: contributorPath(id), message: "isn't on the roster" }];
    const { inventory: _previous, ...bare } = current;
    if (file === null) {
      if (current.inventory) this.edit(this.roster.map((c) => (c.id === id ? bare : c)));
      return [];
    }
    const name = file.name.trim().slice(0, LABEL_MAX_LENGTH) || "inventory.csv";
    const read = inventoryOf({ name, csv: file.csv });
    if (!read.ok) return read.issues;
    const record = decode(
      ContributorRecordV2,
      { ...bare, inventory: { name, csv: file.csv } },
      contributorPath(id),
    );
    if (!record.ok) return record.issues;
    this.edit(this.roster.map((c) => (c.id === id ? record.value : c)));
    return [];
  }

  restore(contributors: ReadonlyArray<Contributor>): void {
    if (contributors.length > 0) {
      const decoded = decode(ContributorTableV2, contributors, "contributors");
      if (!decoded.ok) throw new Error("a decoded world's contributors are refused");
    }
    this.roster = contributors;
    this.changed();
  }

  private edit(next: ReadonlyArray<Contributor>): void {
    this.roster = next;
    this.changed();
    for (const listener of this.editListeners) listener();
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}
