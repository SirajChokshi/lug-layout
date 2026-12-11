import { LayoutWorkerHost, messageClock } from "./layout-worker-host.ts";

new LayoutWorkerHost(self, messageClock()).serve();
