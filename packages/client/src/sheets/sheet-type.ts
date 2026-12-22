import type { TextAnchor, TextStyle } from "./draw-list.ts";
import type { PaperSize } from "./paper.ts";
import { FINE_MM, SMALL_MM, TEXT_MM, TITLE_MM, textStyle } from "./sheet-paints.ts";

const A4_SHORT_MM = 210;
const PRINTED_TYPE = 7 / 6;
const TYPE_GROWTH_WITH_PAPER = 1 / 4;

export interface TypeOptions {
  readonly bold?: boolean;
  readonly anchor?: TextAnchor;
  readonly halo?: boolean;
}

export class SheetType {
  static readonly ACTUAL = new SheetType(1);

  static forPaper(paper: PaperSize): SheetType {
    return new SheetType(
      PRINTED_TYPE * Math.max(1, paper.shortMm / A4_SHORT_MM) ** TYPE_GROWTH_WITH_PAPER,
    );
  }

  private constructor(readonly scale: number) {}

  get titleMm(): number {
    return this.mm(TITLE_MM);
  }

  get textMm(): number {
    return this.mm(TEXT_MM);
  }

  get smallMm(): number {
    return this.mm(SMALL_MM);
  }

  get fineMm(): number {
    return this.mm(FINE_MM);
  }

  mm(baseMm: number): number {
    return baseMm * this.scale;
  }

  style(baseMm: number, options: TypeOptions = {}): TextStyle {
    return textStyle(this.mm(baseMm), options);
  }
}
