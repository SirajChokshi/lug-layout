import { mainThreadModules } from "@brr/client";
import { Container } from "inversify";

export function clientContainer(): Container {
  const container = new Container();
  container.load(
    ...mainThreadModules({
      bundleBaseUrl: "unused",
      disclaimer: "unused",
      startSimWorker: () => new MessageChannel().port1,
    }),
  );
  return container;
}
