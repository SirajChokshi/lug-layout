import type {
  BudgetCost,
  BudgetedItem,
  IBomService,
  IEditor,
  IOwnedParts,
  LibraryBudget,
  OwnedParts,
} from "@brr/client";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { LIBRARY_ID } from "./skip-links.tsx";
import { useOwnedParts } from "./use-owned-parts.ts";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

type ItemCache = Map<string, Promise<BudgetedItem | null>>;

const LibraryBudgetContext = createContext<LibraryBudget | null>(null);

const AFTER_THE_WORLD = "after everything placed in this world";
const REBRICKABLE_PARTS = "counted as Rebrickable parts, with assemblies split into theirs";

function partsText(count: number): string {
  return `${integer.format(count)} ${count === 1 ? "part" : "parts"}`;
}

export function costLabel({ toBuy, unbuyable, left }: BudgetCost): string {
  const buying = toBuy > 0 ? `${integer.format(toBuy)} to buy` : null;
  const missing = unbuyable > 0 ? `${integer.format(unbuyable)} can't be bought` : null;
  if (buying !== null && missing !== null) return `${buying} · ${missing}`;
  if (buying !== null) return buying;
  if (missing !== null) return missing;
  if (left !== null && left > 0) return `${integer.format(left)} left`;
  return "All owned";
}

function costTitle({ parts, toBuy, unbuyable, left }: BudgetCost): string {
  const buying =
    toBuy > 0
      ? `Placing this costs ${partsText(toBuy)} your parts budget no longer has ${AFTER_THE_WORLD}, ${REBRICKABLE_PARTS}`
      : left !== null && left > 0
        ? `Your parts budget has ${partsText(left)} of this left ${AFTER_THE_WORLD}`
        : `Your parts budget still covers all ${partsText(parts)} of this ${AFTER_THE_WORLD}`;
  if (unbuyable === 0) return buying;
  return `${buying}. ${partsText(unbuyable)} of it can't be bought: custom parts or parts the file couldn't resolve`;
}

interface ItemPartsCache {
  readonly editor: IEditor;
  readonly catalog: object;
  readonly trackTools: object;
  readonly known: ItemCache;
}

const ITEM_RETRIES = 3;
const ITEM_RETRY_MS = 1000;

function itemPartsWithRetry(
  budget: LibraryBudget,
  itemId: string,
  retries: number,
): Promise<BudgetedItem | null> {
  return budget
    .itemParts(itemId)
    .catch(() =>
      retries === 0
        ? Promise.reject(new Error(`library item ${itemId} could not be read`))
        : new Promise((resolve) =>
            setTimeout(
              () => resolve(itemPartsWithRetry(budget, itemId, retries - 1)),
              ITEM_RETRY_MS,
            ),
          ),
    );
}

interface LoadedBudget {
  readonly owned: OwnedParts;
  readonly budget: LibraryBudget;
}

function cachedBudget(budget: LibraryBudget, cache: ItemPartsCache): LibraryBudget {
  const { known } = cache;
  return {
    costOf: (item) => budget.costOf(item),
    itemParts: (itemId) => {
      const cached = known.get(itemId);
      if (cached) return cached;
      const loading = itemPartsWithRetry(budget, itemId, ITEM_RETRIES).catch(() => {
        known.delete(itemId);
        return null;
      });
      known.set(itemId, loading);
      return loading;
    },
  };
}

function useLibraryShown(): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const library = document.getElementById(LIBRARY_ID)?.querySelector(".library-body") ?? null;
    if (!library) return;
    const observer = new IntersectionObserver((entries) => {
      const entry = entries[entries.length - 1];
      if (entry) setShown(entry.isIntersecting);
    });
    observer.observe(library);
    return () => observer.disconnect();
  }, []);
  return shown;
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
  const libraryShown = useLibraryShown();
  const revision = useSyncExternalStore(
    (listener) => editor.subscribe(listener),
    () => (libraryShown ? editor.placedPartsRevision() : -1),
  );
  const cache = useMemo<ItemPartsCache>(
    () => ({ editor, catalog, trackTools, known: new Map() }),
    [editor, catalog, trackTools],
  );
  const ledger = useMemo(
    () => (owned === null ? null : service.libraryBudget(editor, owned)),
    [editor, service, owned],
  );
  const [loaded, setLoaded] = useState<LoadedBudget | null>(null);
  const latest = useRef(0);
  useEffect(() => {
    if (!ready || owned === null || ledger === null || revision < 0) return;
    const asked = ++latest.current;
    const frame = requestAnimationFrame(() => {
      ledger.current().then(
        (budget) =>
          latest.current === asked && setLoaded({ owned, budget: cachedBudget(budget, cache) }),
        () => undefined,
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [owned, ready, cache, ledger, revision]);
  const shown = ready && loaded !== null && loaded.owned === owned ? loaded.budget : null;
  return <LibraryBudgetContext value={shown}>{children}</LibraryBudgetContext>;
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
    readonly item: BudgetedItem | null;
  } | null>(null);
  useEffect(() => {
    if (budget === null || itemId === undefined || !shown) return;
    let current = true;
    void budget.itemParts(itemId).then((item) => {
      if (current) setFound({ itemId, item });
    });
    return () => {
      current = false;
    };
  }, [budget, itemId, shown]);
  if (budget === null || found === null || found.itemId !== itemId || !found.item) return null;
  return budget.costOf(found.item);
}

function BudgetMark({ itemId, cost }: { readonly itemId: string; readonly cost: BudgetCost }) {
  return (
    <span
      className="library-budget"
      data-library-budget={itemId}
      data-to-buy={cost.toBuy}
      data-unbuyable={cost.unbuyable}
      data-parts={cost.parts}
      title={costTitle(cost)}
    >
      {costLabel(cost)}
    </span>
  );
}

export function BudgetBadge({ itemId }: { readonly itemId: string | undefined }) {
  const budget = useContext(LibraryBudgetContext);
  const [node, setNode] = useState<HTMLElement | null>(null);
  const cost = useBudgetCost(itemId, useBudgetShown(node));
  if (budget === null || itemId === undefined) return null;
  if (cost === null) return <span ref={setNode} className={BUDGET_ANCHOR} hidden />;
  return <BudgetMark itemId={itemId} cost={cost} />;
}

export function RowBudgetBadge({
  itemId,
  cost,
}: {
  readonly itemId: string | undefined;
  readonly cost: BudgetCost | null;
}) {
  if (itemId === undefined || cost === null) return null;
  return <BudgetMark itemId={itemId} cost={cost} />;
}
