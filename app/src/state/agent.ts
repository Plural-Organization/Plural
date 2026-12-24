// The AI the agent runs on, set up through the daemon the same way the web page does it (ADR 0022). The
// screens ask for a step and get what they showed before: whether it worked, and a sentence to show.
import { choiceFor, DaemonError, daemonMessage, type AgentCatalog, type AgentProvider } from "@plural/client";
import { t } from "~/i18n";
import { serverAddress, type Draft } from "~/lib/ownServer";
import { daemon, shell, type StepResult } from "~/platform";

async function step(work: () => Promise<string>): Promise<StepResult> {
  try {
    return { ok: true, message: await work() };
  } catch (error) {
    return { ok: false, message: error instanceof DaemonError ? daemonMessage(error) : error instanceof Error ? error.message : String(error) };
  }
}

// The provider's last choice, or what is set now when it is this provider, with what the person picked.
function choice(catalog: AgentCatalog, provider: AgentProvider, picked: Partial<Draft>) {
  const base = choiceFor(provider, catalog.current);
  return {
    ...base,
    ...(picked.model?.trim() ? { model: picked.model.trim() } : null),
    ...(provider.editableUrl && picked.baseUrl !== undefined ? { baseUrl: serverAddress(picked.baseUrl) } : null),
    ...(provider.contextWindow && picked.contextWindow !== undefined ? { contextWindow: picked.contextWindow.trim() } : null),
  };
}

/** What a terminal runs to sign this agent in, or null when the daemon on that computer cannot:
 * one that predates `signIn` knows a command only for `claude` and `codex`, and would run the
 * others' instructions ("run gemini once and sign in with Google") as if they were one. */
export function signInCommand(tool: { id: string; login: string; signIn?: string }): string | null {
  if (tool.signIn) return tool.signIn;
  return tool.id === "claude" || tool.id === "codex" ? tool.login : null;
}

export const agent = {
  /** The key goes to the daemon and is never sent back. */
  key: (provider: string, key: string) =>
    step(async () => {
      await daemon().saveKey(provider, key.trim());
      return "";
    }),
  forgetKey: (provider: string) =>
    step(async () => {
      await daemon().forgetKey(provider);
      return t("Key removed.");
    }),
  use: (catalog: AgentCatalog, provider: AgentProvider, picked: Partial<Draft>) =>
    step(async () => {
      const chosen = choice(catalog, provider, picked);
      await daemon().saveAgent(chosen);
      try {
        shell().agentConfigured(provider.id, chosen.model);
      } catch {
        // Usage data never gets in the way.
      }
      return "";
    }),
  /** With `key`, that key is tried without being saved. */
  test: (catalog: AgentCatalog, provider: AgentProvider, picked: Partial<Draft>, key = "") => step(async () => `${provider.id} ${(await daemon().testAgent(choice(catalog, provider, picked), key.trim())).message}`),
  /** A command line agent the daemon lists (`claude`, `gemini`). */
  install: (tool: string) =>
    step(async () => {
      await daemon().installTool(tool);
      return "";
    }),
  /** The SDK an API provider needs. */
  installExtra: (extra: string) =>
    step(async () => {
      await daemon().installExtra(extra);
      return "";
    }),
  /** Every listed agent signs in the same way: a terminal on that computer runs its sign-in. */
  signIn: (tool: string) =>
    step(async () => {
      const { command } = await daemon().signIn(tool);
      return t("A terminal opened on this computer to run {command}.", { command });
    }),
};
