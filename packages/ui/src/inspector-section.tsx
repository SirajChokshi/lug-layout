import type { ComponentProps, ReactNode } from "react";
import { Icon } from "./icons/icon.tsx";

export function NamedGlance({
  before = "",
  name,
  after,
}: {
  readonly before?: string;
  readonly name: string;
  readonly after: string;
}) {
  return (
    <span className="named-glance">
      {before !== "" && <span>{before}</span>}
      <span className="named-glance-name">{name}</span>
      <span>{after}</span>
    </span>
  );
}

export function InspectorSection({
  title,
  glance,
  className,
  open = true,
  onOpenChange,
  onSummaryClick,
  actions,
  children,
  ...details
}: {
  readonly title: string;
  readonly glance?: ReactNode;
  readonly className: string;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly onSummaryClick?: () => void;
  readonly actions?: ReactNode;
  readonly children?: ReactNode;
} & Omit<ComponentProps<"details">, "className" | "onToggle" | "open" | "title">) {
  return (
    <details
      className={`inspector-section ${className}`}
      aria-label={title}
      {...details}
      open={open}
      onToggle={(event) => onOpenChange?.(event.currentTarget.open)}
    >
      <summary className="inspector-section-head" onClick={onSummaryClick}>
        <Icon name="chevron" />
        <h2 className="inspector-section-title">{title}</h2>
        {glance !== undefined && <span className="inspector-section-glance">{glance}</span>}
      </summary>
      {actions !== undefined && (
        <div className="inspector-section-actions" role="group" aria-label={`${title} actions`}>
          {actions}
        </div>
      )}
      <div className="inspector-section-body">{children}</div>
    </details>
  );
}
