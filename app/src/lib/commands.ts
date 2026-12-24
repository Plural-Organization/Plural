import { commandName, isHostOnly as hostOnlyOn, listedCommands, pluginHints, skillHints, suggestCommands, visibleCommands as visibleOn, type CommandHint, type Role } from "@plural/client";
import { t } from "~/i18n";
import { heard } from "~/i18n/heard";

export { commandName, pluginHints, skillHints };

// What the commands are lives in @plural/client, once, for this client and the terminal one; this file is the web client's view of it.
export type { CommandHint };

/** Everything the web client offers, for any role. */
export const COMMANDS: CommandHint[] = listedCommands("web");

const keys = (): [string, string][] => [
  ["enter", t("send")],
  ["shift+enter", t("new line")],
  ["y / a / n / b", t("answer the approval card (host)")],
  ["esc", t("stop the run (host, with an empty input)")],
  [t("click a tool line"), t("open its output or diff")],
];

export function visibleCommands(role: Role | undefined, plugins: CommandHint[] = []): CommandHint[] {
  return visibleOn("web", role, plugins);
}

export function suggestions(value: string, role: Role | undefined, plugins: CommandHint[] = []): CommandHint[] {
  return suggestCommands("web", value, role, plugins);
}

export function isHostOnly(text: string, plugins: CommandHint[] = []): boolean {
  return hostOnlyOn("web", text, plugins);
}

const line = (left: string, right: string): string => `${left.padEnd(34)} ${right}`;

export function helpText(role: Role | undefined, plugins: CommandHint[] = []): string {
  const commands = visibleCommands(role, plugins).map((command) => line(command.usage, heard(command.description)));
  return [t("commands"), ...commands, "", t("keys"), ...keys().map(([key, does]) => line(key, does))].join("\n");
}
