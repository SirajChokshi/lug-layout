import { CONTRIBUTOR_ID_MAX, type ContributorRecordV2 } from "@brr/schema/world";

export interface BuilderSwatch {
  readonly index: number;
  readonly code: number;
}

export type BuilderColors = (
  builders: ReadonlyArray<ContributorRecordV2>,
) => ReadonlyArray<BuilderSwatch>;

interface OwnedGroup {
  readonly id: number;
  readonly parent?: number;
  readonly owner?: number;
}

const NONE = -1;

export class BuilderPaint {
  private on = false;
  private readonly byBuilder: Array<BuilderSwatch | undefined> = [];
  private readonly groupOwners = new Map<number, number>();
  private followed: ReadonlyArray<OwnedGroup> | null = null;

  get enabled(): boolean {
    return this.on;
  }

  set(on: boolean, builders: ReadonlyArray<ContributorRecordV2>, colors: BuilderColors): void {
    this.on = on;
    this.byBuilder.length = 0;
    const swatches = on ? colors(builders) : [];
    builders.forEach((builder, i) => {
      if (on && builder.id <= CONTRIBUTOR_ID_MAX) this.byBuilder[builder.id] = swatches[i];
    });
  }

  follow(groups: ReadonlyArray<OwnedGroup>): void {
    if (groups === this.followed) return;
    this.followed = groups;
    this.groupOwners.clear();
    const byId = new Map(groups.map((group) => [group.id, group]));
    for (const group of groups) {
      let at: OwnedGroup | undefined = group;
      for (let depth = 0; at !== undefined && depth <= groups.length; depth++) {
        if (at.owner !== undefined) {
          this.groupOwners.set(group.id, at.owner);
          break;
        }
        at = at.parent === undefined ? undefined : byId.get(at.parent);
      }
    }
  }

  indices(): ReadonlyArray<number> {
    return this.byBuilder.flatMap((swatch) => (swatch ? [swatch.index] : []));
  }

  holder(owner: number | null, group: number | null): number | null {
    if (owner !== null) return owner;
    if (group === null) return null;
    return this.groupOwners.get(group) ?? null;
  }

  swatchOf(owner: number | null, group: number | null): BuilderSwatch | null {
    if (!this.on) return null;
    const holder = this.holder(owner, group);
    if (holder === null) return null;
    return this.byBuilder[holder] ?? null;
  }

  indexOf(owner: number | null, group: number | null): number {
    const swatch = this.swatchOf(owner, group);
    return swatch === null ? NONE : swatch.index;
  }
}

export const UNPAINTED_INDEX = NONE;
