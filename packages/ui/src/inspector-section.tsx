import type { ReactNode, Ref } from "react";
import { Icon } from "./icons/icon.tsx";

export function InspectorSection({
  title,
  glance,
  className,
  defaultOpen = true,
  open,
  onOpenChange,
  actions,
  ref,
  children,
}: {
  readonly title: string;
  readonly glance?: ReactNode;
  readonly className: string;
  readonly defaultOpen?: boolean;
  readonly open?: boolean;
  readonly onOpenChange?: (open: boolean) => void;
  readonly actions?: ReactNode;
  readonly ref?: Ref<HTMLDetailsElement>;
  readonly children: ReactNode;
}) {
  return (
    <details
      ref={ref}
      className={`inspector-section ${className}`}
      aria-label={title}
      open={open ?? defaultOpen}
      onToggle={(event) => onOpenChange?.(event.currentTarget.open)}
    >
      <summary className="inspector-section-head">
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
