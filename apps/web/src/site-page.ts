export type SitePage = "app" | "credits" | "about" | "arrivals" | "moved";

const PAGES: ReadonlyArray<SitePage> = ["app", "credits", "about", "arrivals"];

function isPage(page: string | null): page is SitePage {
  return PAGES.some((known) => known === page);
}

export function readSitePage(search: string, home: SitePage): SitePage {
  const page = new URLSearchParams(search).get("page");
  return isPage(page) ? page : home;
}
