import type { IPanelLayout } from "@brr/client";
import type { ReactNode } from "react";
import { CanvasRevealContext } from "./canvas-reveal.ts";
import { Icon } from "./icons/icon.tsx";
import { SIDE_PANEL_ID } from "./skip-links.tsx";
import { usePanelLayout } from "./use-panel-layout.ts";

const SIDE_PANEL_BODY_ID = "side-panel-body";

export function SidePanel({
  panels,
  compact,
  drawerOpen,
  onRevealCanvas,
  tip,
  children,
}: {
  readonly panels: IPanelLayout;
  readonly compact: boolean;
  readonly drawerOpen: boolean | null;
  readonly onRevealCanvas: () => void;
  readonly tip?: ReactNode;
  readonly children: ReactNode;
}) {
  const { side } = usePanelLayout(panels);
  const foldable = compact && drawerOpen === null;
  const open = drawerOpen ?? (!foldable || side !== false);
  return (
    <aside
      id={SIDE_PANEL_ID}
      className="side-panel"
      aria-label="Side panel"
      tabIndex={-1}
      hidden={drawerOpen === false}
      data-open={open}
    >
      {foldable && (
        <header className="side-panel-bar">
          <button
            type="button"
            className="library-toggle"
            data-action="toggle-side-panel"
            aria-expanded={open}
            aria-controls={SIDE_PANEL_BODY_ID}
            title={open ? "Hide panels" : "Show the panels"}
            onClick={() => panels.setOpen("side", !open)}
          >
            <Icon name="sidebar" />
            <span className={open ? "visually-hidden" : undefined}>
              {open ? "Hide the panels" : "Panels"}
            </span>
          </button>
        </header>
      )}
      <div id={SIDE_PANEL_BODY_ID} className="side-panel-body">
        <CanvasRevealContext value={onRevealCanvas}>{children}</CanvasRevealContext>
      </div>
      {tip}
    </aside>
  );
}
