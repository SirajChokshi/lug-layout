import { inject, injectable } from "inversify";
import type { IPlaceableCatalog } from "../catalog/placeable-catalog.ts";
import type { PlayModel } from "../play/play-models.ts";
import { PLACEABLE_CATALOG } from "../tokens.ts";

export interface TallestTrain {
  readonly heightLdu: number;
  readonly model: string;
  readonly label?: string;
  readonly unverified?: ReadonlyArray<string>;
}

function tallestTrain(models: ReadonlyArray<PlayModel>, railPart: string): TallestTrain | null {
  const measured: { tallest: TallestTrain | null } = { tallest: null };
  const unverified = new Set<string>();
  for (const { name, label, model, vehicleTops, catalog } of models) {
    const shown = label || name;
    model.vehicles.forEach((vehicle, v) => {
      const contact = vehicle.railContacts.find((c) => c.railPart === railPart);
      const contacts = contact ? [contact] : vehicle.railContacts;
      const top = vehicleTops[v] ?? Number.NEGATIVE_INFINITY;
      if (contacts.length === 0 || !Number.isFinite(top)) {
        unverified.add(`${shown} (height unavailable)`);
        return;
      }
      for (const { railTopY } of contacts) {
        const heightLdu = top - railTopY;
        if (!Number.isFinite(heightLdu)) {
          unverified.add(`${shown} (height unavailable)`);
          continue;
        }
        if (catalog !== true) unverified.add(`${shown} (imported model)`);
        else if (!contact) unverified.add(`${shown} (not measured on this track)`);
        if (!measured.tallest || heightLdu > measured.tallest.heightLdu) {
          measured.tallest = { heightLdu, model: name, label: shown };
        }
      }
    });
  }
  const { tallest } = measured;
  return tallest && unverified.size > 0 ? { ...tallest, unverified: [...unverified] } : tallest;
}

export interface ITallestTrain {
  current(): TallestTrain | null;
  measure(railPart: string): Promise<TallestTrain | null>;
  invalidate(): void;
}

@injectable()
export class TallestTrainMeter implements ITallestTrain {
  private measured: TallestTrain | null = null;
  private measuring: Promise<TallestTrain | null> | null = null;
  private generation = 0;
  private railPart = "";

  constructor(@inject(PLACEABLE_CATALOG) private readonly catalog: IPlaceableCatalog) {}

  current(): TallestTrain | null {
    return this.measured;
  }

  measure(railPart: string): Promise<TallestTrain | null> {
    if (railPart !== this.railPart) this.invalidate();
    this.railPart = railPart;
    this.measuring ??= this.measureAll(railPart, this.generation);
    return this.measuring;
  }

  invalidate(): void {
    this.generation++;
    this.measuring = null;
  }

  private async measureAll(railPart: string, generation: number): Promise<TallestTrain | null> {
    try {
      const models = await this.catalog.rollingStock();
      if (generation !== this.generation) return await this.measure(this.railPart);
      this.measured = tallestTrain(models, railPart);
      return this.measured;
    } catch (error) {
      if (generation === this.generation) this.measuring = null;
      throw error;
    }
  }
}
