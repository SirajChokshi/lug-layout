const PICKED_FROM_THE_LIBRARY: unique symbol = Symbol("pickedFromTheLibrary");

export interface LibraryPart {
  readonly [PICKED_FROM_THE_LIBRARY]: true;
  readonly number: string;
}

export function libraryPart(number: string): LibraryPart {
  return { [PICKED_FROM_THE_LIBRARY]: true, number };
}
