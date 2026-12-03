import type { AgentChoice, AgentProvider } from "./types";

// The choice to start from: what is set now if it is this provider, else what it was last set to.
export function choiceFor(provider: AgentProvider, current: AgentChoice): AgentChoice {
  if (current.preset === provider.id) {
    return { ...current, model: current.model === "" ? (provider.models[0] ?? "") : current.model };
  }
  return provider.saved ?? { preset: provider.id, model: provider.models[0] ?? "", baseUrl: provider.baseUrl, contextWindow: "", fastModel: "" };
}
