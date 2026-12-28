import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { createElement } from "react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { Thumbnail } from "./thumbnail.tsx";

const BRICK = "ldraw:3001@4";
const PICTURE = "https://parts.example/standard/thumb/ldraw-3001-4.0123456789abcdef.png";

function picture(): HTMLImageElement {
  const shown = document.querySelector<HTMLImageElement>(`img[data-thumb="${BRICK}"]`);
  if (shown === null) throw new Error("the library row shows no picture");
  return shown;
}

function showBrick(): void {
  render(createElement(Thumbnail, { item: { id: BRICK, thumbnail: PICTURE } }));
}

function wait(ms: number): void {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
}

beforeEach(() => vi.useFakeTimers());

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

it("asks again for a library picture that didn't load, two seconds later and then four, and leaves a loaded one alone", () => {
  showBrick();
  const first = picture();
  fireEvent.error(first);
  wait(1_999);
  const beforeTwoSeconds = picture() === first;
  wait(1);
  const second = picture();
  fireEvent.error(second);
  wait(3_999);
  const beforeFourMore = picture() === second;
  wait(1);
  const third = picture();
  fireEvent.load(third);
  wait(120_000);

  expect({
    beforeTwoSeconds,
    askedAgain: second !== first,
    beforeFourMore,
    askedAThirdTime: third !== second,
    sameAddress: [first, second, third].map((asked) => asked.getAttribute("src")),
    leftAloneOnceLoaded: picture() === third,
  }).toEqual({
    beforeTwoSeconds: true,
    askedAgain: true,
    beforeFourMore: true,
    askedAThirdTime: true,
    sameAddress: [PICTURE, PICTURE, PICTURE],
    leftAloneOnceLoaded: true,
  });
});

it("stops asking on a timer after six tries of a picture that keeps failing, and still asks the moment the connection comes back", () => {
  showBrick();
  let asked = 0;
  let last = picture();
  const failAndWait = (ms: number) => {
    fireEvent.error(picture());
    wait(ms);
    if (picture() !== last) asked += 1;
    last = picture();
  };
  for (let round = 0; round < 6; round++) failAndWait(30_000);
  const timed = asked;
  failAndWait(600_000);
  const afterGivingUp = asked;
  act(() => {
    dispatchEvent(new Event("online"));
  });

  expect({ timed, afterGivingUp, askedOnceOnline: picture() !== last }).toEqual({
    timed: 6,
    afterGivingUp: 6,
    askedOnceOnline: true,
  });
});

it("waits for the connection rather than a timer while the browser says it is offline", () => {
  vi.stubGlobal("navigator", { onLine: false });
  showBrick();
  const first = picture();
  fireEvent.error(first);
  wait(600_000);
  const whileOffline = picture() === first;
  act(() => {
    dispatchEvent(new Event("online"));
  });

  expect({ whileOffline, askedOnceOnline: picture() !== first }).toEqual({
    whileOffline: true,
    askedOnceOnline: true,
  });
});
