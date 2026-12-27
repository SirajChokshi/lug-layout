import type { BakeOutcome, BakeRequest, FreshBake } from "@brr/import";
import type { CompilerFlexibleDonors } from "@brr/schema/bundle";

export interface LibraryDelta {
  readonly key: string;
  readonly files: ReadonlyArray<readonly [string, string]>;
  readonly absent: ReadonlyArray<string>;
}

export interface RecordDelta {
  readonly key: string;
  readonly files: ReadonlyArray<readonly [string, Uint8Array]>;
  readonly references: ReadonlyArray<string>;
}

export interface BakeHelperRequest {
  readonly request: BakeRequest;
  readonly library: LibraryDelta;
  readonly records: RecordDelta | null;
  readonly flexibleDonors: CompilerFlexibleDonors | null;
}

export type BakeHelperReply =
  | {
      readonly kind: "settled";
      readonly outcome: BakeOutcome;
      readonly cached: boolean;
      readonly fresh: FreshBake | null;
    }
  | { readonly kind: "threw"; readonly message: string };
