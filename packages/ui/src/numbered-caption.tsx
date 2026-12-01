import type { ItemCaption } from "@brr/client";

export function NumberedCaption({ text, number }: ItemCaption) {
  if (number === null) return text;
  return (
    <span className="numbered-caption">
      <span className="numbered-caption-text">{text}</span>
      <span className="numbered-caption-number">({number})</span>
    </span>
  );
}
