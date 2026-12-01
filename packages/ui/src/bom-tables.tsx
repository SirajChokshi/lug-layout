import type { TableNeeds, UntypedTableNeed } from "@brr/client";

const integer = new Intl.NumberFormat("en-US", { maximumFractionDigits: 0 });

function tablesText(count: number): string {
  return count === 1 ? "1 table" : `${integer.format(count)} tables`;
}

export function tablesToGetText(needs: TableNeeds): string {
  return needs.toGet === 0 ? "Every table is owned" : `${tablesText(needs.toGet)} to borrow or buy`;
}

function untypedName(need: UntypedTableNeed): string {
  return `No type, ${need.widthMm} × ${need.depthMm} × ${need.heightMm} mm`;
}

export function BomTables({ needs }: { readonly needs: TableNeeds }) {
  if (needs.types.length === 0 && needs.untyped.length === 0) return null;
  return (
    <section className="bom-tables" aria-label="Tables" data-to-get={needs.toGet}>
      <h3>Tables</h3>
      <p>{tablesToGetText(needs)}</p>
      <table className="own-buy-lines">
        <thead>
          <tr>
            <th>Table</th>
            <th>Placed</th>
            <th>Owned</th>
            <th>Borrow or buy</th>
          </tr>
        </thead>
        <tbody>
          {needs.types.map((need) => (
            <tr key={`type ${need.typeId}`} data-table-need={need.name} data-buy={need.toGet}>
              <td>{need.name}</td>
              <td>{integer.format(need.placed)}</td>
              <td>{integer.format(need.owned)}</td>
              <td>{integer.format(need.toGet)}</td>
            </tr>
          ))}
          {needs.untyped.map((need) => {
            const name = untypedName(need);
            return (
              <tr key={name} data-table-need={name} data-buy={need.placed}>
                <td>{name}</td>
                <td>{integer.format(need.placed)}</td>
                <td>0</td>
                <td>{integer.format(need.placed)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}
