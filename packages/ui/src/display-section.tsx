import {
  DISPLAY_SKIRT_BLACK_SRGB,
  DISPLAY_SKIRT_CREAM_SRGB,
  DISPLAY_SKIRT_GREEN_SRGB,
  DISPLAY_SKIRT_NAVY_SRGB,
  DISPLAY_SKIRT_RED_SRGB,
  DISPLAY_SKIRT_SLATE_SRGB,
  type DisplayStyle,
  type IEditor,
} from "@brr/client";
import { InspectorSection } from "./inspector-section.tsx";

interface SkirtChoice {
  readonly name: string;
  readonly srgb: number | null;
  readonly token: string;
}

const SKIRT_CHOICES: ReadonlyArray<SkirtChoice> = [
  { name: "Slate", srgb: null, token: "--display-skirt-slate" },
  { name: "Black", srgb: DISPLAY_SKIRT_BLACK_SRGB, token: "--display-skirt-black" },
  { name: "Navy", srgb: DISPLAY_SKIRT_NAVY_SRGB, token: "--display-skirt-navy" },
  { name: "Red", srgb: DISPLAY_SKIRT_RED_SRGB, token: "--display-skirt-red" },
  { name: "Green", srgb: DISPLAY_SKIRT_GREEN_SRGB, token: "--display-skirt-green" },
  { name: "Cream", srgb: DISPLAY_SKIRT_CREAM_SRGB, token: "--display-skirt-cream" },
];

const HEX_DIGITS = 6;

function hexOf(srgb: number): string {
  return `#${srgb.toString(16).padStart(HEX_DIGITS, "0")}`;
}

function skirtName(srgb: number | null): string {
  return SKIRT_CHOICES.find((choice) => choice.srgb === srgb)?.name ?? "Custom";
}

export function DisplaySection({
  editor,
  display,
}: {
  readonly editor: IEditor;
  readonly display: DisplayStyle;
}) {
  const shown = display.skirtSrgb ?? DISPLAY_SKIRT_SLATE_SRGB;
  return (
    <InspectorSection
      className="display-section"
      title="Display"
      glance={display.showStage ? `${skirtName(display.skirtSrgb)} skirt` : "Table hidden"}
      defaultOpen={false}
    >
      <label className="display-toggle">
        <input
          type="checkbox"
          data-action="toggle-display-table"
          checked={display.showStage}
          onChange={(event) =>
            editor.setDisplay({ ...display, showStage: event.currentTarget.checked })
          }
        />
        Show display table
      </label>
      <div className="display-skirts" role="group" aria-label="Skirt colour">
        <span className="display-label">Skirt</span>
        {SKIRT_CHOICES.map((choice) => (
          <button
            key={choice.name}
            type="button"
            className="display-skirt"
            data-skirt={choice.name.toLowerCase()}
            aria-label={`${choice.name} skirt`}
            title={choice.name}
            aria-pressed={display.skirtSrgb === choice.srgb}
            disabled={!display.showStage}
            style={{ background: `var(${choice.token})` }}
            onClick={() => editor.setDisplay({ ...display, skirtSrgb: choice.srgb })}
          />
        ))}
        <input
          type="color"
          className="display-skirt-custom"
          aria-label="Custom skirt colour"
          title="Custom"
          disabled={!display.showStage}
          value={hexOf(shown)}
          onChange={(event) =>
            editor.setDisplay({
              ...display,
              skirtSrgb: Number.parseInt(event.currentTarget.value.slice(1), 16),
            })
          }
        />
      </div>
    </InspectorSection>
  );
}
