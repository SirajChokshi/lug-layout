import { inject, injectable } from "inversify";
import { LAYOUT_LINK } from "../tokens.ts";
import type { LayoutLink, LayoutModuleStatus } from "./layout-link.ts";

export type { LayoutModuleStatus };

export interface ILayoutModuleInstaller {
  readonly status: LayoutModuleStatus;
  install(): Promise<LayoutModuleStatus>;
}

export function layoutModuleError(status: LayoutModuleStatus): string {
  switch (status.state) {
    case "absent":
      return "this build ships no layout module";
    case "unreachable":
    case "failed":
      return status.reason;
    case "loading":
      return "the layout module is still loading";
    case "loaded":
      return `the layout module speaks protocol ${status.protocol}`;
    default: {
      const unhandled: never = status;
      throw new Error(`unhandled layout module status ${String(unhandled)}`);
    }
  }
}

@injectable()
export class LayoutModuleInstaller implements ILayoutModuleInstaller {
  constructor(@inject(LAYOUT_LINK) private readonly link: LayoutLink) {}

  get status(): LayoutModuleStatus {
    return this.link.status;
  }

  install(): Promise<LayoutModuleStatus> {
    return this.link.start();
  }
}
