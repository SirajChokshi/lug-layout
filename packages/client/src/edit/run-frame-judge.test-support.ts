import { Container } from "inversify";
import { mainThreadModules } from "../client.module.ts";
import { bindTestLayoutLoader } from "../layout/layout-module.test-support.ts";
import { LAYOUT_LINK } from "../tokens.ts";
import { runJudge } from "./run-frame-judge.ts";

export function serveRunFramesInTests(): void {
  const container = new Container();
  container.load(...mainThreadModules({ bundleBaseUrl: "unused", disclaimer: "unused" }));
  bindTestLayoutLoader(container);
  runJudge.prepare(container.get(LAYOUT_LINK));
}
