// A provider whose address or model only the person knows: a server of their own, an Azure resource.
import type { AgentProvider } from "@plural/client";

/** What the settings screen edits: the provider's `AgentChoice` without the parts it does not show. */
export interface Draft {
  model: string;
  baseUrl: string;
  contextWindow: string;
}

export function draftOf(provider: AgentProvider): Draft {
  return {
    model: provider.saved?.model || provider.models[0] || "",
    baseUrl: provider.saved?.baseUrl || provider.baseUrl,
    contextWindow: provider.saved?.contextWindow ?? "",
  };
}

/** The address as the engine calls it: it adds the last part of the path itself, and guides often show it whole. */
export const serverAddress = (typed: string): string => typed.trim().replace(/\/chat\/completions\/?$/, "");

export function isAddress(text: string): boolean {
  // `new URL` also takes "http:host", which the engine does not.
  return /^https?:\/\/[^/]/i.test(text) && URL.canParse(text);
}

/** Whether a model has to be typed: an API with no list of its own. An agent app picks its own model. */
export const typesModel = (provider: AgentProvider): boolean => provider.provider === "openai" && provider.models.length === 0;

/** Whether everything only the person knows is there. An empty address stands for the provider's own. */
export function isComplete(provider: AgentProvider, draft: Draft): boolean {
  if (typesModel(provider) && draft.model.trim() === "") return false;
  if (!provider.editableUrl) return true;
  const address = serverAddress(draft.baseUrl);
  return address === "" ? provider.baseUrl !== "" : isAddress(address);
}

/** A provider with an address of its own that takes a key without always needing one. */
export const keyIsOptional = (provider: AgentProvider): boolean => !provider.needsKey && provider.editableUrl && provider.connection === "api_key";

/** The daemon sends a kept key only to the address it was used with, so another one needs it typed again. */
export function keyIsElsewhere(provider: AgentProvider, draft: Draft): boolean {
  if (!provider.editableUrl || !provider.key.set || provider.saved === null) return false;
  return (serverAddress(draft.baseUrl) || provider.baseUrl) !== (provider.saved.baseUrl.trim() || provider.baseUrl);
}
