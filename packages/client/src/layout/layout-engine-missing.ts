export class LayoutEngineMissing extends Error {
  constructor() {
    super("the layout engine isn't installed, so nothing can be placed or checked");
    this.name = "LayoutEngineMissing";
  }
}

export function layoutEngineMissing(): never {
  throw new LayoutEngineMissing();
}
