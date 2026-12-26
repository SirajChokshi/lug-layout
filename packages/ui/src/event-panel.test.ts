import { EDITOR, EVENT_DETAILS, LAYOUT_SIZE, mainThreadModules } from "@brr/client";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { Container } from "inversify";
import { createElement } from "react";
import { afterEach, expect, it } from "vitest";
import { EventPanel } from "./event-panel.tsx";

afterEach(cleanup);

function field(label: string): HTMLInputElement {
  const input = screen.getByLabelText(label);
  if (!(input instanceof HTMLInputElement)) throw new Error(`${label} is not an input`);
  return input;
}

function apply(): HTMLButtonElement {
  const button = screen.getByRole("button", { name: "Apply" });
  if (!(button instanceof HTMLButtonElement)) throw new Error("Apply is not a button");
  return button;
}

function openPanel() {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  const editor = container.get(EDITOR);
  const events = container.get(EVENT_DETAILS);
  const panel = (world: number) =>
    createElement(EventPanel, { events, size: container.get(LAYOUT_SIZE), world, editable: true });
  const { container: root, rerender } = render(panel(1));
  const details = root.querySelector("details");
  if (!details) throw new Error("the panel has no details element");
  const fold = (open: boolean) => {
    details.open = open;
    fireEvent(details, new Event("toggle"));
  };
  fold(true);
  return { editor, events, details, fold, showWorld: (world: number) => rerender(panel(world)) };
}

it("drops details typed for one world when another opens", () => {
  const { events, showWorld } = openPanel();
  fireEvent.click(screen.getByRole("button", { name: "Add event details…" }));
  fireEvent.change(field("Title"), { target: { value: "Spring show" } });

  act(() => events.restore(null));
  showWorld(2);

  expect({ title: field("Title").value, applyDisabled: apply().disabled }).toEqual({
    title: "",
    applyDisabled: true,
  });
});

it("keeps typed details while the panel is folded", () => {
  const { fold } = openPanel();
  fireEvent.click(screen.getByRole("button", { name: "Add event details…" }));
  fireEvent.change(field("Title"), { target: { value: "Spring show" } });

  fold(false);
  fold(true);

  expect(field("Title").value).toBe("Spring show");
});

it("applies typed details as one undo step, holds Apply while a field has an issue, and shows the stored details again after undo", () => {
  const { editor, events, details } = openPanel();

  expect(screen.getByText("Nothing placed")).toBeTruthy();
  const quiet = {
    form: screen.queryByRole("form", { name: "Event details" }),
    glance: details.querySelector(".event-glance")?.textContent,
  };
  fireEvent.click(screen.getByRole("button", { name: "Add event details…" }));
  fireEvent.change(field("Title"), { target: { value: "Brickworld 2027" } });
  fireEvent.change(field("Start date"), { target: { value: "2027-06-20" } });
  fireEvent.change(field("End date"), { target: { value: "2027-06-18" } });
  const blocked = {
    issue: screen.getByRole("alert").textContent,
    applyDisabled: apply().disabled,
    event: events.event(),
  };
  fireEvent.change(field("End date"), { target: { value: "2027-06-22" } });
  fireEvent.click(apply());
  const applied = {
    event: events.event(),
    undo: editor.snapshot().history.undo,
    glance: details.querySelector(".event-glance")?.textContent,
    form: screen.queryByRole("form", { name: "Event details" }),
    shown: details.querySelector('[data-detail="endDate"] dd')?.textContent,
  };
  fireEvent.click(screen.getByRole("button", { name: "Edit event details…" }));
  act(() => editor.undo(0));

  expect({ quiet, blocked, applied, title: field("Title").value, event: events.event() }).toEqual({
    quiet: { form: null, glance: "" },
    blocked: {
      issue: "End date comes before the start date.",
      applyDisabled: true,
      event: null,
    },
    applied: {
      event: { title: "Brickworld 2027", startDate: "2027-06-20", endDate: "2027-06-22" },
      undo: "event",
      glance: "Brickworld 2027",
      form: null,
      shown: "2027-06-22",
    },
    title: "",
    event: null,
  });
});
