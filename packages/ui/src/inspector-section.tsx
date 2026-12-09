import type { ReactNode } from "react";
import { Icon } from "./icons/icon.tsx";

export function InspectorSection({
  title,
  glance,
  className,
  defaultOpen = true,
  children,
}: {
  readonly title: string;
  readonly glance?: ReactNode;
  readonly className: string;
  readonly defaultOpen?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <details className={`inspector-section ${className}`} aria-label={title} open={defaultOpen}>
      <summary className="inspector-section-head">
        <Icon name="chevron" />
        <h2 className="inspector-section-title">{title}</h2>
        {glance !== undefined && <span className="inspector-section-glance">{glance}</span>}
      </summary>
      <div className="inspector-section-body">{children}</div>
    </details>
  );
}
