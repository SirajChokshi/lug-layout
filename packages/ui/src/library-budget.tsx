import type {
  BomLine,
  BudgetCost,
  IBomService,
  IEditor,
  IOwnedParts,
  LibraryBudget,
} from "@brr/client";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useOwnedParts } from "./use-owned-parts.ts";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

type ItemCache = Map<string, Promise<ReadonlyArray<BomLine> | null>>;

const LibraryBudgetContext = createContext<LibraryBudget | null>(null);

function partsText(count: number): string {
  return `${integer.format(count)} ${count === 1 ? "part" : "parts"}`;
}

export function costLabel({ parts, toBuy, left }: BudgetCost): string {
  if (toBuy > 0) return `${integer.format(toBuy)} to buy`;
  if (parts === 1 && left > 0) return `${integer.format(left)} left`;
  return "All owned";
}

function costTitle({ parts, toBuy, left }: BudgetCost): string {
  if (toBuy === 0 && parts === 1 && left > 0) {
    return `Your parts budget has ${partsText(left)} of this left after what is placed`;
  }
  if (toBuy === 0) return `Your parts budget still covers all ${partsText(parts)} of this`;
  return `Placing this costs ${partsText(toBuy)} of its ${integer.format(parts)} that your parts budget no longer has`;
}

interface ItemPartsCache {
  readonly editor: IEditor;
  readonly catalog: object;
  readonly trackTools: object;
  readonly known: ItemCache;
}

function cachedBudget(budget: LibraryBudget, cache: ItemPartsCache): LibraryBudget {
  const { known } = cache;
  return {
    costOf: (lines) => budget.costOf(lines),
    itemParts: (itemId) => {
      const cached = known.get(itemId);
      if (cached) return cached;
      const loading = budget.itemParts(itemId).catch(() => null);
      known.set(itemId, loading);
      void loading.then((lines) => {
        if (lines === null) known.delete(itemId);
      });
      return loading;
    },
  };
}

export function LibraryBudgetProvider({
  editor,
  service,
  ownedParts,
  ready,
  catalog,
  trackTools,
  children,
}: {
  readonly editor: IEditor;
  readonly service: IBomService;
  readonly ownedParts: IOwnedParts;
  readonly ready: boolean;
  readonly catalog: object;
  readonly trackTools: object;
  readonly children: ReactNode;
}) {
  const { owned } = useOwnedParts(ownedParts);
  const revision = useSyncExternalStore(
    (listener) => editor.subscribe(listener),
    () => editor.placedPartsRevision(),
  );
  const cache = useMemo<ItemPartsCache>(
    () => ({ editor, catalog, trackTools, known: new Map() }),
    [editor, catalog, trackTools],
  );
  const [loaded, setLoaded] = useState<LibraryBudget | null>(null);
  useEffect(() => {
    if (!ready || owned === null) return;
    let current = true;
    service.libraryBudget(cache.editor, owned).then(
      (budget) =>
        current &&
        revision === cache.editor.placedPartsRevision() &&
        setLoaded(cachedBudget(budget, cache)),
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [service, owned, ready, cache, revision]);
  return (
    <LibraryBudgetContext value={ready && owned !== null ? loaded : null}>
      {children}
    </LibraryBudgetContext>
  );
}

const BUDGET_LOOKAHEAD = "200px";
const BUDGET_ANCHOR = "library-budget-anchor";

export function useBudgetShown(node: HTMLElement | null): boolean {
  const budget = useContext(LibraryBudgetContext);
  const active = budget !== null;
  const [seen, setSeen] = useState(false);
  useEffect(() => {
    if (seen || !active || node === null) return;
    const watched = node.classList.contains(BUDGET_ANCHOR) ? (node.parentElement ?? node) : node;
    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries.some((entry) => entry.isIntersecting)) return;
        setSeen(true);
        observer.disconnect();
      },
      { rootMargin: BUDGET_LOOKAHEAD },
    );
    observer.observe(watched);
    return () => observer.disconnect();
  }, [seen, active, node]);
  return seen;
}

export function useBudgetCost(itemId: string | undefined, shown: boolean): BudgetCost | null {
  const budget = useContext(LibraryBudgetContext);
  const [found, setFound] = useState<{
    readonly itemId: string;
    readonly lines: ReadonlyArray<BomLine> | null;
  } | null>(null);
  useEffect(() => {
    if (budget === null || itemId === undefined || !shown) return;
    let current = true;
    void budget.itemParts(itemId).then((lines) => {
      if (current) setFound({ itemId, lines });
    });
    return () => {
      current = false;
    };
  }, [budget, itemId, shown]);
  if (budget === null || found === null || found.itemId !== itemId || !found.lines) return null;
  return budget.costOf(found.lines);
}

export function BudgetBadge({ itemId }: { readonly itemId: string | undefined }) {
  const budget = useContext(LibraryBudgetContext);
  const [node, setNode] = useState<HTMLElement | null>(null);
  const cost = useBudgetCost(itemId, useBudgetShown(node));
  if (budget === null || itemId === undefined) return null;
  if (cost === null) return <span ref={setNode} className={BUDGET_ANCHOR} hidden />;
  return (
    <span
      className="library-budget"
      data-library-budget={itemId}
      data-to-buy={cost.toBuy}
      data-parts={cost.parts}
      title={costTitle(cost)}
    >
      {costLabel(cost)}
    </span>
  );
}
