import { DEFAULT_SKIRT_SRGB, type DisplayStyle, type IEditor } from "@brr/client";
import { InspectorSection } from "./inspector-section.tsx";

interface SkirtChoice {
  readonly name: string;
  readonly srgb: number | null;
  readonly shown: number;
}

const SKIRT_CHOICES: ReadonlyArray<SkirtChoice> = [
  { name: "Slate", srgb: null, shown: DEFAULT_SKIRT_SRGB },
  { name: "Black", srgb: 0x1c1c1e, shown: 0x1c1c1e },
  { name: "Navy", srgb: 0x1f3a68, shown: 0x1f3a68 },
  { name: "Red", srgb: 0x9b2335, shown: 0x9b2335 },
  { name: "Green", srgb: 0x2f6b45, shown: 0x2f6b45 },
  { name: "Cream", srgb: 0xd8ccb0, shown: 0xd8ccb0 },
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
  const shown = display.skirtSrgb ?? SKIRT_CHOICES[0]?.shown ?? 0;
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
            style={{ background: hexOf(choice.shown) }}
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
