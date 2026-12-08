export class ImportCancelled extends Error {
  constructor() {
    super("the import was cancelled");
  }
}
