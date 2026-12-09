export type NextTask = () => Promise<void>;

function messageTask(): Promise<void> {
  return new Promise((resolve) => {
    const { port1, port2 } = new MessageChannel();
    port1.addEventListener(
      "message",
      () => {
        port1.close();
        resolve();
      },
      { once: true },
    );
    port1.start();
    port2.postMessage(null);
  });
}

function schedulerTask(): Promise<void> {
  return globalThis.scheduler.yield();
}

export const nextTask: NextTask =
  "scheduler" in globalThis && typeof globalThis.scheduler.yield === "function"
    ? schedulerTask
    : messageTask;
