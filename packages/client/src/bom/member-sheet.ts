import type { BillOfMaterials } from "./bom-service.ts";
import { broughtTableCount } from "./brought-tables.ts";
import { colourLabel, partLabel, UNCOUNTED_WHY_TEXT } from "./part-labels.ts";
import { SHOPPING_SECTION_LABEL } from "./shopping-list.ts";
import { PRINT_THIS_PAGE } from "../startup-shell.ts";

export interface MemberSheet {
  readonly member: string;
  readonly color: string | null;
  readonly bom: BillOfMaterials;
}

const HEX_COLOR = /^#[0-9a-f]{6}$/u;

const STYLE = `
@page { margin: 16mm; }
body { margin: 0; background: #e9e9e6; color: #1d1d1b; font: 14px/1.45 system-ui, sans-serif; }
.toolbar { position: sticky; top: 0; padding: 10px 16px; background: #ffffff; border-bottom: 1px solid #c9c9c3; }
.toolbar button { min-height: 32px; padding: 4px 14px; font: inherit; cursor: pointer; }
.member-sheet { max-width: 760px; margin: 20px auto; padding: 28px 32px; background: #ffffff; box-sizing: border-box; }
.member-head { display: flex; align-items: center; gap: 12px; border-bottom: 2px solid #1d1d1b; padding-bottom: 10px; }
.swatch { width: 18px; height: 18px; border-radius: 50%; border: 1px solid #6b6b66; flex: none; print-color-adjust: exact; }
h1 { margin: 0; font-size: 24px; }
.layout { margin: 2px 0 0; color: #55554f; }
h2 { margin: 22px 0 6px; font-size: 16px; }
table { width: 100%; border-collapse: collapse; }
th, td { padding: 5px 6px; border-bottom: 1px solid #dcdcd6; text-align: left; vertical-align: top; }
th { font-size: 12px; color: #55554f; font-weight: 600; }
.qty { width: 64px; text-align: right; white-space: nowrap; }
.tick { width: 28px; }
.tick span { display: inline-block; width: 14px; height: 14px; border: 1px solid #6b6b66; }
.meta { color: #55554f; font-size: 12px; }
.disclaimer { margin-top: 24px; color: #55554f; font-size: 11px; }
@media print {
  body { background: #ffffff; }
  .toolbar { display: none; }
  .member-sheet { max-width: none; margin: 0; padding: 0; break-after: page; }
  .member-sheet:last-child { break-after: auto; }
}
`;

function escapeHtml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function row(quantity: string, what: string, meta: string | null): string {
  const detail = meta === null ? "" : ` <span class="meta">${escapeHtml(meta)}</span>`;
  return `<tr><td class="tick"><span></span></td><td class="qty">${escapeHtml(quantity)}</td><td>${escapeHtml(what)}${detail}</td></tr>`;
}

function table(
  heading: string,
  columns: ReadonlyArray<string>,
  rows: ReadonlyArray<string>,
): string {
  const heads = columns.map((column) => `<th>${escapeHtml(column)}</th>`).join("");
  return `<h2>${escapeHtml(heading)}</h2><table><thead><tr><th class="tick" aria-label="Packed"></th><th class="qty">Qty</th>${heads}</tr></thead><tbody>${rows.join("")}</tbody></table>`;
}

function bringRows(bom: BillOfMaterials): ReadonlyArray<string> {
  const unloaded = bom.unloaded.map((line) =>
    row(String(line.quantity), line.label, UNCOUNTED_WHY_TEXT.notLoaded),
  );
  const loaded = (bom.shopping?.asSets ?? []).flatMap((group) =>
    group.lines.map((line) => {
      const meta = [
        group.section === "models" ? null : SHOPPING_SECTION_LABEL[group.section],
        line.partsEach > 1 ? `${line.partsEach} parts each` : null,
      ].filter((part) => part !== null);
      return row(String(line.quantity), line.label, meta.length === 0 ? null : meta.join(", "));
    }),
  );
  return [...loaded, ...unloaded];
}

function namedRows(bom: BillOfMaterials): ReadonlyArray<string> {
  return bom.brought.map((model) => row(String(model.quantity), model.name, model.model));
}

function tableRows(bom: BillOfMaterials): ReadonlyArray<string> {
  return bom.broughtTables.map(({ what, names }) =>
    row(String(names.length), what, names.join(", ")),
  );
}

function partRows(bom: BillOfMaterials): ReadonlyArray<string> {
  return bom.ldraw.map(
    (line) =>
      `<tr><td class="tick"><span></span></td><td class="qty">${line.quantity}</td><td>${escapeHtml(partLabel(bom.names, line.part))}</td><td>${escapeHtml(colourLabel(bom.names, line.ldrawColor))}</td></tr>`,
  );
}

function uncountedRows(bom: BillOfMaterials): ReadonlyArray<string> {
  return bom.notCounted.map((item) =>
    row(
      item.quantity === null ? "" : String(item.quantity),
      item.item,
      UNCOUNTED_WHY_TEXT[item.why],
    ),
  );
}

function sheetHtml({ member, color, bom }: MemberSheet, layout: string): string {
  const swatch =
    color !== null && HEX_COLOR.test(color)
      ? `<span class="swatch" style="background:${color}"></span>`
      : `<span class="swatch"></span>`;
  const bring = bringRows(bom);
  const parts = partRows(bom);
  const missing = uncountedRows(bom);
  const tables = broughtTableCount(bom.broughtTables);
  const totals = `${bom.placements} ${bom.placements === 1 ? "model or track piece" : "models and track pieces"} · ${bom.parts} ${bom.parts === 1 ? "part" : "parts"}${tables === 0 ? "" : ` · ${tables} ${tables === 1 ? "table" : "tables"}`}`;
  return [
    `<section class="member-sheet">`,
    `<header class="member-head">${swatch}<div><h1>${escapeHtml(member)}</h1><p class="layout">What you bring for ${escapeHtml(layout)} · ${totals}</p></div></header>`,
    bom.broughtTables.length === 0 ? "" : table("Tables", ["Table"], tableRows(bom)),
    bring.length === 0 && bom.broughtTables.length > 0
      ? ""
      : bring.length === 0
        ? `<h2>What you bring</h2><p>Nothing in this layout is yours yet.</p>`
        : table("What you bring", ["Model"], bring),
    bom.brought.length === 0 ? "" : table("Named models", ["Name"], namedRows(bom)),
    parts.length === 0 ? "" : table("Parts", ["Part", "Colour"], parts),
    missing.length === 0 ? "" : table("Not counted", ["Item"], missing),
    `<p class="disclaimer">${escapeHtml(bom.disclaimer)}</p>`,
    `</section>`,
  ].join("\n");
}

export function memberSheetsHtml(sheets: ReadonlyArray<MemberSheet>, layout: string): string {
  const [only, second] = sheets;
  const title =
    only !== undefined && second === undefined
      ? `${only.member} · member sheet`
      : `Member sheets · ${layout}`;
  return [
    `<!doctype html>`,
    `<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>${escapeHtml(title)}</title><style>${STYLE}</style></head>`,
    `<body><div class="toolbar"><button type="button" onclick="${PRINT_THIS_PAGE}">Print</button></div>`,
    ...sheets.map((sheet) => sheetHtml(sheet, layout)),
    `</body></html>`,
    ``,
  ].join("\n");
}
