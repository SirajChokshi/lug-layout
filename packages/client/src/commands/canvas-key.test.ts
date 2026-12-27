import { describe, expect, it } from "vitest";
import { canvasKey, heldModelJoin, type CanvasKeySource } from "./canvas-key.ts";

const BARE: CanvasKeySource = {
  mode: "select",
  showJoins: true,
  roads: { joinedCells: 0, flushCells: 0, openCells: 0, mismatchedCells: 0 },
  track: { openEnds: 0, gaps: [], held: null, crossings: [] },
  hover: null,
};

function crossing(suggested: number): CanvasKeySource {
  return {
    ...BARE,
    track: { openEnds: 0, gaps: [], held: null, crossings: [{ suggested: 0 }, { suggested }] },
  };
}

function cues(source: CanvasKeySource, shellMode: "build" | "plan" | "play" = "build"): string[] {
  return canvasKey(source, shellMode).flatMap((group) =>
    group.entries.map((entry) => `${group.title}: ${entry.cue}`),
  );
}

function labels(source: CanvasKeySource): string[] {
  return canvasKey(source, "build").flatMap((group) => group.entries.map((entry) => entry.label));
}

describe("canvas key", () => {
  it("shows nothing on a table with no open track ends and no edge marks", () => {
    expect(canvasKey(BARE, "build")).toEqual([]);
  });

  it("names the laid end a held model's own track joins, in words for a model, only while a model is held and joins, and gives the pointer's chip that same entry", () => {
    const withEnds = {
      ...BARE,
      mode: "place" as const,
      track: { openEnds: 2, gaps: [], held: null, crossings: [] },
    };
    const holding = (trackJoins: number) => ({ ...withEnds, hover: { placement: { trackJoins } } });

    expect({
      joining: cues(holding(1)),
      joiningLabels: labels(holding(1)),
      notJoining: cues(holding(0)),
      nothingHeld: cues({ ...holding(1), mode: "select" }),
      byThePointer: [
        holding(1),
        holding(0),
        { ...holding(1), mode: "select" as const },
        { ...holding(1), track: { openEnds: 2, gaps: [], held: {}, crossings: [] } },
      ].map(heldModelJoin),
    }).toEqual({
      joining: ["Track ends: end-open", "Track ends: end-target"],
      joiningLabels: ["Open end", "The end your model joins"],
      notJoining: ["Track ends: end-open"],
      nothingHeld: ["Track ends: end-open"],
      byThePointer: [{ cue: "end-target", label: "The end your model joins" }, null, null, null],
    });
  });

  it("names only the open end while browsing, every track-end mark while laying track or holding a piece, and gaps whenever a gap is drawn", () => {
    const withEnds = { ...BARE, track: { openEnds: 2, gaps: [], held: null, crossings: [] } };

    expect({
      browsing: cues(withEnds),
      laying: cues({ ...withEnds, mode: "track" }),
      holdingAPiece: cues({
        ...withEnds,
        track: { openEnds: 2, gaps: [], held: {}, crossings: [] },
      }),
      browsingAGap: cues({
        ...withEnds,
        track: { openEnds: 2, gaps: [{}], held: null, crossings: [] },
      }),
    }).toEqual({
      browsing: ["Track ends: end-open"],
      laying: [
        "Track ends: end-open",
        "Track ends: end-target",
        "Track ends: end-joinable",
        "Track ends: end-gap",
      ],
      holdingAPiece: [
        "Track ends: end-open",
        "Track ends: end-target",
        "Track ends: end-joinable",
        "Track ends: end-gap",
      ],
      browsingAGap: ["Track ends: end-open", "Track ends: end-gap"],
    });
  });

  it("names each kind of edge mark the table shows, and none when join marks are off or in Play", () => {
    const marked = {
      ...BARE,
      roads: { joinedCells: 4, flushCells: 3, openCells: 2, mismatchedCells: 0 },
    };

    expect({
      shown: cues(marked),
      inPlan: cues(marked, "plan"),
      marksOff: cues({ ...marked, showJoins: false }),
      inPlay: cues(marked, "play"),
    }).toEqual({
      shown: ["Edges: edge-joined", "Edges: edge-flush", "Edges: edge-open"],
      inPlan: ["Edges: edge-joined", "Edges: edge-flush", "Edges: edge-open"],
      marksOff: [],
      inPlay: [],
    });
  });

  it("names no edges until two road edges meet, whether they join or mismatch, or track crosses a road", () => {
    const loose = { joinedCells: 0, flushCells: 3, openCells: 6, mismatchedCells: 0 };

    expect({
      loose: cues({ ...BARE, roads: loose }),
      mismatched: cues({ ...BARE, roads: { ...loose, mismatchedCells: 4 } }),
      crossed: cues({ ...crossing(0), roads: loose }),
    }).toEqual({
      loose: [],
      mismatched: ["Edges: edge-flush", "Edges: edge-open", "Edges: edge-mismatch"],
      crossed: ["Edges: edge-flush", "Edges: edge-open"],
    });
  });

  it("names the suggested ramp corners while a level crossing still has ramps to place, and not once they're all placed or in Play", () => {
    expect({
      suggested: cues(crossing(4)),
      marksOff: cues({ ...crossing(4), showJoins: false }),
      allPlaced: cues(crossing(0)),
      inPlay: cues(crossing(4), "play"),
    }).toEqual({
      suggested: ["Level crossings: ramp-suggested"],
      marksOff: ["Level crossings: ramp-suggested"],
      allPlaced: [],
      inPlay: [],
    });
  });
});
