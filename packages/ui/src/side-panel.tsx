import type { IPanelLayout } from "@brr/client";
import { useEffect, useState, type ReactNode } from "react";
import { Icon } from "./icons/icon.tsx";
import { SIDE_PANEL_ID } from "./skip-links.tsx";
import { usePanelLayout } from "./use-panel-layout.ts";

const SIDE_PANEL_BODY_ID = "side-panel-body";

export function SidePanel({
  panels,
  compact,
  drawerOpen,
  children,
}: {
  readonly panels: IPanelLayout;
  readonly compact: boolean;
  readonly drawerOpen: boolean | null;
  readonly children: ReactNode;
}) {
  const { side } = usePanelLayout(panels);
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const foldable = compact && drawerOpen === null;
  const open = drawerOpen ?? (!foldable || side !== false);
  useEffect(() => {
    if (body === null || !foldable || open) return;
    const unfoldFromHeading = (event: MouseEvent) => {
      const heading = event.target instanceof Element ? event.target.closest("summary") : null;
      const section = heading?.parentElement;
      if (!(section instanceof HTMLDetailsElement)) return;
      event.preventDefault();
      section.open = true;
      panels.setOpen("side", true);
    };
    body.addEventListener("click", unfoldFromHeading, true);
    return () => body.removeEventListener("click", unfoldFromHeading, true);
  }, [body, foldable, open, panels]);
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
      <div id={SIDE_PANEL_BODY_ID} ref={setBody} className="side-panel-body">
        {children}
      </div>
    </aside>
  );
}
