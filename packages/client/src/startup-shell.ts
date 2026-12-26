import type { BundleLod } from "@brr/schema/bundle";

export { BUNDLE_MANIFEST_FILE_PATTERN } from "@brr/schema/bundle-pointer";
export { PANEL_LAYOUT_VERSION } from "@brr/schema/panels";

export const EDITOR_LOD: BundleLod = "standard";
export const PANEL_LAYOUT_STORAGE_KEY = "brr.panels";
export const PRINT_THIS_PAGE = "window.print()";
export const INLINE_HANDLERS: ReadonlyArray<string> = [PRINT_THIS_PAGE];
