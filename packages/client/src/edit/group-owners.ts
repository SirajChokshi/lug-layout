import { builderOf, type GroupLookup } from "../bom/builders.ts";
import type { GroupMemberOwners, GroupOwnership, SelectionMember } from "./selection.ts";
import type { TrackDrawing } from "./track-drawing.ts";

interface Collected {
  readonly owner: number | null;
  readonly inherits: boolean;
  readonly nestedGroup: string | null;
  readonly models: Map<string, number>;
  track: number;
}

interface UnloadedMember {
  readonly owner?: number | undefined;
  readonly group?: number | undefined;
  readonly name?: string | undefined;
}

export function groupOwnership(
  groupId: number,
  members: ReadonlyArray<SelectionMember>,
  groups: GroupLookup & { outermost(id: number): number | undefined },
  drawing: Pick<TrackDrawing, "pieceOwner" | "pieceGroup"> | null,
  unloaded: {
    readonly models: ReadonlyArray<UnloadedMember>;
    readonly track: ReadonlyArray<UnloadedMember>;
  },
): GroupOwnership {
  const collected = new Map<string, Collected>();
  const owners = new Set<number | null>();

  const add = (own: number | null, group: number | null, model: string | null): void => {
    const owner = builderOf(own, group, groups);
    owners.add(owner);
    let nestedGroup: string | null = null;
    if (own === null) {
      let at = group;
      while (at !== null && at !== groupId) {
        const record = groups.group(at);
        if (!record) break;
        if (record.owner !== undefined) {
          nestedGroup = record.name;
          break;
        }
        at = record.parent ?? null;
      }
    }
    const inherits = own === null && nestedGroup === null;
    const key = JSON.stringify([owner, inherits, nestedGroup]);
    let entry = collected.get(key);
    if (!entry) {
      entry = { owner, inherits, nestedGroup, models: new Map(), track: 0 };
      collected.set(key, entry);
    }
    if (model === null) entry.track++;
    else entry.models.set(model, (entry.models.get(model) ?? 0) + 1);
  };

  for (const member of members) {
    if (member.kind === "model") {
      const { handle, placeable } = member.model;
      add(handle.owner, handle.group, handle.name ?? placeable.label);
    } else if (member.kind === "track" && drawing) {
      add(drawing.pieceOwner(member.placement), drawing.pieceGroup(member.placement), null);
    }
  }

  const inside = (record: UnloadedMember): boolean =>
    record.group !== undefined && groups.outermost(record.group) === groupId;
  for (const record of unloaded.models) {
    if (inside(record))
      add(record.owner ?? null, record.group ?? null, record.name ?? "Model that hasn't loaded");
  }
  for (const record of unloaded.track) {
    if (inside(record)) add(record.owner ?? null, record.group ?? null, null);
  }

  const [owner = null] = owners;
  const result: GroupMemberOwners[] = [...collected.values()].map((entry) => ({
    owner: entry.owner,
    inherits: entry.inherits,
    nestedGroup: entry.nestedGroup,
    models: [...entry.models].map(([name, count]) => ({ name, count })),
    track: entry.track,
  }));
  return { owner: owners.size > 1 ? null : owner, mixed: owners.size > 1, members: result };
}
