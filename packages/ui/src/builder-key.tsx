import type { BuilderKeyView, IBuilderColours } from "@brr/client";
import { useSyncExternalStore } from "react";

export function useBuilderKey(colours: IBuilderColours): BuilderKeyView | null {
  return useSyncExternalStore(
    (listener) => colours.subscribe(listener),
    () => colours.view(),
  );
}

export function BuilderKey({ view }: { readonly view: BuilderKeyView }) {
  return (
    <section className="canvas-key-group builder-key" aria-label="Builders">
      <h2 className="canvas-key-title">Builders</h2>
      <ul>
        {view.map(({ builder, name, colour, models }) => (
          <li key={builder ?? "none"} data-builder={builder ?? "none"}>
            <span
              className="builder-key-swatch"
              aria-hidden="true"
              style={{ background: colour }}
            />
            <span>
              {name} · {models} {models === 1 ? "model" : "models"}
            </span>
          </li>
        ))}
      </ul>
    </section>
  );
}
