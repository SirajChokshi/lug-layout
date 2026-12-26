import type { EditCheckOp } from "@brr/domain";
import type { LayoutLink } from "./layout-link.ts";

export class KernelEditChecks {
  private count = 0;

  constructor(private readonly link: Pick<LayoutLink, "editCheck" | "editAnswered">) {}

  get answered(): number {
    return this.count;
  }

  run(op: EditCheckOp, payload: Int32Array, length: number): Int32Array {
    const answer = this.link.editCheck(op, payload, length);
    this.count = this.link.editAnswered;
    return answer;
  }
}
