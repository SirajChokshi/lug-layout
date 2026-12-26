export class ListRevision {
  private facts: ReadonlyArray<unknown> = [];
  private readAfter: number | null = null;
  private revision = 0;

  after(edit: number, read: () => ReadonlyArray<unknown>): number {
    if (edit === this.readAfter) return this.revision;
    const facts = read();
    const { facts: known } = this;
    const same = facts.length === known.length && facts.every((fact, i) => fact === known[i]);
    if (!same) this.revision++;
    this.facts = facts;
    this.readAfter = edit;
    return this.revision;
  }
}
