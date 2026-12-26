import { cornersInLine, sameRulerEnd, type NoteBody, type ZoneOutline } from "@brr/domain";
import type { Issue } from "@brr/schema/decode";
import {
  LABEL_MAX_LENGTH,
  LONG_TEXT_MAX_LENGTH,
  TEXT_HEIGHT_STUDS_MAX,
  ZONE_VERTEX_MAX,
} from "@brr/schema/world";

const NOUNS: Readonly<Record<NoteBody["kind"], string>> = {
  zone: "zone",
  text: "label",
  ruler: "ruler",
  legend: "legend",
};

function textRefusal(text: string, max: number, needed: string, named: string): string {
  return text.length > max ? `${named} can be at most ${max} characters` : needed;
}

function outlineRefusal(outline: ZoneOutline): string {
  if (outline.length > ZONE_VERTEX_MAX) return `A zone can have at most ${ZONE_VERTEX_MAX} corners`;
  const stacked = outline.some(([x, z], i) => {
    const [nextX, nextZ] = outline[(i + 1) % outline.length] ?? [];
    return x === nextX && z === nextZ;
  });
  if (stacked) return "Two corners are on the same spot";
  return cornersInLine(outline)
    ? "The corners are all in one line"
    : "The outline crosses or runs back over itself";
}

function fieldRefusal(body: NoteBody, [field, at, part]: ReadonlyArray<string>): string | null {
  switch (body.kind) {
    case "zone":
      if (field === "name") {
        return textRefusal(body.name, LABEL_MAX_LENGTH, "A zone needs a name", "A zone's name");
      }
      return field === "outline" && at === undefined ? outlineRefusal(body.outline) : null;
    case "text":
      if (field === "text") {
        const named = "A label's text";
        return textRefusal(body.text, LONG_TEXT_MAX_LENGTH, "A label needs some text", named);
      }
      return field === "heightStuds"
        ? `A label's height can be 1 to ${TEXT_HEIGHT_STUDS_MAX} studs`
        : null;
    case "ruler":
      return field === "to" && sameRulerEnd(body.from, body.to)
        ? "Both ends of the ruler are on the same spot"
        : null;
    case "legend": {
      if (field === "title") {
        const needed = "A legend's title needs some text";
        return textRefusal(body.title ?? "", LABEL_MAX_LENGTH, needed, "A legend's title");
      }
      if (field !== "entries") return null;
      if (at === undefined) return "A legend needs a row";
      const row = body.entries[Number(at)];
      const needed = "A legend row needs some text";
      return row && part === "label"
        ? textRefusal(row.label, LABEL_MAX_LENGTH, needed, "A legend row's text")
        : null;
    }
    default: {
      const unhandled: never = body;
      throw new Error(`unhandled note ${String(unhandled)}`);
    }
  }
}

export function noteRefusal(body: NoteBody, issues: ReadonlyArray<Issue>): string {
  for (const { path } of issues) {
    const refusal = fieldRefusal(body, path.split(".").slice(1));
    if (refusal !== null) return refusal;
  }
  return `That ${NOUNS[body.kind]} can't be saved`;
}
