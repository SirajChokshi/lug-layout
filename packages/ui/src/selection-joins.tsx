import type { SelectionJoinsView } from "@brr/client";

export function SelectionJoins({ joins }: { readonly joins: SelectionJoinsView }) {
  return (
    <div className="selection-joins" data-joined={joins.joined}>
      <span className="selection-field-label">Joins</span>
      <ul>
        {joins.lines.map((text, position) => (
          <li key={`${position} ${text}`}>{text}</li>
        ))}
      </ul>
    </div>
  );
}
