import { preloadedLayoutEngine } from "@brr/client/layout-engine-testing";
import {
  BOM_SERVICE,
  BUILDER_COLOURS,
  CONTRIBUTOR_ROSTER,
  EDITOR,
  EDITOR_CAMERA,
  INPUT_CONTROLLER,
  OUTCOMES,
  mainThreadModules,
  PALETTE,
  PANEL_LAYOUT,
  PLAN_SERVICE,
  CLUB_LIBRARY,
  SHOWCASE,
  TRAIN_PLAY,
  type EditorOptions,
  type InputShell,
  type IOutcomes,
  type ShellCommandId,
} from "@brr/client";
import { cleanup, render, screen } from "@testing-library/react";
import { userEvent } from "@testing-library/user-event";
import { Container } from "inversify";
import { createElement, type ReactNode } from "react";
import { afterEach, describe, expect, it } from "vitest";
import { BuildersPanel } from "./builders.tsx";
import { EditorCanvas } from "./editor-canvas.tsx";
import { EditorHud } from "./editor-hud.tsx";
import { Menu } from "./menu.tsx";
import { ShellModeSwitch } from "./shell-mode.tsx";
import { LAYOUT_ID } from "./skip-links.tsx";
import { ShortcutSheet } from "./shortcut-sheet.tsx";
import { useEditorSnapshot } from "./use-editor.ts";
import { useEditorInput } from "./use-editor-input.ts";

const useTestEngine = await preloadedLayoutEngine();

afterEach(cleanup);

const CANVAS_OPTIONS: EditorOptions = {
  api: "webgl2",
  pixelRatio: 1,
  look: { plastic: false, gtao: false, outlines: false, bevel: false, shadows: false, oit: false },
  tier: null,
};

function services() {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  useTestEngine(container);
  return {
    bom: container.get(BOM_SERVICE),
    colours: container.get(BUILDER_COLOURS),
    roster: container.get(CONTRIBUTOR_ROSTER),
    editor: container.get(EDITOR),
    camera: container.get(EDITOR_CAMERA),
    input: container.get(INPUT_CONTROLLER),
    paletteDrag: container.get(PALETTE).drag,
    thumbnails: container.get(PALETTE).thumbnails,
    showcase: container.get(SHOWCASE),
    panels: container.get(PANEL_LAYOUT),
    plans: container.get(PLAN_SERVICE),
    outcomes: container.get(OUTCOMES),
    club: container.get(CLUB_LIBRARY),
    play: container.get(TRAIN_PLAY),
  };
}

function shellFor(
  onShellCommand: (id: ShellCommandId) => void,
  dev = false,
  overlay = false,
): InputShell {
  return {
    runShellCommand: onShellCommand,
    savePicture: () => {},
    overlayOpen: () => overlay,
    devCommands: () => dev,
    closeOverlay: () => {},
    focusLayout: () => {},
  };
}

function Layout({
  onShellCommand = () => {},
  children = null,
  made = services(),
}: {
  readonly onShellCommand?: (id: ShellCommandId) => void;
  readonly children?: ReactNode;
  readonly made?: ReturnType<typeof services>;
}) {
  const { editor, input, paletteDrag, thumbnails, showcase, panels, plans, club } = made;
  const shell = shellFor(onShellCommand);
  function Panel() {
    const snapshot = useEditorSnapshot(editor);
    useEditorInput(input, shell);
    return createElement(
      "div",
      null,
      createElement(EditorCanvas, {
        editor,
        input,
        club,
        showcase,
        paletteDrag,
        options: CANVAS_OPTIONS,
        onFilesDropped: () => {},
      }),
      createElement(EditorHud, { editor, snapshot, panels, plans, thumbnails }),
      children,
    );
  }
  return createElement(Panel);
}

function canvas(): HTMLCanvasElement {
  const found = document.querySelector("canvas");
  if (!found) throw new Error("the editor canvas is not mounted");
  return found;
}

function press(target: Element, key: string, init: KeyboardEventInit = {}): boolean {
  const down = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...init });
  target.dispatchEvent(down);
  const panning = canvas().dataset["space"] !== undefined;
  target.dispatchEvent(new KeyboardEvent("keyup", { key, bubbles: true, ...init }));
  return down.defaultPrevented || panning;
}

function hold(key: string, held: KeyboardEventInit, repeats: number): void {
  for (let i = 0; i <= repeats; i++) {
    document.body.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        repeat: i > 0,
        ...held,
      }),
    );
  }
}

function taken(control: HTMLElement, key: string): boolean {
  control.focus();
  return press(control, key);
}

function byRole(role: string, name: string): HTMLElement {
  return screen.getByRole(role, { name });
}

function refusalsFrom(
  outcomes: IOutcomes,
  target: HTMLElement,
  key: string,
  init: KeyboardEventInit = {},
): number {
  const before = outcomes.recent().length;
  press(target, key, init);
  return outcomes.recent().length - before;
}

const MENU_ITEMS = [
  createElement(
    "button",
    { key: "scroll", type: "button", role: "menuitemradio", "aria-checked": false },
    "Scroll: Pan",
  ),
  createElement(
    "button",
    { key: "edges", type: "button", role: "menuitemcheckbox", "aria-checked": false },
    "Show edges",
  ),
];

const CONTROLS = [
  createElement("button", { key: "go", type: "button" }, "Go"),
  createElement("input", { key: "follow", type: "checkbox", "aria-label": "Follow" }),
  createElement("input", { key: "throttle", type: "range", "aria-label": "Throttle" }),
  createElement("a", { key: "about", href: "#about" }, "About"),
  createElement("input", { key: "x", type: "text", "aria-label": "X studs" }),
  createElement(
    "section",
    { key: "dialog", role: "dialog", "aria-label": "Find" },
    createElement("input", { type: "search", "aria-label": "Find a part" }),
  ),
];

describe("editor keys and focused controls", () => {
  it("leaves Space to a focused section summary in the stats drawer, where the layout would otherwise take it for panning", async () => {
    const user = userEvent.setup();
    render(createElement(Layout));
    await user.click(screen.getByText("Stats"));
    const summary = screen.getByRole("group", { name: "Road joins" }).querySelector("summary");
    if (!summary) throw new Error("the Road joins section has no summary");
    expect(press(document.body, " ")).toBe(true);
    summary.focus();
    expect(press(summary, " ")).toBe(false);
  });

  it("keeps Ctrl+S from the browser's own save dialog in a text field and on the layout, even while the editor can't save", () => {
    render(createElement(Layout, null, CONTROLS));
    const field = byRole("textbox", "X studs");
    field.focus();
    expect({
      field: press(field, "s", { ctrlKey: true }),
      layout: press(document.body, "s", { ctrlKey: true }),
    }).toEqual({ field: true, layout: true });
  });

  it("goes back to a field redrawn after a save, but not to one left since with Enter or Escape", async () => {
    const made = services();
    render(createElement(Layout, { made }, CONTROLS));
    const redrawn = async (left: string | null): Promise<string | null> => {
      const field = byRole("textbox", "X studs");
      field.focus();
      made.input.run("save", 0);
      if (left !== null) {
        press(field, left);
        field.blur();
      }
      field.replaceWith(field.cloneNode());
      await Promise.resolve();
      const active = document.activeElement;
      return active === document.body ? null : (active?.getAttribute("aria-label") ?? "unnamed");
    };
    expect({
      stayed: await redrawn(null),
      enter: await redrawn("Enter"),
      escape: await redrawn("Escape"),
    }).toEqual({ stayed: "X studs", enter: null, escape: null });
  });

  it("opens a dialog once for a held ? or Ctrl+K, however many times the key repeats", () => {
    const opened: ShellCommandId[] = [];
    render(createElement(Layout, { onShellCommand: (id) => opened.push(id) }));
    hold("?", { shiftKey: true }, 5);
    hold("k", { ctrlKey: true }, 4);
    expect(opened).toEqual(["show-shortcuts", "open-palette"]);
  });

  it.each([
    { who: "a developer", dev: true, answers: 1 },
    { who: "a builder", dev: false, answers: 0 },
  ])("answers the detail and frame time keys only for a developer: $who", ({ dev, answers }) => {
    const made = services();
    render(createElement(Layout, { made }));
    made.input.setShell(shellFor(() => {}, dev));

    expect(refusalsFrom(made.outcomes, document.body, "l")).toBe(answers);
    expect(refusalsFrom(made.outcomes, document.body, "m")).toBe(answers);
  });

  it("leaves the keys that scroll to the open shortcuts sheet, and still keeps Ctrl+A from selecting the page behind it", () => {
    const made = services();
    render(createElement(Layout, { made }, createElement(ShortcutSheet, { onClose: () => {} })));
    made.input.setShell(shellFor(() => {}, false, true));
    const close = byRole("button", "Close Esc");
    const scrolling = ["ArrowUp", "ArrowDown", "PageUp", "PageDown", "Home", "End"];

    expect({
      keptFromSheet: scrolling.filter((key) => taken(close, key)),
      selectAll: press(close, "a", { ctrlKey: true }),
    }).toEqual({ keptFromSheet: [], selectAll: true });
  });

  it("lets a control reached from the keyboard keep the keys it acts on, and gives the layout every other key", () => {
    render(createElement(Layout, null, CONTROLS));
    const go = byRole("button", "Go");
    const follow = byRole("checkbox", "Follow");
    const throttle = byRole("slider", "Throttle");
    const about = byRole("link", "About");
    expect({
      goSpace: taken(go, " "),
      goEnter: taken(go, "Enter"),
      goHelp: taken(go, "?"),
      followSpace: taken(follow, " "),
      throttleArrow: taken(throttle, "ArrowLeft"),
      aboutEnter: taken(about, "Enter"),
      aboutSpace: taken(about, " "),
    }).toEqual({
      goSpace: false,
      goEnter: false,
      goHelp: true,
      followSpace: false,
      throttleArrow: false,
      aboutEnter: false,
      aboutSpace: true,
    });
  });

  it("leaves Enter and Space to a focused menu item of any kind, so choosing a tool or a scroll setting from a menu by keyboard never reaches an editor command, as Enter on the layout does", () => {
    const made = services();
    render(createElement(Layout, { made }, MENU_ITEMS));
    const scroll = byRole("menuitemradio", "Scroll: Pan");
    const edges = byRole("menuitemcheckbox", "Show edges");
    const refused = (target: HTMLElement, key: string): number => {
      target.focus();
      return refusalsFrom(made.outcomes, target, key);
    };

    expect({
      layoutEnter: refusalsFrom(made.outcomes, canvas(), "Enter"),
      radioEnter: refused(scroll, "Enter"),
      radioSpace: refused(scroll, " "),
      checkboxEnter: refused(edges, "Enter"),
      checkboxSpace: refused(edges, " "),
    }).toEqual({
      layoutEnter: 1,
      radioEnter: 0,
      radioSpace: 0,
      checkboxEnter: 0,
      checkboxSpace: 0,
    });
  });

  it("closes an open menu on Escape or Tab when none of its items can be picked", async () => {
    const user = userEvent.setup();
    const item = { action: "undo", label: "Undo", disabled: true, onSelect: () => {} };
    render(
      createElement(
        Layout,
        null,
        createElement(Menu, { key: "edit", label: "Edit", items: () => [item] }),
      ),
    );
    await user.click(byRole("button", "Edit"));
    const opened = screen.queryByRole("menu") !== null;
    await user.keyboard("{Escape}");
    expect({ opened, open: screen.queryByRole("menu") !== null }).toEqual({
      opened: true,
      open: false,
    });

    await user.click(byRole("button", "Edit"));
    expect(screen.queryByRole("menu")).not.toBeNull();
    await user.tab();
    expect(screen.queryByRole("menu")).toBeNull();

    await user.click(byRole("button", "Edit"));
    expect(screen.queryByRole("menu")).not.toBeNull();
    document.getElementById(LAYOUT_ID)?.focus();
    await user.keyboard("{Escape}");
    expect(screen.queryByRole("menu")).toBeNull();
    expect(document.activeElement).toBe(byRole("button", "Edit"));
  });

  it("gives Space and Enter back to the layout after a menu item is picked with the mouse, though focus returns to the menu's button", async () => {
    const user = userEvent.setup();
    const made = services();
    const picked: string[] = [];
    render(
      createElement(
        Layout,
        { made },
        createElement(Menu, {
          key: "zoom",
          label: "Zoom",
          items: () => [
            { action: "zoom-in", label: "Zoom in", onSelect: () => picked.push("zoom-in") },
          ],
        }),
      ),
    );
    const zoom = screen.getByRole("button", { name: "Zoom" });
    await user.click(zoom);
    await user.click(screen.getByRole("menuitem", { name: "Zoom in" }));

    expect({
      picked,
      focusBack: document.activeElement === zoom,
      spaceToLayout: press(zoom, " "),
      enterRefusals: refusalsFrom(made.outcomes, zoom, "Enter"),
    }).toEqual({ picked: ["zoom-in"], focusBack: true, spaceToLayout: true, enterRefusals: 1 });
  });

  it("gives Space to the layout after Play is pressed from the keyboard", async () => {
    const user = userEvent.setup();
    const made = services();
    render(
      createElement(
        Layout,
        { made },
        createElement(ShellModeSwitch, {
          mode: "build",
          play: made.play.snapshot(),
          onChoose: () => {},
        }),
      ),
    );
    byRole("button", "Play").focus();
    await user.keyboard("{Enter}");
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(press(document.activeElement ?? document.body, " ")).toBe(true);
  });

  it("gives Space, Enter and arrows back to the layout after a control is clicked, so the clicked button never fires again", async () => {
    const user = userEvent.setup();
    let clicks = 0;
    render(
      createElement(
        Layout,
        null,
        createElement("button", { type: "button", onClick: () => clicks++ }, "Forward"),
        createElement("input", { type: "range", "aria-label": "Throttle" }),
      ),
    );
    const forward = byRole("button", "Forward");
    await user.click(forward);
    const spaceTaken = press(forward, " ");
    const enterTaken = press(forward, "Enter");
    await user.keyboard(" ");
    await user.keyboard("{Enter}");
    const throttle = byRole("slider", "Throttle");
    await user.click(throttle);
    const arrowTaken = press(throttle, "ArrowRight");
    await user.tab({ shift: true });
    const tabbedTo = document.activeElement;
    const spaceAfterTab = press(forward, " ");

    expect({
      clicks,
      spaceTaken,
      enterTaken,
      arrowTaken,
      tabbedBack: tabbedTo === forward,
      spaceAfterTab,
    }).toEqual({
      clicks: 1,
      spaceTaken: true,
      enterTaken: true,
      arrowTaken: true,
      tabbedBack: true,
      spaceAfterTab: false,
    });
  });

  it("leaves Enter to a focused swatch, track system or switch button instead of placing on the layout", () => {
    const made = services();
    render(
      createElement(
        Layout,
        { made },
        createElement(
          "button",
          { key: "red", type: "button", role: "radio", "aria-checked": false },
          "Red",
        ),
        createElement(
          "button",
          { key: "follow", type: "button", role: "switch", "aria-checked": false },
          "Follow the train",
        ),
      ),
    );
    const enterRefusals = (control: HTMLElement): number => {
      control.focus();
      return refusalsFrom(made.outcomes, control, "Enter");
    };

    expect({
      layout: enterRefusals(canvas()),
      radio: enterRefusals(byRole("radio", "Red")),
      switch: enterRefusals(byRole("switch", "Follow the train")),
    }).toEqual({ layout: 1, radio: 0, switch: 0 });
  });

  it("keeps undo and redo with nothing to undo from reaching the browser, which would edit the last text field, but leaves a field its own", () => {
    render(createElement(Layout, null, CONTROLS));
    const field = byRole("textbox", "X studs");
    field.focus();

    expect({
      undo: press(canvas(), "z", { ctrlKey: true }),
      redo: press(canvas(), "Z", { ctrlKey: true, shiftKey: true }),
      undoInField: press(field, "z", { ctrlKey: true }),
    }).toEqual({ undo: true, redo: true, undoInField: false });
  });

  it("leaves Enter to a button reached with Tab after it was clicked, though the page has run no timer since the click", () => {
    let clicks = 0;
    render(
      createElement(
        Layout,
        null,
        createElement("button", { type: "button", onClick: () => clicks++ }, "Forward"),
        createElement("input", { type: "range", "aria-label": "Throttle" }),
      ),
    );
    const forward = byRole("button", "Forward");
    const throttle = byRole("slider", "Throttle");
    forward.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    forward.focus();
    forward.dispatchEvent(new PointerEvent("pointerup", { bubbles: true }));
    const enterAfterClick = press(forward, "Enter");
    press(forward, "Tab");
    throttle.focus();
    press(throttle, "Tab", { shiftKey: true });
    forward.focus();
    const enterAfterTab = press(forward, "Enter");

    expect({
      tabbedBack: document.activeElement === forward,
      enterAfterClick,
      enterAfterTab,
    }).toEqual({ tabbedBack: true, enterAfterClick: true, enterAfterTab: false });
  });

  it("keeps Ctrl+A from selecting the page's text anywhere but a text field", async () => {
    const user = userEvent.setup();
    render(createElement(Layout, null, CONTROLS));
    const fromBody = press(document.body, "a", { ctrlKey: true });
    await user.click(byRole("button", "Go"));
    const fromClickedButton = press(byRole("button", "Go"), "a", { ctrlKey: true });
    const field = byRole("textbox", "X studs");
    field.focus();
    const fromField = press(field, "a", { ctrlKey: true });
    expect({ fromBody, fromClickedButton, fromField }).toEqual({
      fromBody: true,
      fromClickedButton: true,
      fromField: false,
    });
  });

  it("sends Ctrl+Z and Ctrl+Shift+Z from a field nobody has typed in since it took focus to the layout's undo and redo, as after Tab leaves a typed table size, and leaves them to a field being typed in or a field of a dialog", async () => {
    const user = userEvent.setup();
    const made = services();
    render(createElement(Layout, { made }, CONTROLS));
    const asked = (target: HTMLElement, init: KeyboardEventInit = {}): string[] => {
      const before = made.outcomes.recent().length;
      press(target, "z", { ctrlKey: true, ...init });
      return made.outcomes
        .recent()
        .slice(before)
        .map((entry) => entry.action.name);
    };
    const field = byRole("textbox", "X studs");
    field.focus();
    const untouched = [...asked(field), ...asked(field, { shiftKey: true })];
    await user.type(field, "4");
    const typedIn = asked(field);
    const find = byRole("searchbox", "Find a part");
    find.focus();
    const inDialog = asked(find);
    field.focus();
    const focusedAgain = asked(field);

    expect({ untouched, typedIn, inDialog, focusedAgain }).toEqual({
      untouched: ["Undo", "Redo"],
      typedIn: [],
      inDialog: [],
      focusedAgain: ["Undo"],
    });
  });

  it("takes Ctrl+Z and Cmd+Z for the layout after a choice in a dropdown, but leaves them to a text field and plain letters to the dropdown", async () => {
    const user = userEvent.setup();
    const made = services();
    const owner = createElement(
      "select",
      { key: "owner", "aria-label": "Owner" },
      createElement("option", null, "No owner"),
      createElement("option", null, "Zoe"),
    );
    render(createElement(Layout, { made }, [...CONTROLS, owner]));
    const dropdown = byRole("combobox", "Owner");
    const field = byRole("textbox", "X studs");
    await user.selectOptions(dropdown, "Zoe");
    dropdown.focus();
    const undone = (target: HTMLElement, init: KeyboardEventInit): number =>
      refusalsFrom(made.outcomes, target, "z", init);
    const fromDropdown = {
      ctrl: undone(dropdown, { ctrlKey: true }),
      cmd: undone(dropdown, { metaKey: true }),
      letterLeft: !press(dropdown, "z"),
    };
    field.focus();
    await user.type(field, "4");
    expect({ ...fromDropdown, field: undone(field, { ctrlKey: true }) }).toEqual({
      ctrl: 1,
      cmd: 1,
      letterLeft: true,
      field: 0,
    });
  });

  it("hands the keys back to the layout when Enter or Escape leaves a field, but never out of a dialog", async () => {
    const user = userEvent.setup();
    render(createElement(Layout, null, CONTROLS));
    const field = byRole("textbox", "X studs");
    const focusAfter = async (target: HTMLElement, key: string): Promise<Element | null> => {
      await user.click(target);
      await user.keyboard(key);
      await new Promise((resolve) => setTimeout(resolve, 0));
      return document.activeElement;
    };
    const find = byRole("searchbox", "Find a part");
    expect({
      enter: await focusAfter(field, "4{Enter}"),
      escape: await focusAfter(field, "{Escape}"),
      inDialog: await focusAfter(find, "4{Enter}"),
    }).toEqual({ enter: canvas(), escape: canvas(), inDialog: find });
  });

  it("adds two builders typed one after the other, each with Enter", async () => {
    const user = userEvent.setup();
    const made = services();
    const { roster, colours, editor, bom } = made;
    render(
      createElement(
        Layout,
        { made },
        createElement(BuildersPanel, { roster, colours, editor, bom, readOnly: false }),
      ),
    );
    await user.click(screen.getByText("Builders"));
    await user.click(await screen.findByRole("textbox", { name: "New builder's name" }));
    for (const typed of ["Ada{Enter}", "Ben{Enter}"]) {
      await user.keyboard(typed);
      await new Promise((resolve) => setTimeout(resolve, 0));
    }

    expect(roster.contributors().map((builder) => builder.name)).toEqual(["Ada", "Ben"]);
  });
});

function KeysOnly() {
  const { editor, input } = services();
  const shell = shellFor(() => {});
  function Keys() {
    useEditorInput(input, shell);
    return createElement("span", {
      "data-override": String(editor.snapshot().placementModeOverride),
    });
  }
  return { editor, keys: createElement(Keys) };
}

function send(type: string, init: KeyboardEventInit): void {
  document.body.dispatchEvent(
    new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init }),
  );
}

function movePointer(init: MouseEventInit): void {
  document.body.dispatchEvent(new MouseEvent("pointermove", { bubbles: true, ...init }));
}

describe("holding Alt for the other placement mode", () => {
  it("flips the mode while Alt is held, never for AltGr, follows the pointer's Alt when a key event was missed, and releases on keyup, blur or unmount", () => {
    const { editor, keys } = KeysOnly();
    const { unmount } = render(keys);
    const held = (): boolean => editor.snapshot().placementModeOverride;
    send("keydown", { key: "Alt", altKey: true });
    const altDown = held();
    movePointer({ altKey: true });
    const pointerStillAlt = held();
    send("keyup", { key: "Alt" });
    const released = held();
    send("keydown", { key: "AltGraph", altKey: true, ctrlKey: true });
    movePointer({ altKey: true, ctrlKey: true });
    const altGraph = held();
    send("keyup", { key: "AltGraph" });
    movePointer({ altKey: true });
    const pointerWithAlt = held();
    movePointer({ altKey: false });
    const pointerWithoutAlt = held();
    send("keydown", { key: "Alt", altKey: true });
    window.dispatchEvent(new Event("blur"));
    const blurred = held();
    send("keydown", { key: "Alt", altKey: true });
    unmount();

    expect({
      altDown,
      pointerStillAlt,
      released,
      altGraph,
      pointerWithAlt,
      pointerWithoutAlt,
      blurred,
      unmounted: held(),
    }).toEqual({
      altDown: true,
      pointerStillAlt: true,
      released: false,
      altGraph: false,
      pointerWithAlt: true,
      pointerWithoutAlt: false,
      blurred: false,
      unmounted: false,
    });
  });
});
