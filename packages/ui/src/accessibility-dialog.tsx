import { useId, useRef } from "react";
import {
  setAccessibilityPreferences,
  useAccessibilityDisplay,
  type AccessibilityChoice,
  type TextSize,
} from "./accessibility-display.ts";
import { useDialogFocus } from "./use-dialog-focus.ts";

function Choice<T extends string>({
  label,
  description,
  value,
  options,
  setting,
  onChange,
}: {
  readonly label: string;
  readonly description: string;
  readonly value: T;
  readonly options: ReadonlyArray<{ readonly value: T; readonly label: string }>;
  readonly setting: string;
  readonly onChange: (value: T) => void;
}) {
  const id = useId();
  return (
    <div className="accessibility-setting">
      <label htmlFor={id}>{label}</label>
      <select
        id={id}
        data-action={`accessibility-${setting}`}
        aria-describedby={`${id}-description`}
        value={value}
        onChange={(event) => {
          const selected = options.find((option) => option.value === event.currentTarget.value);
          if (selected) onChange(selected.value);
        }}
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
      <p id={`${id}-description`}>{description}</p>
    </div>
  );
}

function choices(
  system: boolean,
): ReadonlyArray<{ readonly value: AccessibilityChoice; readonly label: string }> {
  return [
    { value: "system", label: `Use system setting (${system ? "on" : "off"})` },
    { value: "on", label: "On" },
    { value: "off", label: "Off" },
  ];
}

export function AccessibilityControls() {
  const display = useAccessibilityDisplay();
  const { preferences } = display;
  const textOptions: ReadonlyArray<{ readonly value: TextSize; readonly label: string }> = [
    {
      value: "system",
      label: `Use system setting (${Math.round(display.systemTextScale * 100)}%)`,
    },
    { value: "standard", label: "Standard (100%)" },
    { value: "large", label: "Large (125%)" },
    { value: "extra-large", label: "Extra large (150%)" },
  ];
  return (
    <div className="accessibility-controls">
      <Choice
        label="Interface text size"
        description="Enlarges text in menus, panels and labels. The size of the bricks stays the same."
        value={preferences.text}
        options={textOptions}
        setting="text"
        onChange={(text) => setAccessibilityPreferences({ ...preferences, text })}
      />
      <Choice
        label="High contrast"
        description="Makes interface text, borders and keyboard focus easier to see."
        value={preferences.contrast}
        options={choices(display.systemHighContrast)}
        setting="contrast"
        onChange={(contrast) => setAccessibilityPreferences({ ...preferences, contrast })}
      />
      <Choice
        label="Reduced motion"
        description="Stops interface animations and makes camera changes between views instant."
        value={preferences.motion}
        options={choices(display.systemReducedMotion)}
        setting="motion"
        onChange={(motion) => setAccessibilityPreferences({ ...preferences, motion })}
      />
      <div className="accessibility-footer">
        <p role={display.saved ? undefined : "alert"}>
          {display.saved
            ? "Changes apply immediately and are saved in this browser."
            : "Changes apply now, but this browser couldn't save them for your next visit."}
        </p>
        <button
          type="button"
          data-action="accessibility-reset"
          onClick={() =>
            setAccessibilityPreferences({ text: "system", contrast: "system", motion: "system" })
          }
        >
          Use all system settings
        </button>
      </div>
    </div>
  );
}

export function AccessibilityDialog({ onClose }: { readonly onClose: () => void }) {
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  useDialogFocus(dialogRef, closeRef);
  return (
    <div
      className="overlay accessibility-overlay"
      onPointerDown={(event) => event.target === event.currentTarget && onClose()}
    >
      <section
        ref={dialogRef}
        className="accessibility-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="accessibility-dialog-title"
      >
        <div className="accessibility-header">
          <h2 id="accessibility-dialog-title">Accessibility</h2>
          <button ref={closeRef} type="button" className="overlay-close" onClick={onClose}>
            Done
          </button>
        </div>
        <AccessibilityControls />
      </section>
    </div>
  );
}
