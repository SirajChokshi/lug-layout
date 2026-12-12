import { LIBRARY_PART_CATALOG, type ILibraryPartCatalog } from "@brr/catalog";
import { inject, injectable } from "inversify";
import { idleSlices } from "../edit/idle-time.ts";
import { LibraryPartIndex } from "./library-part-index.ts";

export interface ILibraryPartIndexSource {
  built(): LibraryPartIndex | null;
  prepare(): void;
  index(): Promise<LibraryPartIndex | null>;
}

@injectable()
export class LibraryPartIndexSource implements ILibraryPartIndexSource {
  private current: LibraryPartIndex | null = null;
  private building: Promise<LibraryPartIndex | null> | null = null;
  private wanted = false;
  private wantNow: () => void = () => {};
  private readonly hurry = new Promise<void>((resolve) => {
    this.wantNow = resolve;
  });

  constructor(@inject(LIBRARY_PART_CATALOG) private readonly catalog: ILibraryPartCatalog) {}

  built(): LibraryPartIndex | null {
    return this.current;
  }

  prepare(): void {
    void this.build();
  }

  index(): Promise<LibraryPartIndex | null> {
    this.wanted = true;
    this.wantNow();
    return this.build();
  }

  private build(): Promise<LibraryPartIndex | null> {
    if (this.building === null) {
      const building = this.catalog
        .load()
        .then((list) => (list === null ? null : LibraryPartIndex.inSlices(list, this.pauses())))
        .then((index) => {
          this.current = index;
          return index;
        });
      this.building = building;
      building.catch(() => {
        if (this.building === building) this.building = null;
      });
    }
    return this.building;
  }

  private pauses(): () => Promise<void> {
    const slice = idleSlices();
    return () => (this.wanted ? Promise.resolve() : Promise.race([slice(), this.hurry]));
  }
}
