import type { IPanelLayout } from "@brr/client";
import { useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { Icon } from "./icons/icon.tsx";
import { SIDE_PANEL_ID } from "./skip-links.tsx";
import { usePanelLayout } from "./use-panel-layout.ts";

const SIDE_PANEL_BODY_ID = "side-panel-body";

function foldOf(section: Element): HTMLDetailsElement | null {
  if (section instanceof HTMLDetailsElement) return section;
  const only = section.childElementCount === 1 ? section.firstElementChild : null;
  return only instanceof HTMLDetailsElement ? only : null;
}

function everySectionFolded(body: HTMLElement): boolean {
  return [...body.querySelectorAll(":scope > .shell-section:not([hidden]) > :not([hidden])")].every(
    (section) => foldOf(section)?.open === false,
  );
}

function useEverySectionFolded(body: HTMLElement | null): boolean {
  const [folded, setFolded] = useState(false);
  useLayoutEffect(() => {
    if (body === null) return;
    const update = () => setFolded(everySectionFolded(body));
    update();
    const observer = new MutationObserver(update);
    observer.observe(body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ["open", "hidden"],
    });
    return () => observer.disconnect();
  }, [body]);
  return folded;
}

export function SidePanel({
  panels,
  compact,
  children,
}: {
  readonly panels: IPanelLayout;
  readonly compact: boolean;
  readonly children: ReactNode;
}) {
  const { side } = usePanelLayout(panels);
  const [body, setBody] = useState<HTMLDivElement | null>(null);
  const sectionsFolded = useEverySectionFolded(body);
  const open = !compact || side !== false;
  useEffect(() => {
    if (body === null || open) return;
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
  }, [body, open, panels]);
  return (
    <aside
      id={SIDE_PANEL_ID}
      className="side-panel"
      aria-label="Side panel"
      tabIndex={-1}
      data-open={open}
      data-sections={sectionsFolded ? "folded" : undefined}
    >
      {compact && (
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
