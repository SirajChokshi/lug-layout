import { PART_BUNDLE_LOADER, type IPartBundleLoader } from "@brr/catalog";
import { inject, injectable } from "inversify";
import { OMR_SETS_LOD, OmrSetIndex } from "./omr-set-index.ts";

export interface IOmrSetIndexSource {
  index(): Promise<OmrSetIndex | null>;
}

@injectable()
export class OmrSetIndexSource implements IOmrSetIndexSource {
  private loading: Promise<OmrSetIndex | null> | null = null;

  constructor(
    @inject(PART_BUNDLE_LOADER) private readonly loader: Pick<IPartBundleLoader, "loadOmrSets">,
  ) {}

  index(): Promise<OmrSetIndex | null> {
    if (this.loading === null) {
      const loading = this.loader
        .loadOmrSets(OMR_SETS_LOD)
        .then((file) => (file === null ? null : new OmrSetIndex(file)));
      this.loading = loading;
      loading.catch(() => {
        if (this.loading === loading) this.loading = null;
      });
    }
    return this.loading;
  }
}
