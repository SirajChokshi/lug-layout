import { colorDisplayName, type CatalogColorView, type PaletteColorChoice } from "@brr/client";
import { useId, useState, type ReactNode } from "react";
import { radioTabIndex, stepRadio } from "./radio-keys.ts";

function ColorMenu({
  className,
  label,
  title,
  disabled,
  face,
  children,
}: {
  readonly className: string;
  readonly label: string;
  readonly title: string;
  readonly disabled: boolean;
  readonly face: ReactNode;
  readonly children: (menu: string) => ReactNode;
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  return (
    <span
      className={`color-choice ${className}`}
      onKeyDown={(event) => {
        if (event.key !== "Escape" || !open) return;
        event.preventDefault();
        event.stopPropagation();
        const root = event.currentTarget;
        root.querySelector<HTMLElement>(".color-choice-menu")?.hidePopover();
        root.querySelector<HTMLElement>(".color-choice-button")?.focus();
      }}
    >
      <button
        type="button"
        className="color-choice-button"
        aria-label={label}
        title={title}
        popoverTarget={id}
        disabled={disabled}
      >
        {face}
        <span className="color-choice-caret" aria-hidden="true" />
      </button>
      <div
        id={id}
        className="color-choice-menu"
        popover="auto"
        role="group"
        aria-label="Colours"
        onToggle={(event) => setOpen(event.newState === "open")}
      >
        {open && children(id)}
      </div>
    </span>
  );
}

export function SectionColor({
  colors,
  noun,
  onChoose,
}: {
  readonly colors: {
    readonly choices: ReadonlyArray<PaletteColorChoice>;
    readonly current: number | null;
  };
  readonly noun: string;
  readonly onChoose: (code: number | null) => void;
}) {
  const { choices } = colors;
  const current = choices.find((option) => option.color.code === colors.current);
  const name = current
    ? colorDisplayName(current.color.name)
    : colors.current === null
      ? "Any colour"
      : "Not made here";
  return (
    <div className="palette-picker">
      <ColorMenu
        className="section-color"
        label={`${noun} colour: ${name}`}
        title={`Choose one colour for these ${noun}`}
        disabled={false}
        face={
          <>
            <span
              className="color-choice-swatch"
              data-any={current === undefined}
              style={current ? { background: current.color.rgb } : undefined}
            />
            <span className="color-choice-name" data-color-name={colors.current ?? ""}>
              {name}
            </span>
          </>
        }
      >
        {(menu) => (
          <div
            className="palette-colors"
            role="radiogroup"
            aria-label={`${noun} colour`}
            onKeyDown={(event) =>
              stepRadio(event, (next) => {
                const code = next.dataset["color"];
                onChoose(code === undefined ? null : Number(code));
              })
            }
          >
            <button
              type="button"
              role="radio"
              className="palette-color-any"
              aria-checked={colors.current === null}
              tabIndex={radioTabIndex(colors.current === null, current === undefined, 0)}
              popoverTarget={menu}
              popoverTargetAction="hide"
              onClick={() => onChoose(null)}
            >
              Any
            </button>
            {choices.map(({ color, parts }) => (
              <button
                key={color.code}
                type="button"
                role="radio"
                className="palette-color"
                data-color={color.code}
                aria-checked={colors.current === color.code}
                tabIndex={colors.current === color.code ? 0 : -1}
                aria-label={colorDisplayName(color.name)}
                title={`${colorDisplayName(color.name)} (LDraw ${color.code}): ${parts} ${noun}`}
                style={{ background: color.rgb }}
                popoverTarget={menu}
                popoverTargetAction="hide"
                onClick={() => onChoose(colors.current === color.code ? null : color.code)}
              />
            ))}
          </div>
        )}
      </ColorMenu>
    </div>
  );
}

export function PartColor({
  title,
  current,
  disabled,
  held,
  children,
}: {
  readonly title: string;
  readonly current: CatalogColorView;
  readonly disabled: boolean;
  readonly held: boolean;
  readonly children: (menu: string) => ReactNode;
}) {
  const name = colorDisplayName(current.name);
  return (
    <ColorMenu
      className="part-color"
      label={`${title} colours, ${name}`}
      title={`${name}. Choose another colour ${title} is made in`}
      disabled={disabled}
      face={
        <span
          className="color-choice-swatch"
          data-held={held}
          style={{ background: current.rgb }}
        />
      }
    >
      {(menu) => <div className="palette-colors">{children(menu)}</div>}
    </ColorMenu>
  );
}
