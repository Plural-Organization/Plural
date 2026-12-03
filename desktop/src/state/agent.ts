// The AI the agent runs on, set up through the daemon the same way the web page does it (ADR 0022). The
// screens ask for a step and get what they showed before: whether it worked, and a sentence to show.
import { choiceFor, DaemonError, daemonMessage, type AgentCatalog, type AgentProvider } from "@plural/client";
import { t } from "~/i18n";
import { daemon, desktop, type StepResult } from "~/platform";

async function step(work: () => Promise<string>): Promise<StepResult> {
  try {
    return { ok: true, message: await work() };
  } catch (error) {
    return { ok: false, message: error instanceof DaemonError ? daemonMessage(error) : error instanceof Error ? error.message : String(error) };
  }
}

// The provider's last choice, or what is set now when it is this provider, with the model the person picked.
function choice(catalog: AgentCatalog, provider: AgentProvider, model: string | null) {
  const base = choiceFor(provider, catalog.current);
  return model === null || model === "" ? base : { ...base, model };
}

export const agent = {
  /** The key goes to the daemon and is never sent back. */
  key: (provider: string, key: string) =>
    step(async () => {
      await daemon().saveKey(provider, key.trim());
      return "";
    }),
  use: (catalog: AgentCatalog, provider: AgentProvider, model: string | null) =>
    step(async () => {
      const chosen = choice(catalog, provider, model);
      await daemon().saveAgent(chosen);
      try {
        desktop().agentConfigured(provider.id, chosen.model);
      } catch {
        // Usage data never gets in the way.
      }
      return "";
    }),
  test: (catalog: AgentCatalog, provider: AgentProvider, model: string | null) => step(async () => `${provider.id} ${(await daemon().testAgent(choice(catalog, provider, model))).message}`),
  /** A command line agent (`claude`, `codex`), or the SDK an API provider needs. */
  install: (part: string) =>
    step(async () => {
      if (part === "claude" || part === "codex") await daemon().installTool(part);
      else await daemon().installExtra(part);
      return "";
    }),
  signIn: (tool: string) =>
    step(async () => {
      if (tool !== "claude" && tool !== "codex") throw new Error(t("That agent has no sign-in here."));
      const { command } = await daemon().signIn(tool);
      return t("A terminal opened on this computer to run {command}.", { command });
    }),
};
