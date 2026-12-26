import { cleanup, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { ShortcutSheet } from "./shortcut-sheet.tsx";

afterEach(cleanup);

function rows(dev: boolean): ReadonlyMap<string, string> {
  const { container, unmount } = render(createElement(ShortcutSheet, { dev, onClose: () => {} }));
  const listed = new Map(
    Array.from(container.querySelectorAll("[data-command]"), (row) => [
      row.querySelector("dt")?.textContent ?? "",
      Array.from(row.querySelectorAll("kbd"), (key) => key.textContent).join(" "),
    ]),
  );
  unmount();
  return listed;
}

it("lists the four directions of a move as one row, and the developer commands only for developers", () => {
  const shown = rows(false);
  const forDevelopers = rows(true);

  expect({
    nudge: [...shown].filter(([title]) => title.startsWith("Nudge")),
    farCursor: shown.get("Move the cursor 8 studs"),
    camera: [...shown].filter(([title]) => /^(Pan|Orbit|Tilt)/.test(title)),
    developerOnly: [...forDevelopers.keys()].filter((title) => !shown.has(title)),
  }).toEqual({
    nudge: [["Nudge (with a selection)", "← → ↑ ↓"]],
    farCursor: "Shift ← → ↑ ↓",
    camera: [
      ["Pan (in Play and Showcase)", "← → ↑ ↓"],
      ["Orbit (in Play and Showcase, or with a selection)", "Shift ← → ↑ ↓"],
    ],
    developerOnly: ["Cycle detail tier", "Measure frame time"],
  });
});
