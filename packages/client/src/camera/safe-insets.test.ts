import { expect, it } from "vitest";
import { PANEL_GAP_PX, safeInsets, type ScreenRect } from "./safe-insets.ts";

const WIDTH_PX = 1600;
const HEIGHT_PX = 900;

function rect(left: number, top: number, width: number, height: number): ScreenRect {
  return { left, top, right: left + width, bottom: top + height };
}

const HUD = rect(12, 12, 420, 330);
const LIBRARY = rect(12, 12, 420, 804);
const LIBRARY_TOGGLE = rect(0, 60, 77, 25);
const FOLDED_SIDE_PANEL = rect(WIDTH_PX - 193, 60, 193, 94);
const SIDE_PANEL = rect(1228, 12, 360, 804);
const VIEW_BAR = rect(576, 12, 448, 37);
const FOOTER = rect(0, 828, 1600, 72);
const TOOL_HUD = rect(560, 752, 480, 60);

it("pushes each editor panel back to the screen edge it sits against", () => {
  expect(safeInsets(WIDTH_PX, HEIGHT_PX, [LIBRARY, SIDE_PANEL, VIEW_BAR, FOOTER])).toEqual({
    left: LIBRARY.right + PANEL_GAP_PX,
    top: VIEW_BAR.bottom + PANEL_GAP_PX,
    right: WIDTH_PX - SIDE_PANEL.left + PANEL_GAP_PX,
    bottom: HEIGHT_PX - FOOTER.top + PANEL_GAP_PX,
  });
});

it("keeps framed content clear of a floating tool HUD above the footer", () => {
  const withoutHud = safeInsets(WIDTH_PX, HEIGHT_PX, [HUD, SIDE_PANEL, VIEW_BAR, FOOTER]);
  const withHud = safeInsets(WIDTH_PX, HEIGHT_PX, [HUD, SIDE_PANEL, VIEW_BAR, FOOTER, TOOL_HUD]);

  expect(withHud).toEqual({ ...withoutHud, bottom: HEIGHT_PX - TOOL_HUD.top + PANEL_GAP_PX });
});

it("reserves no strip for a panel tucked into a corner, such as the folded library's toggle or a right column folded to its headers", () => {
  const edgePanels = [VIEW_BAR, FOOTER];

  expect(
    safeInsets(WIDTH_PX, HEIGHT_PX, [...edgePanels, LIBRARY_TOGGLE, FOLDED_SIDE_PANEL]),
  ).toEqual(safeInsets(WIDTH_PX, HEIGHT_PX, edgePanels));
});

it("keeps framed content clear of a tool HUD bar spanning a phone's width above its footer", () => {
  const phone = { width: 393, height: 852 };
  const chrome = rect(0, 0, phone.width, 60);
  const footer = rect(0, 830, phone.width, 22);
  const hudBar = rect(0, 766, phone.width, 64);

  expect(safeInsets(phone.width, phone.height, [chrome, footer, hudBar])).toEqual({
    left: 0,
    top: chrome.bottom + PANEL_GAP_PX,
    right: 0,
    bottom: phone.height - hudBar.top + PANEL_GAP_PX,
  });
});

it("keeps framed content clear of a tool HUD docked from the screen's left edge once the library folds away, and reserves no strip down the left for it", () => {
  const chrome = rect(0, 0, WIDTH_PX, 60);
  const sidePanel = rect(1280, 60, 320, 818);
  const dockedHud = rect(0, 812, sidePanel.left, 66);
  const footer = rect(0, 878, WIDTH_PX, 22);

  expect(safeInsets(WIDTH_PX, HEIGHT_PX, [chrome, sidePanel, dockedHud, footer])).toEqual({
    left: 0,
    top: chrome.bottom + PANEL_GAP_PX,
    right: WIDTH_PX - sidePanel.left + PANEL_GAP_PX,
    bottom: HEIGHT_PX - dockedHud.top + PANEL_GAP_PX,
  });
});

it("ignores panels that are hidden and have no size", () => {
  expect(safeInsets(WIDTH_PX, HEIGHT_PX, [rect(700, 400, 0, 0)])).toEqual({
    left: 0,
    top: 0,
    right: 0,
    bottom: 0,
  });
});
