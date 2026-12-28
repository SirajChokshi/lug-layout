import { fireEvent } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { keepFocusOnRemoval } from "./keep-focus.ts";

let stop = (): void => {};
let pointed: Element | null = null;

beforeEach(() => {
  document.body.innerHTML = `
    <div id="layout" aria-label="Layout" tabindex="-1"></div>
    <section aria-label="Notices"><button id="reload">Reload</button></section>
    <section aria-label="Table types">
      <ul>
        <li id="banquet"><button>Edit banquet</button><button>Remove banquet</button></li>
        <li id="corner"><button>Edit corner</button><button>Remove corner</button></li>
        <li id="end"><button>Edit end</button><button>Remove end</button></li>
      </ul>
    </section>
    <section role="dialog" aria-label="Worlds" tabindex="-1"><button id="retry">Try again</button></section>
  `;
  pointed = null;
  stop = keepFocusOnRemoval(
    (element) => element === pointed,
    () => find("#layout").focus(),
  );
});

afterEach(() => {
  stop();
  document.body.innerHTML = "";
});

function find(selector: string): HTMLElement {
  const found = document.querySelector<HTMLElement>(selector);
  if (found === null) throw new Error(`no ${selector}`);
  return found;
}

function focusedName(): string {
  const { activeElement } = document;
  if (activeElement === document.body) return "nothing";
  return activeElement?.getAttribute("aria-label") ?? activeElement?.textContent ?? "";
}

async function removed(gone: HTMLElement): Promise<string> {
  gone.remove();
  await Promise.resolve();
  await new Promise((resolve) => setTimeout(resolve, 0));
  return focusedName();
}

function afterRemoving(pressed: HTMLElement, gone: HTMLElement): Promise<string> {
  pressed.focus();
  return removed(gone);
}

const removeButton = (row: string): HTMLElement => find(`${row} button:last-child`);

it("moves the keyboard to the next control in the same section when the pressed one goes, the one before at the end, and the layout once the section is gone", async () => {
  expect([
    await afterRemoving(removeButton("#banquet"), find("#banquet")),
    await afterRemoving(removeButton("#end"), find("#end")),
    await afterRemoving(find("#reload"), find("[aria-label='Notices']")),
    await afterRemoving(find("#retry"), find("#retry")),
  ]).toEqual(["Edit corner", "Remove corner", "Layout", "Worlds"]);
});

it("leaves focus alone after a mouse press, and after a field gave it up before it went, but not on a control tabbed back to", async () => {
  const banquet = removeButton("#banquet");
  pointed = banquet;
  const clicked = await afterRemoving(banquet, find("#banquet"));
  removeButton("#corner").focus();
  removeButton("#corner").blur();
  await Promise.resolve();
  const gaveUp = await removed(find("#corner"));
  removeButton("#end").focus();
  fireEvent.pointerDown(find("#layout"));
  const pressedElsewhere = await removed(find("#end"));

  fireEvent.keyDown(document.body);
  const retry = find("#retry");
  pointed = retry;
  retry.focus();
  pointed = null;
  const tabbedBack = await removed(retry);

  expect({ clicked, gaveUp, pressedElsewhere, tabbedBack }).toEqual({
    clicked: "nothing",
    gaveUp: "nothing",
    pressedElsewhere: "nothing",
    tabbedBack: "Worlds",
  });
});
