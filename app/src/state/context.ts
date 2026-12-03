import { createContext, useContext } from "react";
import type { Setup } from "./setup";

/** The engine, account and provider catalog, for views deep in the tree (the model picker). */
export const SetupContext = createContext<Setup | null>(null);

export function useSetupContext(): Setup | null {
  return useContext(SetupContext);
}
