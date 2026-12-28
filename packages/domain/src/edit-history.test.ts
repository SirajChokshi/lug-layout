import { POSE16_IDENTITY, STUD_LDU, pose16, zeta16 } from "@brr/math";
import type { NoteRecordV2 } from "@brr/schema/world";
import { describe, expect, it } from "vitest";
import {
  EditHistory,
  KEPT_HISTORY_STEPS,
  NO_TRACK_CHANGE,
  type AppliedEdit,
  type HistoryBinding,
  type HistoryNames,
  type ConsistRef,
  type PlacementRef,
  type TrackPieceAt,
} from "./edit-history.ts";
import {
  GroupTable,
  groupingChange,
  ungroupingChange,
  type GroupMembers,
  type GroupTagged,
} from "./groups/group-table.ts";
import { LayerTable } from "./layers/layer-table.ts";
import {
  ConsistLayout,
  consistMembers,
  namedConsist,
  type ConsistPose,
} from "./rail/consist-layout.ts";
import { SLOT_LIVE, World, groupAt, ownerAt } from "./world.ts";
import type { PlacementHandle } from "./world.ts";
import { lcg } from "./random.test-support.ts";

function livePlacements(world: World): string[] {
  const rows: string[] = [];
  for (const view of world.chunks()) {
    for (let slot = 0; slot < view.count; slot++) {
      if (((view.flags[slot] ?? 0) & SLOT_LIVE) === 0) continue;
      rows.push(
        [
          view.refId[slot],
          view.colorId[slot],
          view.x[slot],
          view.z[slot],
          view.yPlates[slot],
          view.rot[slot],
          view.layer[slot],
          groupAt(view, slot) ?? "-",
        ].join(","),
      );
    }
  }
  rows.sort();
  return rows;
}

function liveConsists(layout: ConsistLayout): string[] {
  return layout
    .consists()
    .map(({ pose: { refId, anchor, coupled } }) =>
      [
        refId,
        anchor.track.piece,
        anchor.route,
        anchor.reversed,
        anchor.offsetLdu,
        ...coupled.map((vehicle) => `${vehicle.refId}${vehicle.reversed ? "r" : ""}`),
      ].join(","),
    )
    .toSorted();
}

const POSE = { refId: 1, colorId: 0, x: 0, z: 0, yPlates: 0, rot: 0, layer: 0, group: null };

const TEXT_NOTE: NoteRecordV2 = {
  kind: "text",
  index: 0,
  layer: 1,
  text: "Station",
  x: 0,
  z: 0,
  rot: 0,
  heightStuds: 2,
  color: "#000000",
};

function straightAt(index: number, x: bigint): TrackPieceAt {
  return {
    index,
    piece: 0,
    pose: pose16(zeta16([x, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0),
    yPlates: 0,
    rise: 0,
    layer: 0,
    group: null,
    color: null,
  };
}

function tagged(placement: PlacementRef): GroupTagged<PlacementRef> {
  const { handle } = placement;
  if (!handle?.live) throw new Error("the placement isn't in the world");
  return { member: placement, layer: handle.layer, group: handle.group };
}

function placementsOf(placements: ReadonlyArray<PlacementRef>): GroupMembers<PlacementRef> {
  return { placements: placements.map(tagged), pieces: [] };
}

function groupNamed(id: number): string {
  return `Group ${id + 1}`;
}

class GroupedSession {
  table = GroupTable.empty;

  follow(edit: AppliedEdit | null): AppliedEdit | null {
    if (edit?.groups) this.table = edit.groups.after;
    return edit;
  }

  snapshot(): string {
    return JSON.stringify(this.table.groups);
  }

  outermostOf(placement: PlacementRef): number | null {
    const group = placement.handle?.group ?? null;
    return group === null ? null : (this.table.outermost(group) ?? null);
  }
}

const LATTICE_SPAN = 4096;
const LONG_SESSION_TIMEOUT_MS = 30_000;

describe("EditHistory", () => {
  it("renames a train in place, and undo and redo rename the same train again", () => {
    const world = new World();
    const trains = new ConsistLayout();
    const history = new EditHistory(world, trains);
    const consist = history.placeConsist({
      refId: 3,
      colorId: 1,
      leadReversed: false,
      anchor: {
        track: { kind: "laid", piece: 2, placement: POSE16_IDENTITY, yPlates: 0 },
        route: 0,
        reversed: false,
        offsetLdu: 40,
      },
      coupled: [{ refId: 4, colorId: 0, reversed: true }],
    }).consists[0]?.consist;
    const handle = consist?.handle;
    if (!consist || !handle) throw new Error("the train wasn't placed");
    const standing = handle.pose;
    const seen = (edit: AppliedEdit | null) => ({
      name: handle.pose.name ?? null,
      sameTrain: consist.handle === handle && trains.consists()[0] === handle,
      replaced: edit?.consists.some((change) => change.removed !== null || change.added !== null),
    });
    const renamed = seen(history.replaceConsist(consist, namedConsist(standing, "Ore Runner")));
    const undone = seen(history.undo());
    const redone = seen(history.redo());
    const cleared = seen(history.replaceConsist(consist, namedConsist(handle.pose, "")));
    const clearUndone = seen(history.undo());

    expect({ renamed, undone, redone, cleared, clearUndone }).toEqual({
      renamed: { name: "Ore Runner", sameTrain: true, replaced: false },
      undone: { name: null, sameTrain: true, replaced: false },
      redone: { name: "Ore Runner", sameTrain: true, replaced: false },
      cleared: { name: null, sameTrain: true, replaced: false },
      clearUndone: { name: "Ore Runner", sameTrain: true, replaced: false },
    });
    expect(handle.pose).toEqual({ ...standing, name: "Ore Runner" });
  });

  it(
    "undoes a long session of model, train and coupling edits back to an empty world and redoes it state by state",
    () => {
      const world = new World();
      const trains = new ConsistLayout();
      const history = new EditHistory(world, trains);
      const grouped = new GroupedSession();
      let nested = false;
      const next = lcg(23);
      const placements: PlacementRef[] = [];
      const consists: ConsistRef[] = [];
      const snapshot = () => [
        ...livePlacements(world),
        ...liveConsists(trains),
        grouped.snapshot(),
      ];
      const states: string[][] = [snapshot()];
      for (let step = 0; step < 400; step++) {
        const choice = next() % 9;
        const target = placements[next() % Math.max(1, placements.length)];
        const train = consists[next() % Math.max(1, consists.length)];
        const other = placements[next() % Math.max(1, placements.length)];
        if (choice === 7 && target && other) {
          const outermost = new Set([grouped.outermostOf(target), grouped.outermostOf(other)]);
          const members = placements.filter((placement) =>
            outermost.has(grouped.outermostOf(placement)),
          );
          const change = groupingChange(grouped.table, placementsOf(members), groupNamed);
          if (change.ok) grouped.follow(history.regroup(change.value));
          nested ||= grouped.table.groups.some((group) => group.parent !== undefined);
        } else if (choice === 8 && target && grouped.outermostOf(target) !== null) {
          const outermost = grouped.outermostOf(target);
          const members = placements.filter(
            (placement) => grouped.outermostOf(placement) === outermost,
          );
          const change = ungroupingChange(grouped.table, placementsOf(members));
          if (!change.ok) throw new Error("a placement in a group wasn't ungrouped");
          grouped.follow(history.regroup(change.value));
        } else if (choice === 4) {
          const consist = history.placeConsist({
            refId: next() % 7,
            colorId: 0,
            leadReversed: next() % 2 === 0,
            anchor: {
              track: { kind: "laid", piece: next() % 5, placement: POSE16_IDENTITY, yPlates: 0 },
              route: next() % 2,
              reversed: next() % 2 === 0,
              offsetLdu: next() % 320,
            },
            coupled: [],
          }).consists[0]?.consist;
          if (consist) consists.push(consist);
        } else if (choice === 6 && train?.handle) {
          const { pose } = train.handle;
          const wagon = { refId: next() % 7, colorId: 0, reversed: next() % 2 === 0 };
          history.replaceConsist(train, { ...pose, coupled: [...pose.coupled, wagon] });
        } else if (choice === 5 && train) {
          history.removeConsist(train);
          consists.splice(consists.indexOf(train), 1);
        } else if (choice === 0 || !target) {
          const edit = history.place({
            refId: next() % 11,
            colorId: next() % 16,
            x: ((next() % LATTICE_SPAN) - LATTICE_SPAN / 2) * STUD_LDU,
            z: ((next() % LATTICE_SPAN) - LATTICE_SPAN / 2) * STUD_LDU,
            yPlates: next() % 3,
            rot: next() % 4,
            layer: next() % 5,
            group: null,
          });
          const placement = edit.changes[0]?.placement;
          if (placement) placements.push(placement);
        } else if (choice === 3) {
          history.remove(target);
          placements.splice(placements.indexOf(target), 1);
        } else {
          history.rotate(target);
        }
        if (history.undoDepth === states.length) states.push(snapshot());
      }

      expect(trains.size).toBeGreaterThan(0);
      expect(grouped.table.groups.length).toBeGreaterThan(1);
      expect(nested).toBe(true);
      for (let depth = states.length - 2; depth >= 0; depth--) {
        expect(grouped.follow(history.undo())?.step).toBe("undo");
        expect(snapshot()).toEqual(states[depth]);
      }
      expect(world.size + trains.size).toBe(0);
      expect(history.undo()).toBeNull();

      for (let depth = 1; depth < states.length; depth++) {
        expect(grouped.follow(history.redo())?.step).toBe("redo");
        expect(snapshot()).toEqual(states[depth]);
      }
      expect(history.redo()).toBeNull();
      expect(history.undoDepth).toBe(states.length - 1);
    },
    LONG_SESSION_TIMEOUT_MS,
  );

  it(
    "keeps a moved or coupled train's place among the trains, and undo and redo put every train back in the order they stood, through a long session of placing, moving, coupling, removing, undoing and redoing",
    () => {
      const trains = new ConsistLayout();
      const history = new EditHistory(new World(), trains);
      const next = lcg(57);
      const placed: ConsistRef[] = [];
      const standing = () => trains.consists().map(({ pose }) => pose);
      const placeOf = (train: ConsistRef) =>
        trains.consists().findIndex((handle) => handle === train.handle);
      const anchor = () => ({
        track: {
          kind: "laid" as const,
          piece: next() % 5,
          placement: POSE16_IDENTITY,
          yPlates: 0,
        },
        route: next() % 2,
        reversed: next() % 2 === 0,
        offsetLdu: next() % 320,
      });
      const states = [standing()];
      const walkedTo: ConsistPose[][] = [];
      const stoodThere: ConsistPose[][] = [];
      const strayed: number[] = [];
      const walked = { undo: 0, redo: 0, removedTogether: 0, joined: 0 };
      for (let step = 0; step < 600; step++) {
        const choice = next() % 10;
        const live = placed.filter((train) => train.handle !== null);
        const train = live[next() % Math.max(1, live.length)];
        const other = live[next() % Math.max(1, live.length)];
        if (choice < 3) {
          const stepped = choice === 2 ? history.redo() : history.undo();
          if (stepped) walked[choice === 2 ? "redo" : "undo"] += 1;
          walkedTo.push(standing());
          stoodThere.push(states[history.undoDepth] ?? []);
          continue;
        }
        if (choice === 3 || !train?.handle) {
          const consist = history.placeConsist({
            refId: next() % 7,
            colorId: 0,
            leadReversed: next() % 2 === 0,
            anchor: anchor(),
            coupled: [],
          }).consists[0]?.consist;
          if (consist) placed.push(consist);
        } else if (choice === 4) {
          history.removeConsist(train);
        } else if (choice === 5 && other && other !== train) {
          history.commit("remove", [], NO_TRACK_CHANGE, null, null, null, [
            { consist: train, to: null },
            { consist: other, to: null },
          ]);
          walked.removedTogether += 1;
        } else if (choice === 6 && other?.handle && other !== train) {
          const at = placeOf(other) - (placeOf(train) < placeOf(other) ? 1 : 0);
          const { pose } = other.handle;
          const joined = [...pose.coupled, ...consistMembers(train.handle.pose)];
          history.commit("move", [], NO_TRACK_CHANGE, null, null, null, [
            { consist: train, to: null },
            { consist: other, to: { ...pose, anchor: anchor(), coupled: joined } },
          ]);
          if (placeOf(other) !== at) strayed.push(step);
          walked.joined += 1;
        } else {
          const at = placeOf(train);
          const { pose } = train.handle;
          const wagon = { refId: next() % 7, colorId: 0, reversed: next() % 2 === 0 };
          const coupled = choice === 7 ? [...pose.coupled, wagon] : pose.coupled;
          history.replaceConsist(train, { ...pose, anchor: anchor(), coupled }, "move");
          if (placeOf(train) !== at) strayed.push(step);
        }
        states.length = history.undoDepth;
        states.push(standing());
      }

      expect(trains.size).toBeGreaterThan(1);
      expect(Math.min(...Object.values(walked))).toBeGreaterThan(0);
      expect(strayed).toEqual([]);
      expect(walkedTo).toEqual(stoodThere);
      while (history.undo()) expect(standing()).toEqual(states[history.undoDepth]);
      expect(trains.size).toBe(0);
      while (history.redo()) expect(standing()).toEqual(states[history.undoDepth]);
      expect(history.undoDepth).toBe(states.length - 1);
    },
    LONG_SESSION_TIMEOUT_MS,
  );

  it("reports what each step removed and added so a view can follow the placement", () => {
    const world = new World();
    const history = new EditHistory(world);
    const placed = history.place({ ...POSE, refId: 3, colorId: 2, x: 40, z: -60 });
    const placement = placed.changes[0]?.placement;
    if (!placement) throw new Error("place reported no change");
    const firstHandle = placement.handle;

    const rotated = history.rotate(placement);
    expect(rotated.changes[0]?.removed).toBe(firstHandle);
    expect(rotated.changes[0]?.from?.rot).toBe(0);
    expect(rotated.changes[0]?.to?.rot).toBe(1);
    expect(placement.handle).toBe(rotated.changes[0]?.added);

    const undone = history.undo();
    expect(undone?.kind).toBe("rotate");
    expect(undone?.changes[0]?.to?.rot).toBe(0);
    expect(placement.handle?.rot).toBe(0);
    expect(history.nextRedo()).toEqual({ kind: "rotate" });
  });

  it("keeps a track change as one step beside placements, handing it back reversed on undo and as made on redo", () => {
    const world = new World();
    const history = new EditHistory(world);
    history.place({ refId: 1, colorId: 0, x: 0, z: 0, yPlates: 0, rot: 0, layer: 0, group: null });
    const run = { lift: [], lay: [straightAt(0, 0n), straightAt(1, 16n)] };
    const thrown = { lift: [straightAt(1, 16n)], lay: [{ ...straightAt(1, 16n), piece: 2 }] };

    expect(history.commit("lay-track", [], run).track).toBe(run);
    expect(history.commit("throw-switch", [], thrown).track).toBe(thrown);
    expect(history.nextUndo()).toEqual({ kind: "throw-switch", switches: [1] });
    expect(history.undo()?.track).toEqual({ lift: thrown.lay, lay: thrown.lift });
    expect(history.undo()).toMatchObject({ kind: "lay-track", track: { lift: run.lay, lay: [] } });
    expect(history.nextUndo()?.kind).toBe("place");
    expect(livePlacements(world)).toEqual(["1,0,0,0,0,0,0,-"]);
    expect(history.nextRedo()).toEqual({ kind: "lay-track", pieces: 2, lifted: 0 });
    expect(history.redo()?.track).toBe(run);
    expect(history.redo()?.track).toBe(thrown);
    expect([history.undoDepth, history.redoDepth]).toEqual([3, 0]);
  });

  it("keeps placements, track, a plan change and a new group they join committed together as one step, all undone and redone together", () => {
    const world = new World();
    const history = new EditHistory(world);
    const empty = { regions: [], activePlanId: null, tableTypes: [] };
    const hall = {
      id: "plan-1",
      name: "Hall",
      originChunkX: 0,
      originChunkZ: 0,
      footprint: {
        roomWidthMm: 4000,
        roomDepthMm: 3000,
        rooms: [],
        tables: [],
        obstacles: [],
        aisles: [],
      },
      maxOverhangMm: 0,
      maxReachMm: 750,
    };
    const opened = { regions: [hall], activePlanId: "plan-1", tableTypes: [] };
    const change = { before: empty, after: opened };
    const created = GroupTable.empty.created([], () => "Station kit");
    if (!created.ok) throw new Error("the group wasn't created");
    const { table, id } = created.value;
    const grouping = {
      action: "group" as const,
      groups: [id],
      before: GroupTable.empty,
      after: table,
    };
    const run = { lift: [], lay: [{ ...straightAt(0, 0n), group: id }] };

    const done = history.commit(
      "open-plan",
      [
        {
          placement: null,
          to: { refId: 1, colorId: 2, x: 0, z: 0, yPlates: 0, rot: 0, layer: 0, group: id },
        },
        {
          placement: null,
          to: { refId: 3, colorId: 0, x: 40, z: 60, yPlates: 1, rot: 3, layer: 0, group: id },
        },
      ],
      run,
      change,
      grouping,
    );
    const noRetags = { placements: [], pieces: [] };
    expect(done.plan).toBe(change);
    expect(done.groups).toEqual({ ...grouping, ...noRetags });
    expect(history.nextUndo()).toEqual({
      kind: "open-plan",
      plan: "Hall",
      placements: 2,
      pieces: 1,
    });

    const undone = history.undo();
    expect(undone).toMatchObject({
      track: { lift: run.lay, lay: [] },
      plan: { before: opened, after: empty },
      groups: { before: table, after: GroupTable.empty, ...noRetags },
    });
    expect(livePlacements(world)).toEqual([]);
    expect(history.undoDepth).toBe(0);

    expect(history.redo()).toMatchObject({ track: run, plan: change, groups: grouping });
    expect(livePlacements(world)).toEqual(["1,2,0,0,0,0,0,0", "3,0,40,60,1,3,0,0"]);
  });

  it("keeps a layer change as its own step, named by the layer, handing back the earlier table on undo", () => {
    const history = new EditHistory(new World());
    const created = LayerTable.base.created("Scenery", "parts");
    if (!created.ok) throw new Error("the layer wasn't created");
    const { table, id } = created.value;
    const change = { action: "create", layer: id, before: LayerTable.base, after: table } as const;

    expect(history.layerEdit(change).layers).toBe(change);
    expect(history.nextUndo()).toEqual({ kind: "layer", action: "create", name: "Scenery" });
    expect(history.undo()).toMatchObject({
      kind: "layer",
      step: "undo",
      changes: [],
      layers: { before: table, after: LayerTable.base },
    });
    expect(history.redo()?.layers).toBe(change);
  });

  it("keeps a group change as one step that retags its members where they stand, named by the group, handing back the earlier tags and table on undo", () => {
    const world = new World();
    const history = new EditHistory(world);
    const placements = [0, 40, 80].flatMap(
      (x) =>
        history.place({ refId: 1, colorId: 0, x, z: 0, yPlates: 0, rot: 0, layer: 0, group: null })
          .changes[0]?.placement ?? [],
    );
    const handles = placements.map((placement) => placement.handle);
    const grouping = groupingChange(GroupTable.empty, placementsOf(placements), groupNamed);
    if (!grouping.ok) throw new Error("the placements weren't grouped");
    const piece = { member: 3, layer: 0, from: null, to: 0 };
    const change = { ...grouping.value, pieces: [piece] };

    const done = history.regroup(change);
    const grouped = { tags: placements.map((p) => p.handle?.group), rows: livePlacements(world) };
    const label = history.nextUndo();
    const undone = history.undo();

    expect({ done: done.groups, changes: done.changes, track: done.track }).toEqual({
      done: change,
      changes: [],
      track: { lift: [], lay: [] },
    });
    expect(grouped).toEqual({
      tags: [0, 0, 0],
      rows: ["1,0,0,0,0,0,0,0", "1,0,40,0,0,0,0,0", "1,0,80,0,0,0,0,0"],
    });
    expect(label).toEqual({ kind: "group", action: "group", names: ["Group 1"], members: 4 });
    expect(undone?.groups).toMatchObject({
      before: change.after,
      after: GroupTable.empty,
      placements: placements.map((member) => ({ member, from: 0, to: null })),
      pieces: [{ member: 3, from: 0, to: null }],
    });
    expect(placements.map((placement) => placement.handle)).toEqual(handles);
    expect(livePlacements(world)).toEqual([
      "1,0,0,0,0,0,0,-",
      "1,0,40,0,0,0,0,-",
      "1,0,80,0,0,0,0,-",
    ]);
    expect(history.redo()?.groups).toEqual(change);
  });

  it("refuses a group change that would retag a member on a locked layer, or one tagged other than it says, touching nothing", () => {
    const world = new World();
    const locked = new Set<number>();
    const history = new EditHistory(world, new ConsistLayout(), undefined, {
      isLocked: (layer) => locked.has(layer),
    });
    const placements = [0, 2].flatMap(
      (layer) =>
        history.place({ refId: 1, colorId: 0, x: 0, z: 0, yPlates: 0, rot: 0, layer, group: null })
          .changes[0]?.placement ?? [],
    );
    const grouping = groupingChange(GroupTable.empty, placementsOf(placements), groupNamed);
    if (!grouping.ok) throw new Error("the placements weren't grouped");
    const stale = {
      ...grouping.value,
      placements: grouping.value.placements.map((retag) => ({ ...retag, from: 9 })),
    };
    locked.add(2);
    const before = livePlacements(world);

    expect(() => history.regroup(grouping.value)).toThrow(/layer 2 is locked/u);
    expect(() => history.regroup(stale)).toThrow(/isn't tagged as the edit says/u);
    expect(livePlacements(world)).toEqual(before);
    expect(history.undoDepth).toBe(2);
    locked.clear();
    expect(history.regroup(grouping.value).kind).toBe("group");
  });

  it("refuses to move, turn, remove or add a placement or track piece on a locked layer, touching nothing", () => {
    const world = new World();
    const locked = new Set<number>();
    const history = new EditHistory(world, new ConsistLayout(), undefined, {
      isLocked: (layer) => locked.has(layer),
    });
    const pose = { refId: 1, colorId: 0, x: 0, z: 0, yPlates: 0, rot: 0, layer: 2, group: null };
    const placement = history.place(pose).changes[0]?.placement;
    if (!placement) throw new Error("place reported no change");
    const laid = { ...straightAt(0, 0n), layer: 2 };
    history.commit("lay-track", [], { lift: [], lay: [laid] });
    locked.add(2);
    const before = livePlacements(world);

    expect(() => history.rotate(placement)).toThrow(/layer 2 is locked/u);
    expect(() => history.remove(placement)).toThrow(/layer 2 is locked/u);
    expect(() => history.commit("move", [{ placement, to: { ...pose, layer: 0 } }])).toThrow(
      /layer 2 is locked/u,
    );
    expect(() => history.place({ ...pose, x: 640 })).toThrow(/layer 2 is locked/u);
    expect(() => history.commit("remove", [], { lift: [laid], lay: [] })).toThrow(
      /layer 2 is locked/u,
    );
    expect(() =>
      history.commit("lay-track", [], { lift: [], lay: [{ ...straightAt(1, 16n), layer: 2 }] }),
    ).toThrow(/layer 2 is locked/u);
    expect(livePlacements(world)).toEqual(before);
    expect(history.undoDepth).toBe(2);
    expect(history.place({ ...pose, x: 640, layer: 0 }).changes).toHaveLength(1);
  });

  it("keeps the note change its follower makes for moved placements in the same step, and keeps a note edit as its own step, both reversed on undo", () => {
    const world = new World();
    const label = { id: "note-1", note: TEXT_NOTE };
    const followed = { before: [label], after: [{ ...label, note: { ...TEXT_NOTE, x: 640 } }] };
    const history = new EditHistory(world, new ConsistLayout(), {
      follow: (changes) => (changes.some((change) => change.before !== null) ? followed : null),
    });
    const placed = history.place(POSE);
    const placement = placed.changes[0]?.placement ?? null;

    const moved = history.commit("move", [
      {
        placement,
        to: { refId: 1, colorId: 0, x: 640, z: 0, yPlates: 0, rot: 0, layer: 0, group: null },
      },
    ]);
    const added = { before: followed.after, after: [] };
    const annotated = history.annotate(added);

    expect([placed.notes, moved.notes, annotated.notes]).toEqual([null, followed, added]);
    expect(history.nextUndo()).toEqual({ kind: "note" });
    expect(history.undo()?.notes).toEqual({ before: [], after: followed.after });
    const undoneMove = history.undo();
    expect(undoneMove?.notes).toEqual({ before: followed.after, after: followed.before });
    expect(livePlacements(world)).toEqual(["1,0,0,0,0,0,0,-"]);
    expect(history.redo()?.notes).toBe(followed);
  });

  it("keeps an event edit as its own step among placement edits, handing back the earlier details on undo and the edit on redo", () => {
    const world = new World();
    const history = new EditHistory(world);
    const named = { title: "Spring show" };
    const dated = { title: "Spring show", startDate: "2027-04-10", endDate: "2027-04-11" };
    history.editEvent({ before: null, after: named });
    history.place({ refId: 1, colorId: 0, x: 0, z: 0, yPlates: 0, rot: 0, layer: 0, group: null });
    const change = { before: named, after: dated };

    expect(history.editEvent(change)).toMatchObject({ kind: "event", changes: [], event: change });
    expect(history.nextUndo()).toEqual({ kind: "event" });
    expect(history.undo()?.event).toEqual({ before: dated, after: named });
    expect(history.undo()).toMatchObject({ kind: "place", event: null });
    expect(history.undo()?.event).toEqual({ before: named, after: null });
    expect(livePlacements(world)).toEqual([]);

    expect(history.redo()?.event).toEqual({ before: null, after: named });
    expect(history.redo()?.kind).toBe("place");
    expect(history.redo()?.event).toBe(change);
    expect(livePlacements(world)).toEqual(["1,0,0,0,0,0,0,-"]);
  });

  it("drops the redo branch when a new edit follows an undo", () => {
    const world = new World();
    const history = new EditHistory(world);
    history.place({ refId: 1, colorId: 0, x: 0, z: 0, yPlates: 0, rot: 0, layer: 0, group: null });
    history.place({ ...POSE, refId: 2, x: 640 });
    history.undo();
    history.place({ ...POSE, refId: 3, z: 640 });

    expect(history.redoDepth).toBe(0);
    expect(history.redo()).toBeNull();
    expect(livePlacements(world)).toEqual(["1,0,0,0,0,0,0,-", "3,0,0,640,0,0,0,-"]);
  });

  it("refuses an edit with an invalid pose without touching the world or the history", () => {
    const world = new World();
    const history = new EditHistory(world);
    const placement = history.place(POSE).changes[0]?.placement;
    if (!placement) throw new Error("place reported no change");
    const before = livePlacements(world);

    expect(() =>
      history.commit("remove", [
        { placement, to: null },
        {
          placement: null,
          to: { refId: 2, colorId: 0, x: 0.5, z: 0, yPlates: 0, rot: 0, layer: 0, group: null },
        },
      ]),
    ).toThrow(RangeError);
    expect(() =>
      history.commit("rotate", [
        {
          placement,
          to: { refId: 1, colorId: 0, x: 0, z: 0, yPlates: 0, rot: 4, layer: 0, group: null },
        },
      ]),
    ).toThrow(/quarter turn/u);
    expect(() =>
      history.commit("rotate", [
        {
          placement,
          to: { refId: 1, colorId: 0, x: 0, z: 0, yPlates: 0, rot: 1, layer: 65_536, group: null },
        },
      ]),
    ).toThrow(/not a layer id/u);
    const straight = {
      piece: 0,
      pose: pose16(zeta16([0n, 0n, 0n, 0n, 0n, 0n, 0n, 0n]), 0),
      rise: 0,
      layer: 0,
      group: null,
      color: null,
    };
    expect(() =>
      history.commit("remove", [{ placement, to: null }], {
        lift: [
          { ...straight, index: 3, yPlates: 0 },
          { ...straight, index: 1, yPlates: 0 },
        ],
        lay: [],
      }),
    ).toThrow(/ascending/u);
    expect(() =>
      history.commit("lay-track", [], {
        lift: [],
        lay: [{ ...straight, index: 0, yPlates: 2 ** 15 }],
      }),
    ).toThrow(/int16/u);
    expect(() =>
      history.commit("lay-track", [], {
        lift: [],
        lay: [{ ...straight, index: 0, yPlates: 0, rise: 2 ** 7 }],
      }),
    ).toThrow(/int8/u);
    expect(() =>
      history.commit("lay-track", [], {
        lift: [],
        lay: [{ ...straight, index: 0, yPlates: 0, layer: -1 }],
      }),
    ).toThrow(/not a layer id/u);
    expect(livePlacements(world)).toEqual(before);
    expect(history.undoDepth).toBe(1);
  });

  it("refuses a train pose that can't stand, keeping the train, the undo steps and the redo steps", () => {
    const trains = new ConsistLayout();
    const history = new EditHistory(new World(), trains);
    const pose: ConsistPose = {
      refId: 3,
      colorId: 1,
      leadReversed: false,
      anchor: {
        track: { kind: "laid", piece: 2, placement: POSE16_IDENTITY, yPlates: 0 },
        route: 0,
        reversed: false,
        offsetLdu: 40,
      },
      coupled: [],
    };
    const consist = history.placeConsist(pose).consists[0]?.consist;
    if (!consist) throw new Error("the train wasn't placed");
    history.placeConsist({ ...pose, refId: 4 });
    history.undo();
    const betweenLdu = { ...pose, anchor: { ...pose.anchor, offsetLdu: 0.5 } };

    expect(() => history.replaceConsist(consist, betweenLdu, "move")).toThrow(RangeError);
    expect(() => history.placeConsist(betweenLdu)).toThrow(RangeError);
    expect(trains.consists().map((handle) => handle.pose)).toEqual([pose]);
    expect({ undo: history.undoDepth, redo: history.redoDepth }).toEqual({ undo: 1, redo: 1 });
    expect(history.removeConsist(consist).consists[0]?.from).toEqual(pose);
  });

  it("refuses placements it does not hold in the world", () => {
    const world = new World();
    const history = new EditHistory(world);
    const placement = history.place(POSE).changes[0]?.placement;
    const foreign = new EditHistory(new World()).place(POSE).changes[0]?.placement;
    if (!placement || !foreign) throw new Error("place reported no change");

    expect(() => history.rotate(foreign)).toThrow(/another edit history/u);
    history.undo();
    expect(() => history.remove(placement)).toThrow(/not in the world/u);
    expect(() => history.commit("rotate", [{ placement: { handle: null }, to: null }])).toThrow(
      /another edit history/u,
    );
  });
});

const STRAIGHT = { ...POSE, x: 40, z: -60, rot: 1 };
const labelled = (world: World) =>
  [...world.chunks()].flatMap((view) => {
    const name = world.nameIn(view);
    return Array.from({ length: view.count }, (_, slot) => slot)
      .filter((slot) => ((view.flags[slot] ?? 0) & SLOT_LIVE) !== 0)
      .map(
        (slot) =>
          `${view.x[slot]},${view.z[slot]} ${ownerAt(view, slot) ?? "-"} ${name(slot) ?? "-"}`,
      );
  });

describe("placement names and owners", () => {
  it("keeps a placement's owner and name where it moves and turns, relabels it as one step that undo and redo walk, and refuses a blank or untrimmed name", () => {
    const world = new World();
    const history = new EditHistory(world);
    const placed = history.commit("place", [
      { placement: null, to: { ...STRAIGHT, owner: 3, name: "Maria's straight" } },
    ]);
    const placement = placed.changes[0]?.placement;
    if (!placement) throw new Error("nothing was placed");
    const moved = history.commit("move", [
      { placement, to: { ...STRAIGHT, x: 680, owner: 3, name: "Maria's straight" } },
    ]);
    const afterMove = labelled(world);
    history.rotate(placement);
    const afterTurn = labelled(world);
    const relabelled = history.relabel([{ placement, labels: { owner: 5 } }]);
    const afterRelabel = { kind: relabelled.kind, rows: labelled(world), undo: history.nextUndo() };
    history.undo();
    const undone = labelled(world);
    history.redo();
    const redone = labelled(world);

    expect({ moved: moved.kind, afterMove, afterTurn, afterRelabel, undone, redone }).toEqual({
      moved: "move",
      afterMove: ["680,-60 3 Maria's straight"],
      afterTurn: ["680,-60 3 Maria's straight"],
      afterRelabel: {
        kind: "label",
        rows: ["680,-60 5 -"],
        undo: { kind: "label", trainRename: false },
      },
      undone: ["680,-60 3 Maria's straight"],
      redone: ["680,-60 5 -"],
    });
    expect(() => history.relabel([{ placement, labels: { name: "  " } }])).toThrow(RangeError);
    expect(() => history.relabel([{ placement, labels: { name: " Maria " } }])).toThrow(RangeError);
    expect(labelled(world)).toEqual(["680,-60 5 -"]);
  });
});

function bindingOf(
  handles: ReadonlyArray<PlacementHandle>,
  trains: ConsistLayout,
  history: EditHistory,
): HistoryBinding {
  return {
    placementRef: (handle) => history.adopt(handle),
    consists: () => trains.consists(),
    consistRef: (handle) => history.adoptConsist(handle),
  };
}

describe("kept history", () => {
  const names: HistoryNames = {
    refName: (refId) => `ref-${refId}`,
    refId: (name) => Number(name.slice(4)),
    pieceName: (piece) => `piece-${piece}`,
    pieceIndex: (name) => Number(name.slice(6)),
  };

  it("keeps only the newest 200 steps, dropping the oldest", () => {
    const world = new World();
    const trains = new ConsistLayout();
    const history = new EditHistory(world, trains);
    const extra = 5;
    const handles: PlacementHandle[] = [];
    for (let step = 0; step < KEPT_HISTORY_STEPS + extra; step++) {
      const edit = history.commit("place", [
        {
          placement: null,
          to: {
            refId: 0,
            colorId: 0,
            x: step * STUD_LDU,
            z: 0,
            yPlates: 0,
            rot: 0,
            layer: 0,
            group: null,
          },
        },
      ]);
      const added = edit.changes[0]?.added;
      if (added) handles.push(added);
    }
    history.undo();
    history.undo();
    const live = handles.slice(0, handles.length - 2);
    const kept = history.stored(names, bindingOf(live, trains, history));
    expect(kept).not.toBeNull();
    if (!kept) return;
    expect(kept.done.length + kept.undone.length).toBe(KEPT_HISTORY_STEPS);
    expect(kept.undone).toHaveLength(2);
    expect(kept.done[0]?.changes[0]?.after?.x).toBe(extra * STUD_LDU);
    expect(kept.done.at(-1)?.changes[0]?.after?.x).toBe(
      (KEPT_HISTORY_STEPS + extra - 3) * STUD_LDU,
    );

    const reopened = new EditHistory(world, trains);
    const oversized = { ...kept, done: [...kept.done.slice(0, extra), ...kept.done] };
    expect(reopened.restoreStored(oversized, names, bindingOf(live, trains, reopened))).toBe(true);
    expect(reopened.undoDepth + reopened.redoDepth).toBe(KEPT_HISTORY_STEPS);
    expect(reopened.redoDepth).toBe(2);
  });

  it("finds a named train again after another one was coupled to its front, also in steps an older version kept", () => {
    const anchor = {
      track: { kind: "laid" as const, piece: 0, placement: POSE16_IDENTITY, yPlates: 0 },
      route: 0,
      reversed: false,
      offsetLdu: 40,
    };
    const wagon = { refId: 4, colorId: 0, reversed: false };
    const named = { refId: 4, colorId: 0, leadReversed: false, name: "Night Mail", anchor };
    const world = new World();
    const trains = new ConsistLayout();
    const history = new EditHistory(world, trains);
    const train = history.placeConsist({ ...named, coupled: [] }).consists[0]?.consist;
    if (!train) throw new Error("the train wasn't placed");
    history.replaceConsist(train, {
      refId: 3,
      colorId: 1,
      name: "Night Mail",
      leadReversed: true,
      anchor,
      coupled: [wagon],
    });
    const kept = history.stored(names, bindingOf([], trains, history));
    if (!kept) throw new Error("the steps weren't kept");
    const olderVersion =
      '{"colorId":1,"name":"Night Mail","leadReversed":true,"ref":"ref-3","anchor":{"track":{"kind":"laid","piece":0,"placement":{"position":["0n","0n","0n","0n","0n","0n","0n","0n"],"heading":0},"yPlates":0},"route":0,"reversed":false,"offsetLdu":40},"coupled":[{"colorId":0,"reversed":false,"ref":"ref-4"}]}#0';

    const reopened = [kept, { ...kept, consists: [olderVersion] }].map((stored) => {
      const loaded = new ConsistLayout();
      loaded.add({ ...named, refId: 3, colorId: 1, leadReversed: true, coupled: [wagon] });
      const restoredTo = new EditHistory(world, loaded);
      const restored = restoredTo.restoreStored(stored, names, bindingOf([], loaded, restoredTo));
      restoredTo.undo();
      return { restored, uncoupled: loaded.consists().map(({ pose }) => pose) };
    });
    const undone = { restored: true, uncoupled: [{ ...named, coupled: [] }] };
    expect(reopened).toEqual([undone, undone]);
  });

  it("keeps the edits around a ruler but not the ruler, which isn't saved with the world, and still restores them once a ruler is laid in the reopened world", () => {
    const world = new World();
    const trains = new ConsistLayout();
    const history = new EditHistory(world, trains);
    const ruler = { ax: 0, az: 0, bx: 4 * STUD_LDU, bz: 0 };
    const place = (step: number) => {
      const pose = { x: step * STUD_LDU, z: 0, yPlates: 0, rot: 0, layer: 0, group: null };
      const to = { refId: 0, colorId: 0, ...pose };
      return history.commit("place", [{ placement: null, to }]).changes[0]?.added;
    };
    const first = place(0);
    history.measure({ before: [], after: [ruler] });
    const second = place(1);
    history.measure({ before: [ruler], after: [] });
    if (!first || !second) throw new Error("a placement edit added nothing");
    const live = [first, second];
    const kept = history.stored(names, bindingOf(live, trains, history));
    if (!kept) throw new Error("the history isn't kept");
    expect(kept.done.map(({ kind, serial }) => ({ kind, serial }))).toEqual([
      { kind: "place", serial: 1 },
      { kind: "place", serial: 3 },
    ]);

    const reopened = new EditHistory(world, trains);
    reopened.measure({ before: [], after: [ruler] });
    expect(reopened.revision).toBe(0);
    expect(reopened.restoreStored(kept, names, bindingOf(live, trains, reopened))).toBe(true);
    expect(reopened.undoDepth).toBe(3);
    expect(reopened.nextUndoSerial()).toBe(kept.recorded + 1);
    expect(reopened.undo()?.rulers?.after).toEqual([]);
    expect(reopened.undo()?.changes[0]?.removed).toEqual(second);
  });
});
