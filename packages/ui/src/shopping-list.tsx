import {
  SHOPPING_SECTION_LABEL,
  TRACK_KIND_LABEL,
  type IPaletteThumbnails,
  type ShoppingGroup,
  type ShoppingList,
  type TrackNeeded,
} from "@brr/client";
import { useState } from "react";
import { Thumbnail, ThumbnailsContext } from "./thumbnail.tsx";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function quantityOf(group: ShoppingGroup): number {
  return group.lines.reduce((sum, line) => sum + line.quantity, 0);
}

function trackNeededText({ total, inModels }: TrackNeeded): string {
  const pieces = `${integer.format(total)} track ${total === 1 ? "piece" : "pieces"}`;
  return inModels > 0 ? `${pieces}, including ${integer.format(inModels)} in models` : pieces;
}

function TrackKinds({ needed }: { readonly needed: TrackNeeded }) {
  return (
    <section className="shopping-track-needed" aria-label="Track needed">
      <h3>
        Track needed
        <span className="shopping-count" data-track-needed={needed.total}>
          {trackNeededText(needed)}
        </span>
      </h3>
      <ul className="shopping-track-kinds">
        {needed.kinds.map(({ kind, quantity }) => (
          <li key={kind} data-track-kind={kind}>
            <span className="shopping-track-kind">{TRACK_KIND_LABEL[kind]}</span>
            <span className="shopping-quantity">{integer.format(quantity)}</span>
          </li>
        ))}
      </ul>
      {needed.unknown > 0 && (
        <p className="shopping-track-unknown" data-track-unknown={needed.unknown}>
          {integer.format(needed.unknown)} track {needed.unknown === 1 ? "part" : "parts"} of
          unknown kind
        </p>
      )}
    </section>
  );
}

export function ShoppingLines({
  list,
  thumbnails,
  onShow,
}: {
  readonly list: ShoppingList;
  readonly thumbnails: IPaletteThumbnails | null;
  readonly onShow: (key: string, setsAsParts: boolean) => void;
}) {
  const [setsAsParts, showSetsAsParts] = useState(false);
  const groups = setsAsParts ? list.asParts : list.asSets;
  return (
    <ThumbnailsContext value={thumbnails}>
      <div className="shopping-list" data-sets-as-parts={setsAsParts}>
        {list.splitsSets && (
          <label className="shopping-toggle">
            <input
              type="checkbox"
              checked={setsAsParts}
              onChange={(event) => showSetsAsParts(event.target.checked)}
            />
            Show sets as parts
          </label>
        )}
        {groups.length === 0 && <p className="shopping-empty">Nothing is placed here.</p>}
        {list.trackNeeded !== null && <TrackKinds needed={list.trackNeeded} />}
        {groups.map((group) => (
          <section
            key={group.section}
            className="shopping-group"
            data-section={group.section}
            aria-label={SHOPPING_SECTION_LABEL[group.section]}
          >
            <h3>
              {SHOPPING_SECTION_LABEL[group.section]}
              <span className="shopping-count">{integer.format(quantityOf(group))}</span>
            </h3>
            <ul>
              {group.lines.map((line) => (
                <li key={line.key} className="shopping-line" data-line={line.key}>
                  <button
                    type="button"
                    className="shopping-show"
                    title="Select and frame"
                    onClick={() => onShow(line.key, setsAsParts)}
                  >
                    <Thumbnail item={line} />
                    <span className="shopping-name">
                      {line.label}
                      {line.partsEach > 1 && (
                        <span className="shopping-meta">
                          {integer.format(line.partsEach)} parts each
                        </span>
                      )}
                    </span>
                    <span className="shopping-quantity">× {integer.format(line.quantity)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ))}
      </div>
    </ThumbnailsContext>
  );
}
