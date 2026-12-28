import { decode, type Decoded, type Issue } from "@brr/schema/decode";
import { readOwnedPartsCsv, summedOwnedParts, type OwnedParts } from "@brr/domain";
import {
  CONTRIBUTOR_ID_MAX,
  ContributorRecordV2,
  INVENTORY_CSV_MAX_LENGTH,
  LABEL_MAX_LENGTH,
  type ContributorRecordV2 as Contributor,
  type InventoryLeftOutV2,
} from "@brr/schema/world";
import { injectable } from "inversify";
import type { BillOfMaterials } from "../bom/bom-service.ts";

export interface InventoryFile {
  readonly name: string;
  readonly csv: string;
}

export interface InventoryView {
  readonly name: string;
  readonly owned: OwnedParts;
  readonly leftOut: ReadonlyArray<InventoryLeftOutV2>;
}

export interface CountedInventory {
  readonly issues: ReadonlyArray<Issue>;
  readonly leftOut: number;
}

export const EVENT_BUDGET = "Event budget";

type StoredInventory = NonNullable<Contributor["inventory"]>;

const NOTHING_LEFT_OUT: ReadonlyArray<InventoryLeftOutV2> = [];

const parsed = new WeakMap<InventoryFile, Decoded<InventoryView>>();

const budgets = new WeakMap<ReadonlyArray<Contributor>, OwnedParts | null>();

function decodeInventory(file: StoredInventory): Decoded<InventoryView> {
  const read = readOwnedPartsCsv(file.name, file.csv);
  if (!read.ok) return { ok: false, issues: [{ path: "inventory", message: read.problem }] };
  const leftOut = "leftOut" in file && file.leftOut ? file.leftOut : NOTHING_LEFT_OUT;
  return { ok: true, value: { name: file.name, owned: read.owned, leftOut } };
}

function inventoryOf(file: StoredInventory): Decoded<InventoryView> {
  const known = parsed.get(file);
  if (known) return known;
  const decoded = decodeInventory(file);
  parsed.set(file, decoded);
  return decoded;
}

function leftOutOf(counted: BillOfMaterials): InventoryLeftOutV2[] {
  const { custom, unmapped, thirdParty } = counted.rebrickable;
  return [
    ...custom.map((line) => ({
      part: line.part,
      color: line.ldrawColor,
      quantity: line.quantity,
      kind: "custom" as const,
    })),
    ...unmapped.map((line) => ({
      part: line.part,
      color: line.ldrawColor,
      quantity: line.quantity,
      kind: "unmatched" as const,
    })),
    ...thirdParty.map((line) => ({
      part: line.part,
      color: line.ldrawColor,
      quantity: line.quantity,
      kind: "third-party" as const,
    })),
    ...counted.unloaded.map((line) => ({
      part: line.ref.slice(line.ref.indexOf(":") + 1),
      ...(line.ldrawColor === undefined ? {} : { color: line.ldrawColor }),
      quantity: line.quantity,
      kind: "unloaded" as const,
    })),
  ];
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
  const known = budgets.get(roster);
  if (known !== undefined) return known;
  const lists = [...inventoryViews(roster).values()].map((view) => view.owned);
  const budget = lists.length === 0 ? null : summedOwnedParts(EVENT_BUDGET, lists);
  budgets.set(roster, budget);
  return budget;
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
  adopt(arriving: ReadonlyArray<Contributor>): ReadonlyMap<number, number>;
  update(id: number, patch: ContributorPatch): ReadonlyArray<Issue>;
  setInventory(id: number, file: InventoryFile | null): ReadonlyArray<Issue>;
  countInventory(id: number, counted: BillOfMaterials): CountedInventory;
  onEdit(listener: () => void): () => void;
  restore(contributors: ReadonlyArray<Contributor>): void;
  generation(): number;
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

export interface BuilderAdoption {
  readonly ids: ReadonlyMap<number, number>;
  readonly roster: ReadonlyArray<Contributor>;
}

export function planBuilderAdoption(
  roster: ReadonlyArray<Contributor>,
  arriving: ReadonlyArray<Contributor>,
): BuilderAdoption {
  const ids = new Map<number, number>();
  const unmatched = new Set(roster);
  const brought = new Map<number, StoredInventory>();
  for (const sameColor of [true, false]) {
    for (const { id, name, color, inventory } of arriving) {
      if (ids.has(id)) continue;
      const known = [...unmatched].find(
        (builder) => builder.name === name && (!sameColor || builder.color === color),
      );
      if (!known) continue;
      unmatched.delete(known);
      ids.set(id, known.id);
      if (inventory && !known.inventory) brought.set(known.id, inventory);
    }
  }
  const colored = [...roster];
  const keepsColor = new Set<Contributor>();
  for (const builder of arriving) {
    if (ids.has(builder.id) || colored.some(({ color }) => color === builder.color)) continue;
    colored.push(builder);
    keepsColor.add(builder);
  }
  const added: Contributor[] = [];
  for (const builder of arriving) {
    if (ids.has(builder.id)) continue;
    const id = freeId([...roster, ...added]);
    if (id === null) throw new Error(`this world already has ${CONTRIBUTOR_ID_MAX + 1} builders`);
    const joined = keepsColor.has(builder)
      ? { ...builder, id }
      : { ...builder, id, color: nextColor(colored) };
    if (!keepsColor.has(builder)) colored.push(joined);
    added.push(joined);
    ids.set(builder.id, id);
  }
  if (added.length + brought.size === 0) return { ids, roster };
  const known = roster.map((builder) => {
    const inventory = brought.get(builder.id);
    return inventory ? { ...builder, inventory } : builder;
  });
  return { ids, roster: [...known, ...added] };
}

@injectable()
export class ContributorRoster implements IContributorRoster {
  private readonly listeners = new Set<() => void>();
  private readonly editListeners = new Set<() => void>();
  private roster: ReadonlyArray<Contributor> = [];
  private worlds = 0;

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

  adopt(arriving: ReadonlyArray<Contributor>): ReadonlyMap<number, number> {
    const { ids, roster } = planBuilderAdoption(this.roster, arriving);
    if (roster !== this.roster) this.edit(roster);
    return ids;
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
    return this.storeInventory(id, file, NOTHING_LEFT_OUT);
  }

  countInventory(id: number, counted: BillOfMaterials): CountedInventory {
    const builder = this.contributor(id);
    const leftOut = leftOutOf(counted);
    const issues = this.storeInventory(
      id,
      { name: `${builder?.name ?? "Builder"}'s parts`, csv: counted.files.rebrickableCsv },
      leftOut,
    );
    return { issues, leftOut: leftOut.reduce((sum, line) => sum + line.quantity, 0) };
  }

  private storeInventory(
    id: number,
    file: InventoryFile | null,
    leftOut: ReadonlyArray<InventoryLeftOutV2>,
  ): ReadonlyArray<Issue> {
    const current = this.contributor(id);
    if (!current) return [{ path: contributorPath(id), message: "isn't on the roster" }];
    const { inventory: _previous, ...bare } = current;
    if (file === null) {
      if (current.inventory) this.edit(this.roster.map((c) => (c.id === id ? bare : c)));
      return [];
    }
    const name = file.name.trim().slice(0, LABEL_MAX_LENGTH) || "inventory.csv";
    if (file.csv.length > INVENTORY_CSV_MAX_LENGTH) {
      return [
        {
          path: contributorPath(id),
          message: `${name} is too long to keep with this world: an inventory holds up to ${INVENTORY_CSV_MAX_LENGTH.toLocaleString("en")} characters`,
        },
      ];
    }
    const inventory =
      leftOut.length > 0 ? { name, csv: file.csv, leftOut: [...leftOut] } : { name, csv: file.csv };
    const read = inventoryOf(inventory);
    if (!read.ok) return read.issues;
    const record = decode(ContributorRecordV2, { ...bare, inventory }, contributorPath(id));
    if (!record.ok) return record.issues;
    this.edit(this.roster.map((c) => (c.id === id ? record.value : c)));
    return [];
  }

  restore(contributors: ReadonlyArray<Contributor>): void {
    this.roster = contributors;
    this.worlds++;
    this.changed();
  }

  generation(): number {
    return this.worlds;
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
