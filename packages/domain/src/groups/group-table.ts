import { decode, type Decoded, type Issue } from "@brr/schema/decode";
import { GROUP_ID_MAX, GroupRecordV2, GroupTableV2 } from "@brr/schema/world";

export type GroupAction = "group" | "ungroup" | "label";

export interface GroupLabels {
  readonly name: string;
  readonly owner: number | null;
}

export interface GroupTagged<M> {
  readonly member: M;
  readonly layer: number;
  readonly group: number | null;
}

export interface GroupRetag<M> {
  readonly member: M;
  readonly layer: number;
  readonly from: number | null;
  readonly to: number | null;
}

export interface GroupMembers<P> {
  readonly placements: ReadonlyArray<GroupTagged<P>>;
  readonly pieces: ReadonlyArray<GroupTagged<number>>;
}

export interface GroupTableChange {
  readonly action: GroupAction;
  readonly groups: ReadonlyArray<number>;
  readonly before: GroupTable;
  readonly after: GroupTable;
}

export interface GroupChange<P> extends GroupTableChange {
  readonly placements: ReadonlyArray<GroupRetag<P>>;
  readonly pieces: ReadonlyArray<GroupRetag<number>>;
}

export interface CreatedGroup {
  readonly table: GroupTable;
  readonly id: number;
}

export interface AdoptedGroups extends CreatedGroup {
  readonly inside: ReadonlyMap<number, number>;
}

export interface CopiedGroups {
  readonly table: GroupTable;
  readonly groups: ReadonlyArray<number>;
  readonly copyOf: (group: number | null) => number | null;
}

const SELECTION = "selection";

function refused<T>(path: string, message: string): Decoded<T> {
  return { ok: false, issues: [{ path, message }] };
}

function groupPath(id: number): string {
  return `group ${id}`;
}

function withParent(record: GroupRecordV2, parent: number | undefined): GroupRecordV2 {
  const { parent: _previous, ...unnested } = record;
  return parent === undefined ? unnested : { ...unnested, parent };
}

function outermostIds(groups: ReadonlyArray<GroupRecordV2>): ReadonlyMap<number, number> {
  const parentOf = new Map(groups.map((group) => [group.id, group.parent]));
  const outermost = new Map<number, number>();
  for (const group of groups) {
    const chain: number[] = [];
    let id = group.id;
    let root = outermost.get(id);
    while (root === undefined) {
      chain.push(id);
      const parent = parentOf.get(id);
      if (parent === undefined) root = id;
      else {
        id = parent;
        root = outermost.get(id);
      }
    }
    for (const visited of chain) outermost.set(visited, root);
  }
  return outermost;
}

function holdingGroups(
  carried: ReadonlyArray<GroupRecordV2>,
  tags: Iterable<number | null>,
): ReadonlyArray<GroupRecordV2> {
  const parentOf = new Map(carried.map((group) => [group.id, group.parent]));
  const holding = new Set<number>();
  for (const tag of tags) {
    let id = tag ?? undefined;
    while (id !== undefined && parentOf.has(id) && !holding.has(id)) {
      holding.add(id);
      id = parentOf.get(id);
    }
  }
  return carried.filter((group) => holding.has(group.id));
}

function freeIdFrom(used: ReadonlySet<number>, from: number): number | null {
  for (let id = from; id <= GROUP_ID_MAX; id++) if (!used.has(id)) return id;
  for (let id = 0; id < from; id++) if (!used.has(id)) return id;
  return null;
}

export class GroupTable {
  static readonly empty: GroupTable = new GroupTable([]);

  private readonly byId: ReadonlyMap<number, GroupRecordV2>;
  private readonly outermostOf: ReadonlyMap<number, number>;

  private constructor(readonly groups: ReadonlyArray<GroupRecordV2>) {
    this.byId = new Map(groups.map((group) => [group.id, group]));
    this.outermostOf = outermostIds(groups);
  }

  static of(groups: unknown, path: string): Decoded<GroupTable> {
    if (groups === undefined) return { ok: true, value: GroupTable.empty };
    const decoded = decode(GroupTableV2, groups, path);
    return decoded.ok ? { ok: true, value: new GroupTable(decoded.value) } : decoded;
  }

  group(id: number): GroupRecordV2 | undefined {
    return this.byId.get(id);
  }

  outermost(id: number): number | undefined {
    return this.outermostOf.get(id);
  }

  created(children: ReadonlyArray<number>, nameFor: (id: number) => string): Decoded<CreatedGroup> {
    for (const child of children) {
      const record = this.byId.get(child);
      if (!record) return this.unlisted(child);
      if (record.parent !== undefined) {
        return refused(groupPath(child), `is inside group ${record.parent}, not outermost`);
      }
    }
    const [id] = this.freeIds(1);
    if (id === undefined) return this.full();
    const record = decode(GroupRecordV2, { id, name: nameFor(id) }, groupPath(id));
    if (!record.ok) return record;
    const nested = new Set(children);
    const rows = this.groups.map((row) => (nested.has(row.id) ? withParent(row, id) : row));
    rows.push(record.value);
    rows.sort((a, b) => a.id - b.id);
    return { ok: true, value: { table: new GroupTable(rows), id } };
  }

  adopted(
    name: string,
    carried: ReadonlyArray<GroupRecordV2>,
    tags: Iterable<number | null>,
  ): Decoded<AdoptedGroups> {
    const kept = holdingGroups(carried, tags);
    const [id, ...copies] = this.freeIds(kept.length + 1);
    if (id === undefined || copies.length < kept.length) return this.full();
    const outer = decode(GroupRecordV2, { id, name }, groupPath(id));
    if (!outer.ok) return outer;
    const inside = new Map(kept.map((group, position) => [group.id, copies[position] ?? id]));
    const rows = [...this.groups, outer.value];
    for (const group of kept) {
      const parent = group.parent === undefined ? id : (inside.get(group.parent) ?? id);
      rows.push({ id: inside.get(group.id) ?? id, name: group.name, parent });
    }
    rows.sort((a, b) => a.id - b.id);
    return { ok: true, value: { table: new GroupTable(rows), id, inside } };
  }

  copiesOf(source: GroupTable, members: Iterable<number | null>): Decoded<CopiedGroups> {
    const copied = new Map<number, GroupRecordV2>();
    for (const member of members) {
      let id = member ?? undefined;
      while (id !== undefined && !copied.has(id)) {
        const record = source.group(id);
        if (!record) return source.unlisted(id);
        copied.set(id, record);
        id = record.parent;
      }
    }
    const used = new Set(this.byId.keys());
    const copy = new Map<number, number>();
    let next = Math.min((this.groups.at(-1)?.id ?? -1) + 1, GROUP_ID_MAX);
    for (const from of copied.keys()) {
      const id = freeIdFrom(used, next);
      if (id === null) {
        return refused("groups", `already use every group id 0-${GROUP_ID_MAX}`);
      }
      used.add(id);
      next = id;
      copy.set(from, id);
    }
    const rows = [...this.groups];
    for (const [from, record] of copied) {
      const id = copy.get(from) ?? from;
      const parent = record.parent === undefined ? undefined : copy.get(record.parent);
      rows.push(withParent({ ...record, id }, parent));
    }
    return {
      ok: true,
      value: {
        table: new GroupTable(rows.toSorted((a, b) => a.id - b.id)),
        groups: [...copy.values()].toSorted((a, b) => a - b),
        copyOf: (group) => (group === null ? null : (copy.get(group) ?? null)),
      },
    };
  }

  relabelled(id: number, labels: GroupLabels): Decoded<GroupTable> {
    const record = this.byId.get(id);
    if (!record) return this.unlisted(id);
    const { owner: _owner, ...unowned } = record;
    const relabelled = decode(
      GroupRecordV2,
      {
        ...unowned,
        name: labels.name.trim(),
        ...(labels.owner === null ? {} : { owner: labels.owner }),
      },
      groupPath(id),
    );
    if (!relabelled.ok) return relabelled;
    const next = relabelled.value;
    return {
      ok: true,
      value: new GroupTable(this.groups.map((row) => (row.id === id ? next : row))),
    };
  }

  dissolved(id: number): Decoded<GroupTable> {
    const record = this.byId.get(id);
    if (!record) return this.unlisted(id);
    const rows = this.groups.flatMap((row) => {
      if (row.id === id) return [];
      return row.parent === id ? [withParent(row, record.parent)] : [row];
    });
    return { ok: true, value: new GroupTable(rows) };
  }

  private unlisted<T>(id: number): Decoded<T> {
    return refused(groupPath(id), "isn't in the group table");
  }

  private full<T>(): Decoded<T> {
    return refused("groups", `already use every group id 0-${GROUP_ID_MAX}`);
  }

  private freeIds(count: number): number[] {
    const above = (this.groups.at(-1)?.id ?? -1) + 1;
    const ids: number[] = [];
    for (let id = above; ids.length < count && id <= GROUP_ID_MAX; id++) ids.push(id);
    for (let id = 0; ids.length < count && id < above; id++) if (!this.byId.has(id)) ids.push(id);
    return ids;
  }
}

function everyTagged<P>(members: GroupMembers<P>): ReadonlyArray<GroupTagged<unknown>> {
  return [...members.placements, ...members.pieces];
}

function outermostOfMembers<P>(
  table: GroupTable,
  members: GroupMembers<P>,
): Decoded<ReadonlySet<number>> {
  const outermost = new Set<number>();
  const issues: Issue[] = [];
  for (const { group } of everyTagged(members)) {
    if (group === null) continue;
    const root = table.outermost(group);
    if (root === undefined)
      issues.push({ path: groupPath(group), message: "isn't in the group table" });
    else outermost.add(root);
  }
  return issues.length > 0 ? { ok: false, issues } : { ok: true, value: outermost };
}

function retagged<M>(
  tagged: ReadonlyArray<GroupTagged<M>>,
  to: (group: number | null) => number | null | undefined,
): GroupRetag<M>[] {
  return tagged.flatMap(({ member, layer, group }) => {
    const next = to(group);
    return next === undefined || next === group ? [] : [{ member, layer, from: group, to: next }];
  });
}

export function groupingChange<P>(
  table: GroupTable,
  members: GroupMembers<P>,
  nameFor: (id: number) => string,
): Decoded<GroupChange<P>> {
  const outermost = outermostOfMembers(table, members);
  if (!outermost.ok) return outermost;
  const loose = everyTagged(members).filter(({ group }) => group === null).length;
  if (outermost.value.size + loose < 2) {
    return refused(SELECTION, "holds one part or group, so there's nothing to group it with");
  }
  const created = table.created([...outermost.value], nameFor);
  if (!created.ok) return created;
  const { id } = created.value;
  const into = (group: number | null): number | undefined => (group === null ? id : undefined);
  return {
    ok: true,
    value: {
      action: "group",
      groups: [id],
      before: table,
      after: created.value.table,
      placements: retagged(members.placements, into),
      pieces: retagged(members.pieces, into),
    },
  };
}

export function ungroupingChange<P>(
  table: GroupTable,
  members: GroupMembers<P>,
): Decoded<GroupChange<P>> {
  const outermost = outermostOfMembers(table, members);
  if (!outermost.ok) return outermost;
  if (outermost.value.size === 0) return refused(SELECTION, "holds no group");
  const dissolving = [...outermost.value].toSorted((a, b) => a - b);
  let after = table;
  for (const id of dissolving) {
    const dissolved = after.dissolved(id);
    if (!dissolved.ok) return dissolved;
    after = dissolved.value;
  }
  const outOf = (group: number | null): number | null | undefined =>
    group !== null && outermost.value.has(group) ? (table.group(group)?.parent ?? null) : undefined;
  return {
    ok: true,
    value: {
      action: "ungroup",
      groups: dissolving,
      before: table,
      after,
      placements: retagged(members.placements, outOf),
      pieces: retagged(members.pieces, outOf),
    },
  };
}

export function relabellingChange<P>(
  table: GroupTable,
  id: number,
  labels: GroupLabels,
): Decoded<GroupChange<P>> {
  const after = table.relabelled(id, labels);
  if (!after.ok) return after;
  return {
    ok: true,
    value: {
      action: "label",
      groups: [id],
      before: table,
      after: after.value,
      placements: [],
      pieces: [],
    },
  };
}
