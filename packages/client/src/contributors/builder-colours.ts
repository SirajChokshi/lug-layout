import { PLAN_SCENE_BACKEND, type IPlanSceneBackend } from "@brr/render";
import type { ContributorRecordV2 } from "@brr/schema/world";
import { inject, injectable } from "inversify";
import { builderOf, type GroupLookup } from "../bom/builders.ts";
import type { IEditorCamera } from "../camera/editor-camera.ts";
import { standInOwner } from "../edit/plan-chunks.ts";
import { CONTRIBUTOR_ROSTER, EDITOR_CAMERA } from "../tokens.ts";
import type { IContributorRoster } from "./contributor-roster.ts";

export const UNOWNED_COLOUR = "#b9b9b4";

const HEX = 16;
const UNTINTED = 0;
const LEAST_CAPACITY = 256;

export interface BuilderKeyRow {
  readonly builder: number | null;
  readonly name: string;
  readonly colour: string;
  readonly models: number;
}

export type BuilderKeyView = ReadonlyArray<BuilderKeyRow>;

interface OwnedModel {
  readonly id: number;
  readonly handle: { readonly owner: number | null; readonly group: number | null };
}

export interface BuilderLayout {
  modelsVersion(): number;
  models(): ReadonlyArray<OwnedModel>;
  groups(): GroupLookup;
}

export interface IBuilderColours {
  wanted(): boolean;
  show(wanted: boolean): void;
  view(): BuilderKeyView | null;
  subscribe(listener: () => void): () => void;
  follow(layout: BuilderLayout): void;
  refresh(): void;
}

function packed(colour: string): number {
  return Number.parseInt(colour.slice(1), HEX) + 1;
}

@injectable()
export class BuilderColours implements IBuilderColours {
  private readonly listeners = new Set<() => void>();
  private layout: BuilderLayout | null = null;
  private on = false;
  private painted = false;
  private tints = new Uint32Array(0);
  private paintedVersion = -1;
  private paintedGroups: GroupLookup | null = null;
  private paintedRoster: ReadonlyArray<ContributorRecordV2> | null = null;
  private key: BuilderKeyView | null = null;
  private shown: BuilderKeyView | null = null;

  constructor(
    @inject(EDITOR_CAMERA) private readonly camera: Pick<IEditorCamera, "planLduPerPx">,
    @inject(CONTRIBUTOR_ROSTER) private readonly roster: Pick<IContributorRoster, "contributors">,
    @inject(PLAN_SCENE_BACKEND) private readonly plan: Pick<IPlanSceneBackend, "setOwnerTints">,
  ) {}

  wanted(): boolean {
    return this.on;
  }

  show(wanted: boolean): void {
    if (wanted === this.on) return;
    this.on = wanted;
    this.changed();
  }

  view(): BuilderKeyView | null {
    return this.shown;
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  follow(layout: BuilderLayout): void {
    this.layout = layout;
  }

  tintOf(owner: number): number | null {
    const tint = this.tints[owner] ?? UNTINTED;
    return tint === UNTINTED ? null : tint - 1;
  }

  refresh(): void {
    const { layout } = this;
    const roster = this.roster.contributors();
    if (layout && this.on && roster.length > 0) this.paint(layout, roster);
    else this.clear();
    const shown = this.camera.planLduPerPx() === null ? null : this.key;
    if (shown === this.shown) return;
    this.shown = shown;
    this.changed();
  }

  private clear(): void {
    if (!this.painted) return;
    this.painted = false;
    this.key = null;
    this.paintedVersion = -1;
    this.paintedGroups = null;
    this.paintedRoster = null;
    this.tints.fill(UNTINTED);
    this.plan.setOwnerTints(null);
  }

  private paint(layout: BuilderLayout, roster: ReadonlyArray<ContributorRecordV2>): void {
    const version = layout.modelsVersion();
    const groups = layout.groups();
    if (
      version === this.paintedVersion &&
      groups === this.paintedGroups &&
      roster === this.paintedRoster
    ) {
      return;
    }
    this.paintedVersion = version;
    this.paintedGroups = groups;
    this.paintedRoster = roster;
    const repaint = this.paintModels(layout.models(), groups, roster);
    if (repaint || !this.painted) this.plan.setOwnerTints(this);
    this.painted = true;
  }

  private paintModels(
    models: ReadonlyArray<OwnedModel>,
    groups: GroupLookup,
    roster: ReadonlyArray<ContributorRecordV2>,
  ): boolean {
    const colours = new Map(roster.map(({ id, color }) => [id, packed(color)]));
    const unowned = packed(UNOWNED_COLOUR);
    const tally = new Map<number | null, number>();
    let repaint = false;
    for (const { id, handle } of models) {
      const builder = builderOf(handle.owner, handle.group, groups);
      tally.set(builder, (tally.get(builder) ?? 0) + 1);
      const tint = (builder === null ? undefined : colours.get(builder)) ?? unowned;
      const at = standInOwner(id);
      this.reserve(at + 1);
      const before = this.tints[at] ?? UNTINTED;
      if (before === tint) continue;
      this.tints[at] = tint;
      if (before !== UNTINTED) repaint = true;
    }
    const unownedModels = tally.get(null) ?? 0;
    this.key = [
      ...roster.map(({ id, name, color }) => ({
        builder: id,
        name,
        colour: color,
        models: tally.get(id) ?? 0,
      })),
      ...(unownedModels === 0
        ? []
        : [{ builder: null, name: "No owner", colour: UNOWNED_COLOUR, models: unownedModels }]),
    ];
    return repaint;
  }

  private reserve(length: number): void {
    if (length <= this.tints.length) return;
    const grown = new Uint32Array(Math.max(length, 2 * this.tints.length, LEAST_CAPACITY));
    grown.set(this.tints);
    this.tints = grown;
  }

  private changed(): void {
    for (const listener of this.listeners) listener();
  }
}
