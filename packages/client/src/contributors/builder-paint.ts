import {
  CONTRIBUTOR_ID_MAX,
  type ContributorRecordV2,
  type GroupRecordV2,
} from "@brr/schema/world";
import { builderOf } from "../bom/builders.ts";

export interface BuilderSwatch {
  readonly index: number;
  readonly code: number;
}

export type BuilderColors = (
  builders: ReadonlyArray<ContributorRecordV2>,
) => ReadonlyArray<BuilderSwatch>;

const NONE = -1;

export class BuilderPaint {
  private on = false;
  private readonly byBuilder: Array<BuilderSwatch | undefined> = [];
  private groups = new Map<number, GroupRecordV2>();
  private followed: ReadonlyArray<GroupRecordV2> | null = null;
  private readonly lookup = { group: (id: number) => this.groups.get(id) };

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

  follow(groups: ReadonlyArray<GroupRecordV2>): void {
    if (groups === this.followed) return;
    this.followed = groups;
    this.groups = new Map(groups.map((group) => [group.id, group]));
  }

  indices(): ReadonlyArray<number> {
    return this.byBuilder.flatMap((swatch) => (swatch ? [swatch.index] : []));
  }

  holder(owner: number | null, group: number | null): number | null {
    return builderOf(owner, group, this.lookup);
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
