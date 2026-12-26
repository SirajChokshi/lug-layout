import type { IEditor, VersionComparison } from "@brr/client";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

const CHANGES = ["added", "removed", "moved"] as const;

export function VersionLegend({
  editor,
  comparison,
}: {
  readonly editor: Pick<IEditor, "compareWithVersion">;
  readonly comparison: VersionComparison;
}) {
  return (
    <div
      className="version-legend"
      role="region"
      aria-label="Comparing versions"
      data-added={comparison.added}
      data-removed={comparison.removed}
      data-moved={comparison.moved}
    >
      <span className="version-legend-name">Since “{comparison.name}”</span>
      {CHANGES.map((change) => (
        <span key={change} className="version-legend-key" data-change={change}>
          {integer.format(comparison[change])} {change}
        </span>
      ))}
      <button type="button" onClick={() => void editor.compareWithVersion(null)}>
        Stop
      </button>
    </div>
  );
}
