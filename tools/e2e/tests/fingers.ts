import type { CDPSession, Page } from "@playwright/test";
import { twoFrames } from "./editor-page.ts";

export const TOUCH_STEPS = 12;

type TouchPhase = "touchStart" | "touchMove" | "touchEnd";

export interface Point {
  readonly x: number;
  readonly y: number;
}

export class Fingers {
  constructor(
    private readonly page: Page,
    private readonly cdp: CDPSession,
  ) {}

  static async of(page: Page): Promise<Fingers> {
    return new Fingers(page, await page.context().newCDPSession(page));
  }

  private async send(type: TouchPhase, points: ReadonlyArray<Point>): Promise<void> {
    await this.cdp.send("Input.dispatchTouchEvent", {
      type,
      touchPoints: points.map((point, id) => ({ x: point.x, y: point.y, id })),
    });
  }

  async tap(at: Point): Promise<void> {
    await this.page.touchscreen.tap(at.x, at.y);
  }

  async drag(from: Point, to: Point): Promise<void> {
    await this.slide([from], [to]);
  }

  async press(at: ReadonlyArray<Point>): Promise<void> {
    for (let down = 1; down <= at.length; down++) {
      await this.send("touchStart", at.slice(0, down));
    }
  }

  async moveTo(at: ReadonlyArray<Point>): Promise<void> {
    await this.send("touchMove", at);
  }

  async lift(): Promise<void> {
    await this.send("touchEnd", []);
    await twoFrames(this.page);
  }

  async moveAndLift(at: ReadonlyArray<Point>): Promise<void> {
    await Promise.all([this.send("touchMove", at), this.send("touchEnd", [])]);
    await twoFrames(this.page);
  }

  async slide(
    from: ReadonlyArray<Point>,
    to: ReadonlyArray<Point>,
    midway: () => Promise<string | null> = () => Promise.resolve(null),
  ): Promise<string | null> {
    let seen: string | null = null;
    await this.press(from);
    for (let step = 1; step <= TOUCH_STEPS; step++) {
      await this.moveTo(between(from, to, step / TOUCH_STEPS));
      if (step === TOUCH_STEPS / 2) seen = await midway();
    }
    await this.lift();
    return seen;
  }
}

export function between(
  from: ReadonlyArray<Point>,
  to: ReadonlyArray<Point>,
  t: number,
): ReadonlyArray<Point> {
  return from.map((start, i) => {
    const end = to[i] ?? start;
    return { x: start.x + (end.x - start.x) * t, y: start.y + (end.y - start.y) * t };
  });
}
