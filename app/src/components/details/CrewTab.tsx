// Everyone the agent can hand work to, in one place: sub-agents on this computer (turn them on or
// off, add one from a template), teammates' agents lent to this session, and the team's other
// sessions. For the last two the host picks how much the agent may do on its own: ask first,
// go ahead, or never.
import { lang, t } from "~/i18n";
import type { AgentView, BackgroundView, Command, FeedItem, PolicyRuleView, Projection } from "@plural/client";

type PolicyAction = PolicyRuleView["action"];
import { EllipsisIcon, GlobeIcon, PlusIcon, SquareIcon, TerminalIcon, Trash2Icon, UsersRoundIcon } from "lucide-react";
import { useState } from "react";
import { cn } from "~/lib/utils";
import { Avatar } from "../chat/Timeline";
import { Button } from "../ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Critter, CrewStage } from "./Crew";

interface Template {
  name: string;
  label: string;
  description: string;
  prompt: string;
  tools: string[];
  model: "fast" | "main";
}

// Starting points; the host edits the file later if they want more.
const TEMPLATES: Template[] = [
  {
    name: "reviewer",
    label: "Reviewer",
    description: "Reviews a change for bugs, risky edges and missing tests, and reports findings with path:line.",
    prompt: "You review code changes. Read the diff and the code around it. Report real problems only: bugs, unhandled cases, security issues, missing tests. Cite path:line for each. Do not rewrite the code.",
    tools: ["read", "grep", "glob", "ls", "bash"],
    model: "main",
  },
  {
    name: "tester",
    label: "Test runner",
    description: "Runs the project's tests or a given test, and reports what failed and why.",
    prompt: "You run tests. Find how this project runs its tests, run the ones asked for (or all), and report failures with the error and the likely cause. Do not change code.",
    tools: ["read", "grep", "glob", "ls", "bash"],
    model: "fast",
  },
  {
    name: "docs",
    label: "Docs writer",
    description: "Writes or updates docs and comments for code it is pointed at.",
    prompt: "You write documentation. Read the code you are pointed at and write clear, short docs in the project's existing style. Report the files you changed.",
    tools: ["read", "grep", "glob", "ls", "edit", "write"],
    model: "fast",
  },
];

const POLICY: { value: PolicyAction; label: string }[] = [
  { value: "ask", label: "Ask me" },
  { value: "allow", label: "Allow" },
  { value: "deny", label: "Off" },
];

function Segmented({ value, onChange, disabled }: { value: PolicyAction; onChange: (value: PolicyAction) => void; disabled: boolean }) {
  return (
    <div className="inline-flex rounded-lg bg-foreground/[0.06] p-0.5" role="radiogroup">
      {POLICY.map((option) => (
        <button
          key={option.value}
          type="button"
          role="radio"
          aria-checked={value === option.value}
          disabled={disabled}
          onClick={() => onChange(option.value)}
          className={cn(
            "h-6 rounded-md px-2 text-2xs transition-[background-color,color] duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] disabled:cursor-default",
            value === option.value ? "bg-background text-foreground shadow-sm" : "text-muted-foreground enabled:hover:text-foreground",
          )}
        >
          {t(option.label)}
        </button>
      ))}
    </div>
  );
}

export function Switch({ on, onChange, disabled, label }: { on: boolean; onChange: (on: boolean) => void; disabled: boolean; label: string }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className={cn("relative h-5 w-9 shrink-0 rounded-full transition-colors duration-200 disabled:opacity-60", on ? "bg-primary" : "bg-foreground/15")}
    >
      <span className={cn("absolute top-0.5 left-0.5 size-4 rounded-full bg-white shadow transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)]", on ? "translate-x-4" : "translate-x-0")} />
    </button>
  );
}

function Section({ icon, title, note, action, children }: { icon: React.ReactNode; title: string; note: string; action?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="mb-5">
      <div className="mb-1 flex items-center gap-2">
        <span className="text-muted-foreground">{icon}</span>
        <h3 className="flex-1 text-xs font-medium text-foreground">{title}</h3>
        {action}
      </div>
      <p className="mb-2 text-2xs leading-relaxed text-muted-foreground">{note}</p>
      <div className="flex flex-col gap-1">{children}</div>
    </section>
  );
}

function SubAgent({ agent, isHost, send }: { agent: AgentView; isHost: boolean; send: (command: Command) => void }) {
  const on = agent.enabled !== false;
  return (
    <div className={cn("group flex items-start gap-2.5 rounded-xl px-2 py-2 transition hover:bg-accent/50", !on && "opacity-55")}>
      <Critter name={agent.name} mood={on ? "idle" : "failed"} size={26} />
      <div className="min-w-0 flex-1">
        <div className="flex min-w-0 items-center gap-1.5">
          <span className="truncate font-mono text-xs text-foreground">{agent.name}</span>
          <span className="shrink-0 rounded-full bg-foreground/[0.06] px-1.5 text-3xs text-muted-foreground">{agent.role === "main" ? t("main model") : t("fast model")}</span>
          <span className="shrink-0 rounded-full bg-foreground/[0.06] px-1.5 text-3xs text-muted-foreground">{agent.read_only ? t("reads") : t("edits")}</span>
        </div>
        <p className="line-clamp-2 text-2xs leading-relaxed text-muted-foreground">{agent.description}</p>
      </div>
      {isHost && agent.scope !== null ? (
        <Menu>
          <MenuTrigger render={<Button size="icon-xs" variant="ghost" className="opacity-0 group-hover:opacity-100 focus-visible:opacity-100 data-popup-open:opacity-100 pointer-coarse:opacity-100" />} aria-label={t("More for {name}", { name: agent.name })}>
            <EllipsisIcon />
          </MenuTrigger>
          <MenuPopup align="end">
            <MenuItem variant="destructive" onClick={() => send({ type: "agents.remove", name: agent.name })}>
              <Trash2Icon /> {t("Delete {name}", { name: agent.name })}
            </MenuItem>
          </MenuPopup>
        </Menu>
      ) : null}
      <Switch on={on} disabled={!isHost} label={t("Use {name}", { name: agent.name })} onChange={(enabled) => send({ type: "agents.toggle", name: agent.name, enabled })} />
    </div>
  );
}

/** The action the agent gets for a tool: the session's own rule for every call, or the default. */
function actionFor(projection: Projection, tool: string): PolicyAction {
  const own = [...projection.state.policy].reverse().find((rule) => rule.tool === tool && rule.pattern === "*");
  return own?.action ?? projection.basePolicy.find((rule) => rule.tool === tool && rule.pattern === "*")?.action ?? "ask";
}

function setAction(projection: Projection, tool: string, action: PolicyAction, send: (command: Command) => void): void {
  for (const rule of projection.state.policy) if (rule.tool === tool && rule.pattern === "*") send({ type: "policy.remove", rule_id: rule.id });
  send({ type: "policy.add", tool, pattern: "*", action });
}

/** What the agent left running, since when, and the way to stop it. */
function Running({ commands, isHost, send }: { commands: readonly BackgroundView[]; isHost: boolean; send: (command: Command) => void }) {
  if (commands.length === 0) return null;
  return (
    <Section icon={<span aria-hidden className="block size-1.5 animate-pulse rounded-full bg-primary motion-reduce:animate-none" />} title={t("Running in the background")} note={t("The agent is told when one ends and goes on by itself.")}>
      {commands.map((command) => (
        <div key={command.id} className="flex items-center gap-2.5 rounded-xl px-2 py-1.5 transition hover:bg-accent/50">
          {command.agent ? <Critter name={command.about || command.command} mood="working" size={18} /> : <TerminalIcon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
          <div className="min-w-0 flex-1" title={command.command}>
            <p className="truncate text-xs text-foreground">{command.about || command.command}</p>
            <p className="text-2xs text-muted-foreground tabular-nums">{t("Since {time}", { time: clock(command.started_at) })}</p>
          </div>
          {isHost ? (
            <Button size="icon-xs" variant="ghost-muted" aria-label={t("Stop")} title={t("Stop")} onClick={() => send({ type: "background.stop", id: command.id })}>
              <SquareIcon className="size-3 fill-current" />
            </Button>
          ) : null}
        </div>
      ))}
    </Section>
  );
}

function clock(at: string): string {
  return new Intl.DateTimeFormat(lang(), { hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(at));
}

export function CrewTab({ projection, isHost, send, items }: { projection: Projection; isHost: boolean; send: (command: Command) => void; items: FeedItem[] }) {
  const state = projection.state;
  const [made, setMade] = useState<string | null>(null);
  const lent = Object.values(state.helpers ?? {});
  const taken = new Set(state.agents.map((agent) => agent.name));
  return (
    <>
      <CrewStage agents={state.agents.filter((agent) => agent.enabled !== false)} items={items} />

      <Running commands={state.background ?? []} isHost={isHost} send={send} />

      <Section
        icon={<UsersRoundIcon className="size-3.5" />}
        title={t("Sub-agents on this computer")}
        note={t("The agent hands them a task and gets a short report. Turned off, it never uses them.")}
        action={
          isHost ? (
            <Menu>
              <MenuTrigger render={<Button size="xs" variant="ghost-muted" />}>
                <PlusIcon /> {t("Add")}
              </MenuTrigger>
              <MenuPopup align="end" className="min-w-64">
                <MenuGroup>
                  <MenuGroupLabel>{t("Start from")}</MenuGroupLabel>
                  {TEMPLATES.map((template) => (
                    <MenuItem
                      key={template.name}
                      disabled={taken.has(template.name)}
                      onClick={() => {
                        send({ type: "agents.create", name: template.name, description: template.description, prompt: template.prompt, tools: template.tools, model: template.model, scope: "project" });
                        setMade(template.label);
                      }}
                    >
                      <Critter name={template.name} mood="idle" size={18} />
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm">{t(template.label)}</span>
                        <span className="block truncate text-2xs text-muted-foreground">{t(template.description)}</span>
                      </span>
                    </MenuItem>
                  ))}
                </MenuGroup>
                <MenuSeparator />
                <div className="max-w-64 px-2 py-1.5 text-2xs text-muted-foreground">{t("Saved to {folder} in this project, like Claude Code's agents.", { folder: ".agents/agents" })}</div>
              </MenuPopup>
            </Menu>
          ) : undefined
        }
      >
        {state.agents.map((agent) => (
          <SubAgent key={agent.name} agent={agent} isHost={isHost} send={send} />
        ))}
        {made ? <p className="px-2 text-2xs text-success">{t("{name} is added", { name: t(made) })}</p> : null}
      </Section>

      <Section
        icon={<UsersRoundIcon className="size-3.5" />}
        title={t("Teammates' agents")}
        note={t("Agents people in this session lend. They run on their computers, in their folders.")}
        action={<Segmented value={actionFor(projection, "teammate")} disabled={!isHost} onChange={(action) => setAction(projection, "teammate", action, send)} />}
      >
        {lent.length === 0 ? (
          <p className="rounded-xl border border-dashed px-3 py-3 text-center text-2xs text-muted-foreground">{t("Nobody lends an agent yet. A guest lends theirs from the session menu.")}</p>
        ) : (
          lent.map((helper) => {
            const person = state.participants[helper.participant_id];
            const busy = Object.values(state.delegations ?? {}).some((task) => task.to === helper.participant_id);
            return (
              <div key={helper.participant_id} className="flex items-center gap-2.5 rounded-xl px-2 py-2">
                <span className="relative">
                  <Avatar name={person?.name ?? helper.participant_id} className="size-6" />
                  <span className="absolute -end-1.5 -bottom-1.5 rounded-md bg-background p-px">
                    <Critter name={person?.name ?? helper.participant_id} mood={busy ? "working" : "idle"} size={14} />
                  </span>
                </span>
                <span className="min-w-0 flex-1 truncate text-xs">
                  {t("{name}'s {agent}", { name: person?.name ?? t("someone"), agent: helper.agent })}
                </span>
                <span className={cn("text-2xs", busy ? "activity-dots text-foreground/80" : "text-muted-foreground")}>{busy ? t("on a task") : t("not busy")}</span>
              </div>
            );
          })
        )}
      </Section>

      <Section
        icon={<GlobeIcon className="size-3.5" />}
        title={t("The organization's other sessions")}
        note={t("The agent may ask another session of your organization, which answers from its own repository.")}
        action={<Segmented value={actionFor(projection, "ask_session")} disabled={!isHost} onChange={(action) => setAction(projection, "ask_session", action, send)} />}
      >
        {null}
      </Section>
    </>
  );
}
