import { decode, type Decoded, type Issue } from "@brr/schema/decode";
import {
  CONTRIBUTOR_ID_MAX,
  ContributorRecordV2,
  type ContributorRecordV2 as Contributor,
} from "@brr/schema/world";
import { injectable } from "inversify";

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

export interface BuilderAdoption {
  readonly ids: ReadonlyMap<number, number>;
  readonly added: ReadonlyArray<Contributor>;
}

export function planBuilderAdoption(
  roster: ReadonlyArray<Contributor>,
  arriving: ReadonlyArray<Contributor>,
): BuilderAdoption {
  const ids = new Map<number, number>();
  const unmatched = new Set(roster);
  for (const sameColor of [true, false]) {
    for (const { id, name, color } of arriving) {
      if (ids.has(id)) continue;
      const known = [...unmatched].find(
        (builder) => builder.name === name && (!sameColor || builder.color === color),
      );
      if (!known) continue;
      unmatched.delete(known);
      ids.set(id, known.id);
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
  const used = new Set(roster.map(({ id }) => id));
  let nextId = 0;
  for (const builder of arriving) {
    if (ids.has(builder.id)) continue;
    while (used.has(nextId)) nextId++;
    if (nextId > CONTRIBUTOR_ID_MAX) {
      throw new Error(`this world already has ${CONTRIBUTOR_ID_MAX + 1} builders`);
    }
    const id = nextId++;
    const joined = keepsColor.has(builder)
      ? { ...builder, id }
      : { ...builder, id, color: nextColor(colored) };
    if (!keepsColor.has(builder)) colored.push(joined);
    added.push(joined);
    ids.set(builder.id, id);
  }
  return { ids, added };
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

  adopt(arriving: ReadonlyArray<Contributor>): ReadonlyMap<number, number> {
    const { ids, added } = planBuilderAdoption(this.roster, arriving);
    if (added.length > 0) this.edit([...this.roster, ...added]);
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

  restore(contributors: ReadonlyArray<Contributor>): void {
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
