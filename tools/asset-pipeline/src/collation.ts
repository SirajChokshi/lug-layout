const PINNED_COLLATOR = new Intl.Collator("en-US");

export function collate(a: string, b: string): number {
  return PINNED_COLLATOR.compare(a, b);
}
