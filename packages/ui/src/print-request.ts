import { createContext, useContext } from "react";

export interface PrintRequest {
  readonly count: number;
  readonly request: () => void;
}

const NO_REQUESTS: PrintRequest = { count: 0, request: () => undefined };

export const PrintRequestContext = createContext<PrintRequest>(NO_REQUESTS);

export function usePrintRequest(): PrintRequest {
  return useContext(PrintRequestContext);
}
