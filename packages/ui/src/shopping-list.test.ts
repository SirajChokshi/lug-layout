import type { IPaletteThumbnails, ShoppingGroup, ShoppingList, TrackNeeded } from "@brr/client";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { ShoppingLines } from "./shopping-list.tsx";

afterEach(cleanup);

function line(id: string, label: string, quantity: number) {
  return { key: id, id, label, thumbnail: null, partsEach: 1, quantity };
}

const LAID_TRACK: ShoppingGroup = {
  section: "track",
  lines: [
    line("ldraw:74746", "74746 Train Track 9V Straight", 29),
    line("ldraw:74747", "74747 Train Track 9V Curved", 18),
  ],
};

const MY_JUNCTION: ShoppingGroup = {
  section: "models",
  lines: [{ ...line("my-junction.ldr", "my-junction.ldr", 1), partsEach: 6 }],
};

function needed(total: number, inModels: number): TrackNeeded {
  return {
    kinds: [
      { kind: "straight", quantity: total - 4 },
      { kind: "curve", quantity: 2 },
      { kind: "switch", quantity: 1 },
      { kind: "crossing", quantity: 1 },
    ],
    total,
    inModels,
    unknown: 0,
  };
}

function listOf(groups: ReadonlyArray<ShoppingGroup>, trackNeeded: TrackNeeded): ShoppingList {
  return { asSets: groups, asParts: groups, splitsSets: false, trackNeeded };
}

function countOf(region: HTMLElement): string {
  return region.querySelector("h3 .shopping-count")?.textContent ?? "";
}

it("counts the track a layout needs, models included, apart from the Track lines, which keep their own sum", () => {
  render(
    createElement(ShoppingLines, {
      list: listOf([LAID_TRACK, MY_JUNCTION], needed(53, 6)),
      thumbnails: null,
      shown: true,
      onShow: () => {},
    }),
  );

  expect(countOf(screen.getByRole("region", { name: "Track" }))).toBe("47");
  const track = screen.getByRole("region", { name: "Track needed" });
  expect(countOf(track)).toBe("53 track pieces, including 6 in models");
  expect(within(track).getByText("Crossings").nextElementSibling?.textContent).toBe("1");
});

it("shows the track only a model carries in the track needed, with no empty Track group", () => {
  render(
    createElement(ShoppingLines, {
      list: listOf([MY_JUNCTION], needed(6, 6)),
      thumbnails: null,
      shown: true,
      onShow: () => {},
    }),
  );

  expect(screen.queryByRole("region", { name: "Track" })).toBeNull();
  expect(countOf(screen.getByRole("region", { name: "Track needed" }))).toBe(
    "6 track pieces, including 6 in models",
  );
});

function bricksAndPlates(bricks: number): ShoppingList {
  return listOf(
    [
      {
        section: "parts",
        lines: [line("brick", "Brick", bricks), line("plate", "Plate", 4)],
      },
    ],
    needed(4, 0),
  );
}

it("draws again only the lines whose count an edit changed", () => {
  const drawn: string[] = [];
  const urls = new Map<string, string>();
  vi.spyOn(urls, "get").mockImplementation((id) => {
    drawn.push(id);
    return `blob:${id}`;
  });
  const view = { urls, failed: new Set<string>() };
  const thumbnails: IPaletteThumbnails = {
    subscribe: () => () => {},
    snapshot: () => view,
    request: () => () => {},
  };
  const onShow = vi.fn<(key: string, setsAsParts: boolean) => void>();
  const listed = (list: ShoppingList) =>
    createElement(ShoppingLines, { list, thumbnails, shown: true, onShow });
  const before = bricksAndPlates(2);
  const { rerender } = render(listed(before));
  const first = new Set(drawn.splice(0));
  rerender(listed(before));
  const nothingChanged = drawn.splice(0);
  rerender(listed(bricksAndPlates(3)));

  expect({ first, nothingChanged, changed: new Set(drawn) }).toEqual({
    first: new Set(["brick", "plate"]),
    nothingChanged: [],
    changed: new Set(["brick"]),
  });
  const brick = screen.getByText("Brick").closest("button");
  expect(brick?.textContent).toContain("× 3");
  if (brick) fireEvent.click(brick);
  expect(onShow).toHaveBeenCalledExactlyOnceWith("brick", false);
});
