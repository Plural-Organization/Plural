import { assertNever, cacheHitLabel, contextText, findPerson, isSendCommand, isSkillCommand, label, localCommand, lastReply, mentionable, parseChat, parseSend, parsePreviewInput, participantName, parseSlash, PREVIEW_TITLE_CHARS, routeOf, ruleLine, SlashError, type ProposalView } from "@plural/client";
import { t } from "~/i18n";
import { copyText } from "../lib/clipboard";
import { hub } from "../state/hub";
import { sendToColleague } from "../state/inboxSend";
import { mcpToggle } from "../lib/mcpTarget";
import { commandName, helpText, isHostOnly, pluginHints } from "../lib/commands";
import type { Session } from "./useSession";

interface Submit {
  session: Session;
  editing: ProposalView | null;
  onEdited: () => void;
  onLeave: () => void;
  flash: (text: string) => void;
  onDraw: () => void;
}

/** What a submit did: whether the box may be emptied, and whether the attached files went with the message. */
export interface SubmitResult {
  clear: boolean;
  withFiles: boolean;
}

const usage = (command: string): string => t("usage: {usage}", { usage: command });

const inboxToldFor = new WeakSet<object>();

export function useSubmit({ session, editing, onEdited, onLeave, flash, onDraw }: Submit) {
  const { projection, feed, send, notify } = session;
  const state = projection.state;
  const isHost = projection.me?.role === "host";
  const plugins = pluginHints(state.commands);

  /** `/ask @name text` and its kin: into the colleague's inbox on the hub, where they choose what to do with it (ADR 0026). */
  const sendToInbox = (name: string, argument: string) => {
    const parsed = isSendCommand(name) ? parseSend(name, argument) : null;
    if (parsed === null) {
      notify("warn", usage(`/${name} @name <text>`));
      return;
    }
    // Said once per session: the text is kept on the hub until the colleague has dealt with it.
    // Keyed by `send`: it lives as long as the session, the `session` object only as long as a render.
    if (!inboxToldFor.has(send)) {
      inboxToldFor.add(send);
      notify("dim", t("What you send to a colleague is kept on the hub until they have dealt with it."));
    }
    void sendToColleague(hub(), parsed, null, crypto.randomUUID()).then((sent) => {
      if (sent.ok) notify("accent", t("Sent to {name}'s inbox", { name: sent.to }));
      else if (sent.problem === "none") notify("warn", t("Nobody in your organizations is called {name}", { name: parsed.target }));
      else if (sent.problem === "ambiguous") notify("warn", t("More than one person is called {name}: use their account id", { name: parsed.target }));
      else if (sent.problem === "self") notify("warn", t("That is you"));
      else if (sent.problem === "no_organization") notify("warn", t("You are not in an organization yet"));
      else notify("warn", t("Not sent: {reason}", { reason: sent.detail ?? "" }));
    });
  };

  const local = (text: string): boolean => {
    const [, ...rest] = text.slice(1).split(/\s+/);
    // The registry says which commands the web client carries out itself; a new one without a case here does not compile.
    const found = localCommand("web", commandName(text));
    if (found === undefined) {
      return false;
    }
    switch (found.name) {
      case "help":
        notify("accent", helpText(projection.me?.role, plugins));
        return true;
      case "who":
        notify(
          "accent",
          Object.values(state.participants)
            .map((person) => `${person.connected ? "●" : "○"} ${label(state, person)} (${person.role})`)
            .join("\n"),
        );
        return true;
      case "invite":
        switch (rest[0]) {
          case undefined:
          case "link":
            send({ type: "invite.create", role: "participant", ttl_s: 3600, reusable: true });
            break;
          case "once":
            send({ type: "invite.create", role: "participant", ttl_s: 3600 });
            break;
          case "viewer":
            send({ type: "invite.create", role: "viewer", ttl_s: 3600 });
            break;
          case "revoke":
            send({ type: "link.revoke" });
            break;
          case "open":
          case "approve":
            send({ type: "link.set_admission", mode: rest[0] });
            notify("accent", rest[0] === "open" ? t("the room link lets people in at once") : t("you will be asked to let each person in"));
            break;
          default:
            notify("warn", usage("/invite [link | once | viewer | revoke | open | approve]"));
        }
        return true;
      case "import":
        if (!isHost) { notify("warn", t("only the host has an import address")); return true; }
        send({ type: "import.link" });
        return true;
      case "copy": {
        const reply = lastReply(feed);
        if (reply === "") {
          flash(t("nothing to copy yet"));
        } else {
          void copyText(reply).then((ok) => flash(ok ? t("copied the last reply") : t("your browser blocked the clipboard")));
        }
        return true;
      }
      case "cancel": {
        const entry = state.queue[Number(rest[0]) - 1];
        if (entry === undefined) {
          notify("warn", state.queue.length === 0 ? t("the queue is empty") : usage("/cancel <number from the queue>"));
        } else {
          send({ type: "queue.cancel", prompt_id: entry.prompt_id });
        }
        return true;
      }
      case "brief": {
        const [verb, mode] = rest;
        if (isHost && verb === "share" && ["off", "ask", "team"].includes(mode ?? "")) {
          send({ type: "session.set_briefing_sharing", mode: mode as "off" | "ask" | "team" });
        } else if (isHost) {
          notify("accent", t("this session shares briefings: {mode} (/brief share off|ask|team)", { mode: state.briefing_sharing }));
        } else {
          notify("warn", t("only the host decides who may ask for a briefing"));
        }
        return true;
      }
      case "access": {
        const people = mentionable(state, projection.meId);
        const [verb, ...names] = rest;
        if (projection.me?.role === "viewer") {
          send({ type: "access.request", note: rest.join(" ").trim() || null });
        } else if (!isHost) {
          notify("warn", t("you can already write"));
        } else if (verb === undefined) {
          const waiting = Object.values(state.access_requests);
          notify("accent", waiting.length === 0 ? t("nobody is asking to write") : waiting.map((ask) => `${ask.name}${ask.note ? `: ${ask.note}` : ""}`).join("\n"));
        } else {
          const person = findPerson(names.join(" "), people);
          if (person === null || !["allow", "deny", "revoke"].includes(verb)) {
            notify("warn", usage("/access [allow|deny|revoke <name>]"));
          } else if (verb === "revoke") {
            send({ type: "participant.set_role", participant_id: person.id, role: "viewer" });
          } else {
            send({ type: "access.decide", participant_id: person.id, decision: verb as "allow" | "deny" });
          }
        }
        return true;
      }
      case "handover": {
        const [verb, ...names] = rest;
        const offer = state.handover;
        if (verb === undefined) {
          notify("accent", offer === null ? t("the host is yours; /handover <name> offers it to someone here") : offer.accepted ? t("offered to {name}, who is taking it over", { name: offer.name }) : t("offered to {name}, waiting for their answer", { name: offer.name }));
        } else if (verb === "cancel") {
          send({ type: "host.handover_cancel" });
        } else {
          const person = findPerson([verb, ...names].join(" "), mentionable(state, projection.meId));
          if (person === null) {
            notify("warn", usage("/handover <name> | /handover cancel (see /who)"));
          } else if (person.role !== "participant") {
            notify("warn", t("{name} cannot write; give them the right first (/access allow {name})", { name: person.label }));
          } else {
            send({ type: "host.handover_offer", participant_id: person.id });
            notify("accent", t("waiting for {name} to take the host over, on their computer. It happens in their terminal", { name: person.label }));
          }
        }
        return true;
      }
      case "approver": {
        const [verb, ...names] = rest;
        if (verb === undefined) {
          const named = state.approvers.map((id) => participantName(state, id));
          notify("accent", named.length === 0 ? t("nobody can approve for you; /approver add <name>") : t("can approve for you: {names}", { names: named.join(", ") }));
        } else {
          const person = findPerson(names.join(" "), mentionable(state, projection.meId));
          if (person === null || (verb !== "add" && verb !== "rm")) {
            notify("warn", usage("/approver [add|rm <name>]"));
          } else if (verb === "add" && person.role !== "participant") {
            notify("warn", t("{name} cannot write; give them the right first (/access allow {name})", { name: person.label }));
          } else {
            send({ type: "approver.set", participant_id: person.id, enabled: verb === "add" });
          }
        }
        return true;
      }
      case "kick": {
        const person = findPerson(rest.join(" "), mentionable(state, projection.meId));
        if (person === null) {
          notify("warn", usage("/kick <name> (see /who)"));
        } else {
          send({ type: "participant.revoke", participant_id: person.id });
          notify("dim", t("{name} was removed from the session", { name: person.label }));
        }
        return true;
      }
      case "ask":
      case "task":
      case "review":
      case "handoff":
      case "tell":
        sendToInbox(found.name, rest.join(" "));
        return true;
      case "leave":
        onLeave();
        return true;
      case "preview": {
        if (!isHost) { notify("warn", t("only the host shares the preview")); return true; }
        const value = rest[0];
        const parsed = value === undefined || value === "off" ? null : parsePreviewInput(value);
        const title = rest.slice(1).join(" ").slice(0, PREVIEW_TITLE_CHARS);
        if (value === "off") {
          send({ type: "preview.set", port: null });
          notify("dim", t("the preview is no longer shared"));
        } else if (parsed?.ok) {
          send({ ...parsed.command, ...(title ? { title } : {}) });
          notify("accent", parsed.external ? t("{site} opens in everyone's preview, loaded by each browser", { site: parsed.label }) : t("{site} opens in everyone's preview", { site: parsed.label }));
        } else notify("warn", usage("/preview <port|url> [title] or /preview off"));
        return true;
      }
      case "draw":
        onDraw();
        return true;
      default:
        return assertNever(found.name);
    }
  };

  const slash = (text: string) => {
    if (isHostOnly(text, plugins) && !isHost) {
      notify("warn", t("/{command} is for the host", { command: commandName(text) }));
      return;
    }
    if (local(text)) {
      return;
    }
    try {
      const parsed = parseSlash(text, new Set(state.commands.map((command) => command.name)));
      if (parsed === null) {
        return;
      }
      if (parsed.type === "show.agents") {
        const lines = state.agents.map((agent) => `  ${agent.name}  ${agent.role}${agent.read_only ? "  read-only" : ""}  ${agent.description}`);
        notify("accent", ["agents", ...lines].join("\n"));
        return;
      }
      if (parsed.type === "show.usage") {
        const lines = state.usage.map(
          (line) =>
            `  ${line.role} · ${line.model}  ${line.agent || "conversation"}  ${line.uses}×  in ${line.usage.input_tokens}  out ${line.usage.output_tokens}  cache ${line.usage.cache_read_tokens}  wrote ${line.usage.cache_write_tokens}  ${cacheHitLabel(line.usage)}`.trimEnd(),
        );
        notify("accent", lines.length > 0 ? ["usage", ...lines].join("\n") : t("nothing spent yet in this session"));
        return;
      }
      if (parsed.type === "trace.get") {
        // /trace opens the panel on the latest run; /trace all on the whole session.
        session.openTrace(parsed.everything ? "session" : "run");
        return;
      }
      if (parsed.type === "show.context") {
        notify("accent", contextText(state.context));
        return;
      }
      if (parsed.type === "show.plugins") {
        const lines = state.plugins.map(
          (plugin) =>
            `  ${plugin.status === "loaded" ? "✓" : "✕"} ${plugin.name}  ${plugin.status === "loaded" ? [...plugin.commands.map((command) => `/${command}`), ...(plugin.tools ?? []).map((tool) => `${tool}()`)].join(" ") || t("no commands or tools") : (plugin.error ?? t("failed to load"))}`,
        );
        notify("accent", lines.length > 0 ? ["plugins", ...lines].join("\n") : t("no plugins yet: the host creates one with /plugins new <name>"));
        return;
      }
      if (parsed.type === "show.mcp") {
        const lines = state.mcp.map(
          (server) =>
            `  ${server.status === "ready" ? "●" : server.status === "failed" ? "✕" : "○"} ${server.name}  ${server.status === "ready" ? `${server.tools} tools` : server.status}${server.error ? `: ${server.error}` : ""}${server.launch ? `  ${server.launch}` : ""}`,
        );
        notify("accent", lines.length > 0 ? ["mcp", ...lines].join("\n") : t("no MCP servers yet: /mcp import or /mcp add <name> <command|url>"));
        return;
      }
      if (parsed.type === "show.skills") {
        const lines = state.skills.map((skill) => `  ${skill.name}${skill.builtin ? " (built-in)" : skill.scope === "global" ? " (global)" : ""}${skill.hidden ? ` (/skill:${skill.name} only)` : ""}${skill.always ? " (on)" : ""}  ${skill.description}`);
        notify(
          "accent",
          lines.length > 0 ? ["skills", ...lines, "", t("/skills search <query> finds more on skills.sh")].join("\n") : t("no skills yet: /skills search <query> finds some on skills.sh"),
        );
        return;
      }
      if (parsed.type === "show.policy") {
        const rules = state.policy.length > 0 ? state.policy.map((rule) => `${ruleLine(rule)}  [${rule.id}]`) : [t("no session rules")];
        notify("accent", [t("built-in rules: {count}", { count: projection.basePolicy.length }), ...rules].join("\n"));
        return;
      }
      const server = parsed.type === "mcp.toggle" ? state.mcp.find((item) => item.name === parsed.name) : undefined;
      send(parsed.type === "mcp.toggle" && server !== undefined ? mcpToggle(server, parsed.enabled) : parsed);
      if (parsed.type === "context.compact" && state.run !== null) {
        notify("dim", t("the agent compacts the context before its next step"));
      }
    } catch (error) {
      notify("warn", error instanceof SlashError ? error.message : String(error));
    }
  };

  // Null when the text is not chat.
  const chat = (text: string): "sent" | "refused" | null => {
    try {
      const intent = parseChat(text, state, projection.meId);
      if (intent === null) {
        return null;
      }
      send(intent.command);
    } catch (error) {
      notify("warn", error instanceof SlashError ? error.message : String(error));
      return "refused";
    }
    return "sent";
  };

  /**
   * Sends what the box holds. `clear` says the box can be emptied (a refused message stays in it for the
   * person to fix), `withFiles` that the attached files went with it.
   */
  return (text: string, files: string[] = []): SubmitResult => {
    if (routeOf(text || "x", state, projection.meId).label === "watching") {
      notify("warn", t("you are only watching. /access asks the host for the right to write"));
      return { clear: false, withFiles: false };
    }
    if (files.length > 0) {
      const prompt = !editing && (text === "" || ((!text.startsWith("/") || isSkillCommand(text)) && parseChatSafe(text) === null));
      if (!prompt) {
        notify("warn", t("Files go with a prompt to the agent. Send them with a plain message."));
        return { clear: text !== "" && submitText(text), withFiles: false };
      }
      send({ type: "prompt.submit", text: text || t("See the attached files."), delivery: "steer", attachments: files });
      return { clear: true, withFiles: true };
    }
    return { clear: submitText(text), withFiles: false };
  };

  function parseChatSafe(text: string) {
    try {
      return parseChat(text, state, projection.meId);
    } catch {
      return "chat";
    }
  }

  /** False when the text was refused, so the box keeps it. */
  function submitText(text: string): boolean {
    if (text === "") return false;
    if (editing) {
      send({ type: "proposal.decide", proposal_id: editing.id, decision: "approve", edited_text: text });
      onEdited();
      return true;
    }
    const chatted = chat(text);
    if (chatted !== null) return chatted === "sent";
    if (text.startsWith("/") && !isSkillCommand(text)) {
      slash(text);
    } else {
      send({ type: "prompt.submit", text, delivery: "steer" });
    }
    return true;
  }
}
