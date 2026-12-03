import { mainThreadModules, PANEL_LAYOUT, type IPanelLayout } from "@brr/client";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { Container } from "inversify";
import { createElement, type ReactNode } from "react";
import { jsxs } from "react/jsx-runtime";
import { afterEach, expect, it } from "vitest";
import { SidePanel } from "./side-panel.tsx";

afterEach(cleanup);

function panelLayout(): IPanelLayout {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  return container.get(PANEL_LAYOUT);
}

function shellSection(key: string, child: ReactNode): ReactNode {
  return createElement("div", { key, className: "shell-section" }, child);
}

function fold(name: string): ReactNode {
  return createElement(
    "details",
    { "aria-label": name },
    createElement("summary", null, name),
    createElement("p", null, `${name} body`),
  );
}

it("counts a section whose only content is a fold as folded while that fold is closed, the same as a section that is itself a fold", async () => {
  const { container } = render(
    jsxs(SidePanel, {
      panels: panelLayout(),
      compact: true,
      children: [
        shellSection("world", fold("World")),
        shellSection(
          "parts",
          createElement("section", { "aria-label": "Parts list" }, fold("Parts")),
        ),
      ],
    }),
  );
  const column = container.querySelector(".side-panel");
  const wrapped = container.querySelector('details[aria-label="Parts"]');
  if (!(column instanceof HTMLElement) || !(wrapped instanceof HTMLDetailsElement)) {
    throw new Error("the side panel didn't render its sections");
  }

  await waitFor(() => expect(column.getAttribute("data-sections")).toBe("folded"));
  act(() => {
    wrapped.open = true;
  });
  await waitFor(() => expect(column.getAttribute("data-sections")).toBeNull());
});
