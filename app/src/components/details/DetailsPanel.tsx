// The session's details beside the chat, as T3 Code's thread details panel sits beside a thread:
// who is here, and what the agent can use (skills, plugins, MCP servers, sub-agents, rules), what
// it spent, and the trace of what it did.
import { shell } from "~/platform";
import { AGENT_MENTION, canBeApprover, canBeTrusted, canHandOver, isTrusted, label, ruleLine, shortTokens, type BriefingSharing, type FeedItem, type Command, type Participant, type Projection, type SessionState, type SkillHit, type Span } from "@plural/client";
import {
  ActivityIcon,
  ArrowLeftRightIcon,
  BlocksIcon,
  BotIcon,
  ChevronRightIcon,
  CircleDotIcon,
  CoinsIcon,
  EllipsisIcon,
  EyeIcon,
  GitCompareArrowsIcon,
  PlugIcon,
  PlusIcon,
  PowerIcon,
  RefreshCwIcon,
  ScrollTextIcon,
  SearchIcon,
  ShieldCheckIcon,
  ZapIcon,
  SparklesIcon,
  Trash2Icon,
  UsersIcon,
  XIcon,
} from "lucide-react";
import { lazy, Suspense, useCallback, useEffect, useMemo, useState, type ReactNode } from "react";
import { ContextMap } from "../chat/ContextMap";
import { cn } from "~/lib/utils";
import { useShortcutKeys } from "~/state/shortcuts";
import { Avatar } from "../chat/Timeline";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Menu, MenuItem, MenuPopup, MenuSeparator, MenuTrigger } from "../ui/menu";
import { Tip } from "../ui/tip";
import { Segmented } from "../ui/segmented";
import { BRIEFING_CHOICES } from "~/lib/roomSettings";
import { Spinner } from "../ui/spinner";
import { ResizeHandle } from "../ResizeHandle";
import { CONNECTORS } from "~/lib/connectors";
import { holdsKeys, mcpTarget, mcpToggle } from "~/lib/mcpTarget";
import { CrewStage } from "./Crew";
import { CrewTab } from "./CrewTab";
import { ChangesTab } from "./ChangesTab";
import { CallGraphView } from "./CallGraph";
import type { Changes } from "~/session/useChanges";
import type { Trace, TraceTab } from "~/session/useSession";
import { lang, t } from "~/i18n";

export type DetailsTab = "people" | "skills" | "plugins" | "mcp" | "agents" | "rules" | "usage" | "trace" | "changes";

export const TABS: { id: DetailsTab; label: string; icon: typeof UsersIcon }[] = [
  { id: "people", label: "Room", icon: UsersIcon },
  { id: "changes", label: "Changes", icon: GitCompareArrowsIcon },
  { id: "skills", label: "Skills", icon: SparklesIcon },
  { id: "plugins", label: "Plugins", icon: BlocksIcon },
  { id: "mcp", label: "MCP", icon: PlugIcon },
  { id: "agents", label: "Crew", icon: BotIcon },
  { id: "rules", label: "Rules", icon: ShieldCheckIcon },
  { id: "usage", label: "Usage", icon: CoinsIcon },
  { id: "trace", label: "Trace", icon: ActivityIcon },
];

interface DetailsProps {
  tab: DetailsTab;
  onTab: (tab: DetailsTab) => void;
  projection: Projection;
  isHost: boolean;
  send: (command: Command) => void;
  skillHits: { query: string; hits: SkillHit[] } | null;
  trace: Trace | null;
  onTrace: (tab: TraceTab) => void;
  onClose: () => void;
  items: FeedItem[];
  width: number;
  onWidth: (width: number) => void;
  /** Git in the folder of a session this app hosts; null when the folder is not on this computer. */
  changes: Changes | null;
  /** The agent's last answer. */
  said: string;
  onOpenDiff: (file: string | null, commit: string | null) => void;
  /** Shows the whole work by chapter. */
  onOpenStory: () => void;
  /** The session was ended from here, with the worktree it worked in. */
  onSessionEnded: () => void;
  /** The host chose to hand its seat to this person: the session confirms before it offers. */
  onHandover?: (person: Participant) => void;
}

export function DetailsPanel(props: DetailsProps) {
  const keys = useShortcutKeys();
  const { onTab } = props;
  // A joined session has no folder here, so it has no Changes tab.
  const tabs = props.changes === null ? TABS.filter((item) => item.id !== "changes") : TABS;
  const tab = tabs.some((item) => item.id === props.tab) ? props.tab : "people";
  return (
    <aside aria-label={t("Session details")} className="absolute inset-y-0 end-0 z-30 flex animate-panel-in max-w-[min(22rem,calc(100%-2rem))] min-w-[min(17.5rem,100%)] shrink flex-col border-s bg-card shadow-[0_24px_64px_-24px_rgb(0_0_0/45%)] @4xl:relative @4xl:max-w-[45%] @4xl:bg-sidebar/40 @4xl:shadow-none phone:w-full! phone:max-w-full phone:border-s-0" style={{ width: props.width }}>
      <ResizeHandle side="right" width={props.width} onWidth={props.onWidth} />
      <div className="drag-region flex h-(--workspace-topbar-height) shrink-0 items-center gap-1 border-b px-2" role="tablist" aria-label={t("Session details")}>
        <div className="no-drag scrollbar-none flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto">
          {tabs.map((item) => (
            <Tip key={item.id} label={t(item.label)}>
              <button
                type="button"
                role="tab"
                data-tour={item.id === "people" ? "people-tab" : item.id === "changes" ? "changes-tab" : undefined}
                onClick={() => onTab(item.id)}
                aria-label={t(item.label)}
                aria-selected={tab === item.id}
                className={cn(
                  "flex h-7 min-w-6 flex-1 shrink-0 items-center justify-center phone:h-10 rounded-md transition-colors duration-150 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none",
                  tab === item.id ? "bg-accent text-foreground ring-1 ring-foreground/8" : "text-muted-foreground hover:bg-accent/60 hover:text-foreground",
                )}
              >
                <item.icon className="size-3.5" />
              </button>
            </Tip>
          ))}
        </div>
        <Tip label={t("Close")} keys={keys("details")}>
          <Button size="icon-xs" variant="ghost-muted" className="no-drag" aria-label={t("Close")} onClick={props.onClose}>
            <XIcon />
          </Button>
        </Tip>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto p-3">
        <h2 className="mb-3 px-1 text-sm font-semibold">{t(TABS.find((item) => item.id === tab)?.label ?? "")}</h2>
        {tab === "people" ? <People {...props} /> : null}
        {tab === "changes" && props.changes !== null ? <div data-tour="changes"><ChangesTab changes={props.changes} running={props.projection.state.run !== null} said={props.said} onOpen={props.onOpenDiff} onStory={props.onOpenStory} onAsk={(text) => props.send({ type: "prompt.submit", text })} onSessionEnded={props.onSessionEnded} /></div> : null}
        {tab === "skills" ? <Skills {...props} /> : null}
        {tab === "plugins" ? <Plugins {...props} /> : null}
        {tab === "mcp" ? <Mcp {...props} /> : null}
        {tab === "agents" ? <CrewTab projection={props.projection} isHost={props.isHost} send={props.send} items={props.items} /> : null}
        {tab === "rules" ? <Rules {...props} /> : null}
        {tab === "usage" ? <UsagePane {...props} /> : null}
        {tab === "trace" ? <TracePane {...props} /> : null}
      </div>
    </aside>
  );
}

function Heading({ title, action }: { title: string; action?: ReactNode }) {
  return (
    <div className="mb-2 flex items-center justify-between gap-2">
      <p className="text-xs font-medium text-muted-foreground">{title}</p>
      {action}
    </div>
  );
}

function Row({ icon, title, detail, badge, actions, children }: { icon?: ReactNode; title: ReactNode; detail?: ReactNode; badge?: ReactNode; actions?: ReactNode; children?: ReactNode }) {
  return (
    <div className="group flex items-start gap-2.5 rounded-xl px-2 py-2 hover:bg-accent/60">
      {icon ? <span className="mt-0.5 shrink-0 text-muted-foreground">{icon}</span> : null}
      <div className="min-w-0 flex-1">
        <p className="flex items-center gap-1.5 truncate text-sm">
          <span className="truncate">{title}</span> {badge}
        </p>
        {detail ? <p className="line-clamp-2 text-2xs text-muted-foreground">{detail}</p> : null}
        {children}
      </div>
      {actions ? <div className="flex shrink-0 items-center gap-0.5 opacity-0 transition group-hover:opacity-100 focus-within:opacity-100 has-[[data-popup-open]]:opacity-100 pointer-coarse:opacity-100">{actions}</div> : null}
    </div>
  );
}

function Empty({ children }: { children: ReactNode }) {
  return <p className="rounded-xl border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">{children}</p>;
}

function Field({ value, onChange, placeholder, mono = false, invalid = false }: { value: string; onChange: (value: string) => void; placeholder: string; mono?: boolean; invalid?: boolean }) {
  return <input value={value} onChange={(event) => onChange(event.target.value)} placeholder={placeholder} aria-label={placeholder} aria-invalid={invalid || undefined} className={cn("h-8 w-full rounded-lg border border-input bg-background px-2.5 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring aria-invalid:border-destructive", mono && "font-mono")} />;
}

/** One of the room's settings: what it is, its choices side by side, and what the picked one means. */
function Setting<T extends string>({ label, value, options, onChange }: { label: string; value: T; options: { id: T; label: string; means: string }[]; onChange: (id: T) => void }) {
  return (
    <div className="flex flex-col gap-1.5 px-1">
      <p className="text-xs text-foreground/85">{label}</p>
      <Segmented label={label} value={value} options={options.map((option) => ({ id: option.id, label: option.label, title: option.means }))} onChange={onChange} />
      <p className="text-2xs text-muted-foreground">{options.find((option) => option.id === value)?.means}</p>
    </div>
  );
}

/** The room's settings, for its host, in sight beside the session rather than in its menu. */
function RoomSettings({ projection, send }: DetailsProps) {
  const state = projection.state;
  const tag = `@${AGENT_MENTION.label}`;
  return (
    <section aria-label={t("Room settings")} className="mt-4 flex flex-col gap-4 border-t pt-4">
      <p className="px-1 text-xs font-medium text-muted-foreground">{t("Room settings")}</p>
      <Setting label={t("Who the agent answers")} value={state.chat_mode} onChange={(mode) => send({ type: "session.set_chat_mode", mode })} options={[{ id: "all", label: t("Everyone"), means: t("Every message") }, { id: "mention", label: tag, means: t("Only {tag}, the rest is team chat", { tag }) }]} />
      <Setting label={t("Guests' prompts")} value={state.prompt_mode} onChange={(mode) => send({ type: "session.set_prompt_mode", mode })} options={[{ id: "open", label: t("Straight in"), means: t("Go straight to the agent") }, { id: "review", label: t("I review"), means: t("Wait for my review") }]} />
      <Setting label={t("Whose agent answers guests")} value={state.guest_agent ?? "host"} onChange={(mode) => send({ type: "session.set_guest_agent", mode })} options={[{ id: "host", label: t("Mine"), means: t("Mine, on this computer") }, { id: "own", label: t("Theirs"), means: t("Their own, if they lend one") }]} />
      <Setting label={t("Room link")} value={state.admission} onChange={(mode) => send({ type: "link.set_admission", mode })} options={[{ id: "approve", label: t("Ask me"), means: t("Ask me before letting someone in") }, { id: "open", label: t("Anyone"), means: t("Let anyone with the link in") }]} />
      <Setting<BriefingSharing> label={t("Briefings of this session")} value={state.briefing_sharing} onChange={(mode) => send({ type: "session.set_briefing_sharing", mode })} options={BRIEFING_CHOICES.map((choice) => ({ id: choice.id, label: t(choice.short), means: t(choice.label) }))} />
    </section>
  );
}

/** Why what was typed under "Add by hand" cannot be sent, in the person's language. */
const MCP_PROBLEMS = {
  quote: () => t("A quote is left open: close it, or the command reaches the server in pieces."),
  header: () => t('After a URL only headers go, each as -H "Name: value".'),
  command: () => t("There are only variables here: add the command to run after them."),
} as const;

function People(props: DetailsProps) {
  const { projection, isHost, send, onHandover } = props;
  const state = projection.state;
  const people = Object.values(state.participants).sort((a, b) => Number(b.connected) - Number(a.connected));
  return (
    <>
      <div data-tour="people">
      <Heading title={t("{count} in this session", { count: people.length })} />
      {people.map((person) => {
        const approver = state.approvers.includes(person.id);
        const trusted = isTrusted(state, person.id);
        return (
          <Row
            key={person.id}
            icon={<Avatar name={label(state, person)} className={cn(!person.connected && "opacity-40")} />}
            title={
              <>
                {label(state, person)}
                {person.id === projection.meId ? <span className="text-muted-foreground"> {t("(you)")}</span> : null}
                {trusted ? (
                  <span className="ml-1.5 inline-flex items-center gap-0.5 rounded-full bg-destructive/10 px-1.5 py-px align-middle text-[10px] font-medium text-destructive-foreground" title={t("Trusted: what their prompts start writes and runs without asking the host")}>
                    <ZapIcon className="size-2.5" /> {t("trusted")}
                  </span>
                ) : null}
              </>
            }
            detail={[t(person.role), projection.typing.has(person.id) && person.id !== projection.meId ? t("typing…") : null, approver && person.role === "participant" ? t("approves for the host") : null, person.connected ? (person.sealed ? null : t("not encrypted")) : t("offline"), state.helpers?.[person.id] ? t("lends their {agent}", { agent: state.helpers[person.id]!.agent }) : null].filter(Boolean).join(" · ")}
            actions={
              isHost && person.role !== "host" ? (
                <Menu>
                  <MenuTrigger render={<Button size="icon-xs" variant="ghost-muted" />} aria-label={t("Manage {name}", { name: person.name })}>
                    <EllipsisIcon />
                  </MenuTrigger>
                  <MenuPopup align="end">
                    {onHandover && canHandOver(state, person, isHost) ? (
                      <MenuItem onClick={() => onHandover(person)}>
                        <ArrowLeftRightIcon /> {t("Hand over the host")}
                      </MenuItem>
                    ) : null}
                    {canBeApprover(person) ? (
                      <MenuItem onClick={() => send({ type: "approver.set", participant_id: person.id, enabled: !approver })}>
                        <ShieldCheckIcon /> {approver ? t("Stop approving for me") : t("Let them approve for me")}
                      </MenuItem>
                    ) : null}
                    {/* Trusting is danger mode for one person: turned on only at the computer (ADR 0039). */}
                    {(canBeTrusted(person) && shell().kind === "desktop") || trusted ? (
                      <MenuItem
                        variant={trusted ? undefined : "destructive"}
                        onClick={() => {
                          if (trusted || window.confirm(t("Trust {name}? What their prompts start will edit files and run commands on your computer without asking you, until they leave or the session restarts. Folders outside the project and protected files still ask.", { name: person.name }))) {
                            send({ type: "trusted.set", participant_id: person.id, enabled: !trusted });
                          }
                        }}
                      >
                        <ZapIcon /> {trusted ? t("Ask me again for their runs") : t("Trust: run their prompts without asking")}
                      </MenuItem>
                    ) : null}
                    <MenuItem onClick={() => send({ type: "participant.set_role", participant_id: person.id, role: person.role === "viewer" ? "participant" : "viewer" })}>
                      <EyeIcon /> {person.role === "viewer" ? t("Let write") : t("Watch only")}
                    </MenuItem>
                    <MenuSeparator />
                    <MenuItem variant="destructive" onClick={() => send({ type: "participant.revoke", participant_id: person.id })}>
                      <Trash2Icon /> {t("Remove")}
                    </MenuItem>
                  </MenuPopup>
                </Menu>
              ) : undefined
            }
          />
        );
      })}
      </div>
      {isHost ? <RoomSettings {...props} /> : people.length === 0 ? null : <p className="mt-4 border-t px-1 pt-4 text-2xs text-muted-foreground">{t("The host sets who the agent answers and who gets in.")}</p>}
    </>
  );
}

function Skills({ projection, isHost, send, skillHits }: DetailsProps) {
  const [query, setQuery] = useState("");
  const skills = projection.state.skills.filter((skill) => !skill.hidden);
  return (
    <>
      {isHost ? (
        <div className="mb-4">
          <Heading title={t("Find on skills.sh")} />
          <form
            className="flex gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (query.trim()) send({ type: "skills.search", query: query.trim() });
            }}
          >
            <Field value={query} onChange={setQuery} placeholder="react, testing, docs…" />
            <Button size="icon-sm" variant="outline" type="submit" aria-label={t("Search")}>
              <SearchIcon />
            </Button>
          </form>
          {skillHits ? (
            <div className="mt-2">
              {skillHits.hits.length === 0 ? <Empty>{t("Nothing found for “{query}”.", { query: skillHits.query })}</Empty> : null}
              {skillHits.hits.slice(0, 8).map((hit) => (
                <Row
                  key={hit.package}
                  icon={<SparklesIcon className="size-4" />}
                  title={hit.name}
                  detail={`${hit.package} · ${t("Installs: {count}", { count: hit.installs.toLocaleString(lang()) })}`}
                  actions={
                    <Button size="xs" variant="outline" onClick={() => send({ type: "skills.install", package: hit.package, scope: "project" })}>
                      <PlusIcon /> {t("Add")}
                    </Button>
                  }
                />
              ))}
            </div>
          ) : null}
        </div>
      ) : null}
      <Heading title={t("{count} {count:skill|skills} the agent can use", { count: skills.length })} />
      {skills.length === 0 ? <Empty>{t("No skills yet.")}</Empty> : null}
      {skills.map((skill) => (
        <Row
          key={skill.name}
          icon={<SparklesIcon className="size-4" />}
          title={skill.name}
          badge={skill.builtin ? <Badge variant="secondary" size="sm">{t("built-in")}</Badge> : skill.scope === "global" ? <Badge variant="outline" size="sm">{t("on this computer")}</Badge> : null}
          detail={skill.description}
          actions={
            isHost && !skill.builtin ? (
              <Button size="icon-xs" variant="ghost-destructive" title={t("Remove")} onClick={() => send({ type: "skills.remove", name: skill.name })}>
                <Trash2Icon />
              </Button>
            ) : undefined
          }
        />
      ))}
    </>
  );
}

function Plugins({ projection, isHost, send }: DetailsProps) {
  const [name, setName] = useState("");
  const plugins = projection.state.plugins;
  return (
    <>
      {isHost ? (
        <div className="mb-4">
          <Heading
            title={t("Make a plugin")}
            action={
              <Button size="xs" variant="ghost-muted" onClick={() => send({ type: "plugins.reload" })}>
                <RefreshCwIcon /> {t("Reload")}
              </Button>
            }
          />
          <form
            className="flex gap-1.5"
            onSubmit={(event) => {
              event.preventDefault();
              if (name.trim()) {
                send({ type: "plugins.create", name: name.trim() });
                setName("");
              }
            }}
          >
            <Field value={name} onChange={setName} placeholder="my-plugin" mono />
            <Button size="sm" type="submit">
              <PlusIcon /> {t("Create")}
            </Button>
          </form>
          <p className="mt-1.5 text-2xs text-muted-foreground">{t("Writes a starter plugin into the project. Ask the agent to fill it in, then reload.")}</p>
        </div>
      ) : null}
      <Heading title={plugins.length === 1 ? t("1 plugin") : t("{count} plugins", { count: plugins.length })} />
      {plugins.length === 0 ? <Empty>{t("No plugins loaded.")}</Empty> : null}
      {plugins.map((plugin) => (
        <Row
          key={plugin.name}
          icon={<BlocksIcon className="size-4" />}
          title={plugin.name}
          badge={plugin.status === "loaded" ? <Badge variant="success" size="sm">{t("loaded")}</Badge> : <Badge variant="error" size="sm">{t("failed")}</Badge>}
          detail={plugin.error ?? ([...plugin.commands.map((command) => `/${command}`), ...plugin.tools.map((tool) => `${tool}()`)].join(" ") || plugin.path)}
          actions={
            isHost ? (
              <Button size="icon-xs" variant="ghost-destructive" title={t("Remove")} onClick={() => send({ type: "plugins.remove", name: plugin.name })}>
                <Trash2Icon />
              </Button>
            ) : undefined
          }
        />
      ))}
    </>
  );
}

// Its controls are a library of their own, which nothing on the way to a session needs.
const McpStore = lazy(() => import("./McpStore").then((module) => ({ default: module.McpStore })));

function Mcp({ projection, isHost, send }: DetailsProps) {
  const [store, setStore] = useState<boolean | null>(null);
  const [name, setName] = useState("");
  const [target, setTarget] = useState("");
  const servers = projection.state.mcp;
  const [problem, setProblem] = useState<string | null>(null);
  const add = () => {
    if (!name.trim()) return;
    const parsed = mcpTarget(target);
    if (!parsed.ok) {
      setProblem(parsed.problem === "empty" ? null : MCP_PROBLEMS[parsed.problem]());
      return;
    }
    const scope = holdsKeys(parsed) ? "global" : "project";
    send("url" in parsed ? { type: "mcp.add", name: name.trim(), url: parsed.url, headers: parsed.headers, scope } : { type: "mcp.add", name: name.trim(), command: parsed.command, args: parsed.args, env: parsed.env, scope });
    setName("");
    setTarget("");
    setProblem(null);
  };
  return (
    <>
      {isHost ? (
        <>
          <button
            type="button"
            onClick={() => setStore(true)}
            className="group mb-4 flex w-full items-center gap-3 overflow-hidden rounded-2xl bg-[radial-gradient(120%_120%_at_0%_0%,color-mix(in_srgb,var(--primary)_28%,transparent),transparent_60%)] p-3 text-left ring-1 ring-foreground/10 transition hover:ring-primary/50"
          >
            <span className="flex -space-x-1.5">
              {CONNECTORS.slice(0, 4).map((connector) => (
                <span key={connector.id} className="flex size-7 items-center justify-center rounded-lg bg-white ring-2 ring-card">
                  {connector.icon ? (
                    <svg viewBox="0 0 24 24" className="size-4" fill={Number.parseInt(connector.icon.hex, 16) < 0x333333 ? "#000" : `#${connector.icon.hex}`}>
                      <path d={connector.icon.path} />
                    </svg>
                  ) : (
                    <span className="text-xs font-bold text-black">{connector.name[0]}</span>
                  )}
                </span>
              ))}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium">{t("Browse the MCP store")}</span>
              <span className="block text-2xs text-muted-foreground">{t("{names} and more", { names: "Context7, GitHub, Linear, Notion, Higgsfield" })}</span>
            </span>
            <ChevronRightIcon className="size-4 text-muted-foreground transition group-hover:translate-x-0.5" />
          </button>
          {store !== null ? (
            <Suspense fallback={null}>
              <McpStore open={store} onOpenChange={setStore} servers={projection.state.mcp} send={send} />
            </Suspense>
          ) : null}
        </>
      ) : null}
      {isHost ? (
        <form
          className="mb-4 flex flex-col gap-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            add();
          }}
        >
          <Heading title={t("Add by hand")} />
          <Field value={name} onChange={setName} placeholder={t("name")} mono />
          <Field
            value={target}
            onChange={(value) => {
              setTarget(value);
              setProblem(null);
            }}
            placeholder={t("{url} or {command}", { url: 'https://… -H "Authorization: Bearer …"', command: "KEY=… npx -y @scope/server" })}
            mono
            invalid={problem !== null}
          />
          {problem ? (
            <p role="alert" className="text-2xs text-destructive">
              {problem}
            </p>
          ) : null}
          {holdsKeys(mcpTarget(target)) ? <p className="text-2xs text-muted-foreground">{t("The key is kept on this computer and not in the project, so every session here gets this server.")}</p> : null}
          <Button type="submit" size="sm" className="self-end" disabled={!name.trim() || !target.trim()}>
            <PlusIcon /> {t("Add")}
          </Button>
        </form>
      ) : null}
      <Heading title={servers.length === 1 ? t("1 server") : t("{count} servers", { count: servers.length })} />
      {servers.length === 0 ? <Empty>{t("No MCP servers.")}</Empty> : null}
      {servers.map((server) => (
        <Row
          key={server.name}
          icon={<CircleDotIcon className={cn("size-4", server.status === "ready" ? "text-success" : server.status === "failed" ? "text-destructive" : server.status === "connecting" ? "text-warning" : "")} />}
          title={server.name}
          badge={<Badge variant="outline" size="sm">{t("{count} {count:tool|tools}", { count: server.tools })}</Badge>}
          detail={server.error ?? `${server.transport} · ${t(server.status)}`}
          actions={
            isHost ? (
              <>
                <Button size="icon-xs" variant="ghost" title={server.status === "off" ? t("Turn on") : t("Turn off")} onClick={() => send(mcpToggle(server, server.status === "off"))}>
                  <PowerIcon />
                </Button>
                <Button size="icon-xs" variant="ghost" title={t("Restart")} onClick={() => send({ type: "mcp.restart", name: server.name })}>
                  <RefreshCwIcon />
                </Button>
                <Button size="icon-xs" variant="ghost-destructive" title={t("Remove")} onClick={() => send({ type: "mcp.remove", name: server.name })}>
                  <Trash2Icon />
                </Button>
              </>
            ) : undefined
          }
        >
          {/* What the host allows by turning it on, so it is never cut. */}
          {server.launch ? <p className="font-mono text-2xs break-all text-muted-foreground">{server.launch}</p> : null}
        </Row>
      ))}
    </>
  );
}

function Agents({ projection, isHost, send, items }: DetailsProps) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [prompt, setPrompt] = useState("");
  const agents = projection.state.agents;
  return (
    <>
      <CrewStage agents={agents} items={items} />
      <Heading
        title={t("{count} {count:sub-agent|sub-agents}", { count: agents.length })}
        action={
          isHost ? (
            <Button size="xs" variant="ghost-muted" onClick={() => setOpen((value) => !value)}>
              <PlusIcon /> {t("New sub-agent")}
            </Button>
          ) : undefined
        }
      />
      {open ? (
        <div className="mb-3 flex flex-col gap-1.5 rounded-xl border bg-card p-2.5">
          <Field value={name} onChange={setName} placeholder={t("name, like {example}", { example: "reviewer" })} mono />
          <Field value={description} onChange={setDescription} placeholder={t("when the agent should hand off to it")} />
          <textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder={t("its instructions")} rows={4} className="w-full resize-none rounded-lg border border-input bg-background px-2.5 py-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring" />
          <Button
            size="sm"
            className="self-end"
            disabled={!name.trim() || !description.trim() || !prompt.trim()}
            onClick={() => {
              send({ type: "agents.create", name: name.trim(), description: description.trim(), prompt: prompt.trim(), scope: "project" });
              setOpen(false);
              setName("");
              setDescription("");
              setPrompt("");
            }}
          >
            {t("Create")}
          </Button>
        </div>
      ) : null}
      {agents.length === 0 ? <Empty>{t("No sub-agents.")}</Empty> : null}
      {agents.map((agent) => (
        <Row
          key={agent.name}
          icon={<BotIcon className="size-4" />}
          title={agent.name}
          badge={agent.read_only ? <Badge variant="outline" size="sm">{t("read-only")}</Badge> : null}
          detail={agent.description}
          actions={
            isHost && agent.scope !== null ? (
              <Button size="icon-xs" variant="ghost-destructive" title={t("Remove")} onClick={() => send({ type: "agents.remove", name: agent.name })}>
                <Trash2Icon />
              </Button>
            ) : undefined
          }
        />
      ))}
    </>
  );
}

function Rules({ projection, isHost, send }: DetailsProps) {
  const [tool, setTool] = useState("bash");
  const [pattern, setPattern] = useState("");
  const [action, setAction] = useState<"allow" | "ask" | "deny">("allow");
  const rules = projection.state.policy;
  return (
    <>
      {isHost ? (
        <div className="mb-4 flex flex-col gap-1.5">
          <Heading title={t("Add a rule")} />
          <div className="flex gap-1.5">
            <Field value={tool} onChange={setTool} placeholder={t("tool")} mono />
            <select value={action} onChange={(event) => setAction(event.target.value as typeof action)} className="h-8 rounded-lg border border-input bg-background px-2 text-xs">
              <option value="allow">{t("allow")}</option>
              <option value="ask">{t("ask")}</option>
              <option value="deny">{t("deny")}</option>
            </select>
          </div>
          <Field value={pattern} onChange={setPattern} placeholder={t("pattern, like {example}", { example: "npm test*" })} mono />
          <Button
            size="sm"
            className="self-end"
            disabled={!tool.trim() || !pattern.trim()}
            onClick={() => {
              send({ type: "policy.add", tool: tool.trim(), pattern: pattern.trim(), action });
              setPattern("");
            }}
          >
            <PlusIcon /> {t("Add")}
          </Button>
        </div>
      ) : null}
      <Heading title={t("{count} session {count:rule|rules}", { count: rules.length })} />
      {rules.length === 0 ? <Empty>{t("No rules: actions follow the permission mode.")}</Empty> : null}
      {rules.map((rule) => (
        <Row
          key={rule.id}
          icon={<ScrollTextIcon className="size-4" />}
          title={<span className="font-mono text-xs">{ruleLine(rule)}</span>}
          actions={
            isHost ? (
              <Button size="icon-xs" variant="ghost-destructive" title={t("Remove")} onClick={() => send({ type: "policy.remove", rule_id: rule.id })}>
                <Trash2Icon />
              </Button>
            ) : undefined
          }
        />
      ))}
    </>
  );
}

function UsagePane({ projection, isHost, send }: DetailsProps) {
  const state: SessionState = projection.state;
  const context = state.context;
  return (
    <>
      {context ? (
        <div className="mb-4 rounded-xl border bg-card p-3 text-xs">
          <ContextMap context={context} isHost={isHost} compacting={projection.compacting !== null} send={send} />
        </div>
      ) : null}
      <Heading title={t("Tokens by model")} />
      {state.usage.length === 0 ? <Empty>{t("Nothing spent yet.")}</Empty> : null}
      {state.usage.map((line) => (
        <Row
          key={`${line.agent}:${line.model}:${line.role}`}
          icon={<CoinsIcon className="size-4" />}
          title={line.model || line.agent}
          detail={`${line.role} · ${t("{count} {count:call|calls} · in {read} · out {written} · cache {cached}", { count: line.uses, read: shortTokens(line.usage.input_tokens + line.usage.cache_write_tokens), written: shortTokens(line.usage.output_tokens), cached: shortTokens(line.usage.cache_read_tokens) })}`}
        />
      ))}
    </>
  );
}

function duration(span: Span): string {
  if (span.ended_ms === null) return t("running");
  return ms(span.ended_ms - span.started_ms);
}

function ms(value: number): string {
  if (value < 1000) return `${Math.max(0, Math.round(value))}ms`;
  if (value < 60_000) return `${(value / 1000).toFixed(1)}s`;
  return `${Math.floor(value / 60_000)}m ${Math.round((value % 60_000) / 1000)}s`;
}

const KIND: Record<string, { bar: string; dot: string; label: string }> = {
  run: { bar: "bg-primary/70", dot: "bg-primary", label: "Run" },
  llm: { bar: "bg-violet-500/80", dot: "bg-violet-500", label: "Model" },
  tool: { bar: "bg-emerald-500/80", dot: "bg-emerald-500", label: "Tool" },
  approval: { bar: "bg-amber-500/80", dot: "bg-amber-500", label: "Approval" },
  agent: { bar: "bg-sky-500/80", dot: "bg-sky-500", label: "Sub-agent" },
};

const TRACE_SIDE = { input: "Input", output: "Output", error: "Error" } as const;

interface Node {
  span: Span;
  depth: number;
}

/** A run's spans in tree order, each with its depth under the run. */
function flatten(root: Span, children: Map<string, Span[]>): Node[] {
  const out: Node[] = [];
  const walk = (span: Span, depth: number) => {
    for (const child of children.get(span.id) ?? []) {
      out.push({ span: child, depth });
      walk(child, depth + 1);
    }
  };
  walk(root, 0);
  return out;
}

function TracePane({ trace, onTrace, send, projection }: DetailsProps) {
  const [view, setView] = useState<TraceTab>(trace?.tab ?? "run");
  // "/trace all" while the panel is open moves it to the asked view.
  useEffect(() => {
    if (trace?.waiting) setView(trace.tab);
  }, [trace?.tab, trace?.waiting]);
  const shownRun = trace?.run ?? null;
  const runId = shownRun?.run_id ?? null;
  const running = shownRun?.spans.some((span) => span.status === "running") ?? false;
  const ask = (next: TraceTab, id: string | null = runId) => {
    // Nothing was asked yet, or a restored panel: an answer is only kept for an open trace.
    if (trace === null) onTrace(next);
    else send({ type: "trace.get", run_id: next === "run" ? id : null, everything: next === "session" });
  };
  // A run still going is asked about again, so the picture follows it.
  useEffect(() => {
    if (view !== "run" || !running) return;
    const timer = setInterval(() => ask("run"), 1500);
    return () => clearInterval(timer);
  }, [view, running, runId]);
  const choose = (next: TraceTab) => {
    setView(next);
    if ((next === "session" ? trace?.session : trace?.run) == null) ask(next);
  };
  const people = projection.state.participants;
  const name = useCallback((actorId: string) => people[actorId]?.name ?? t("someone"), [people]);
  const runs = shownRun?.runs ?? trace?.session?.runs ?? [];
  const found = view === "run" ? shownRun : (trace?.session ?? null);
  const spans = found?.spans ?? [];
  const [open, setOpen] = useState<string | null>(null);
  const [folded, setFolded] = useState<Set<string>>(new Set());
  const [tab, setTab] = useState<"input" | "output" | "error">("output");

  const { roots, children, totals } = useMemo(() => {
    const byParent = new Map<string, Span[]>();
    for (const span of spans) {
      if (span.parent_id === null) continue;
      byParent.set(span.parent_id, [...(byParent.get(span.parent_id) ?? []), span]);
    }
    for (const list of byParent.values()) list.sort((a, b) => a.started_ms - b.started_ms);
    const roots = spans.filter((span) => span.parent_id === null).sort((a, b) => b.started_ms - a.started_ms);
    const sum = { time: 0, model: 0, tools: 0, input: 0, output: 0 };
    for (const span of spans) {
      if (span.kind === "run" && span.ended_ms !== null) sum.time += span.ended_ms - span.started_ms;
      if (span.kind === "llm") sum.model += 1;
      if (span.kind === "tool") sum.tools += 1;
      sum.input += span.usage?.input_tokens ?? 0;
      sum.output += span.usage?.output_tokens ?? 0;
    }
    return { roots, children: byParent, totals: sum };
  }, [spans]);

  const toggle = (id: string) =>
    setFolded((set) => {
      const next = new Set(set);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex flex-wrap gap-1.5">
          {Object.entries(KIND).map(([kind, look]) => (
            <span key={kind} className="inline-flex items-center gap-1 rounded-full bg-foreground/[0.05] px-2 py-0.5 text-3xs text-muted-foreground">
              <span className={cn("size-1.5 rounded-full", look.dot)} />
              {t(look.label)}
            </span>
          ))}
        </div>
        <Button size="xs" variant="ghost-muted" aria-label={t("Refresh")} onClick={() => ask(view)}>
          {trace?.waiting ? <Spinner size="xs" /> : <RefreshCwIcon />}
        </Button>
      </div>

      <div className="flex flex-wrap items-center gap-1.5">
        <div role="tablist" aria-label={t("What to show")} className="flex rounded-lg bg-foreground/[0.05] p-0.5">
          {(["run", "session"] as const).map((key) => (
            <button key={key} type="button" role="tab" aria-selected={view === key} onClick={() => choose(key)} className={cn("rounded-md px-2.5 py-1 text-xs", view === key ? "bg-card text-foreground shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              {key === "run" ? t("One run") : t("Whole session")}
            </button>
          ))}
        </div>
        {view === "run" && runs.length > 1 && runId !== null ? (
          <select aria-label={t("Which run")} value={runId} onChange={(event) => ask("run", event.target.value)} className="h-7 min-w-0 flex-1 truncate rounded-lg bg-foreground/[0.05] px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring">
            {runs.map((item) => (
              <option key={item.run_id} value={item.run_id}>
                {`${new Date(item.started_ms).toLocaleTimeString(lang(), { hour: "2-digit", minute: "2-digit" })} · ${item.actor_id ? name(item.actor_id) : t("someone")} · ${(item.detail || item.name).slice(0, 44)}`}
              </option>
            ))}
          </select>
        ) : null}
      </div>

      {found ? (
        <div className="grid grid-cols-[repeat(4,auto)] gap-px overflow-hidden rounded-xl bg-foreground/8 ring-1 ring-foreground/8">
          {[
            [t("Time"), ms(totals.time)],
            [t("Model"), String(totals.model)],
            [t("Tools"), String(totals.tools)],
            [t("Tokens"), `${shortTokens(totals.input)}↓ ${shortTokens(totals.output)}↑`],
          ].map(([name, value]) => (
            <div key={name} className="bg-card px-2.5 py-2">
              <p className="text-3xs text-muted-foreground">{name}</p>
              <p className="truncate font-mono text-xs tabular-nums">{value}</p>
            </div>
          ))}
        </div>
      ) : null}

      {!found && !trace?.waiting ? <Empty>{t("Load the trace to see every model call, tool and approval with its timing.")}</Empty> : null}
      {trace?.waiting && !found ? (
        <div className="flex flex-col gap-2">
          {[0, 1, 2, 3].map((index) => (
            <div key={index} className="h-6 animate-skeleton rounded-md bg-foreground/[0.06]" style={{ width: `${90 - index * 12}%` }} />
          ))}
        </div>
      ) : null}

      {view === "session" && found ? <CallGraphView spans={found.spans} name={name} /> : null}

      {(view === "run" ? roots : []).map((run) => {
        const nodes = flatten(run, children);
        const end = Math.max(run.ended_ms ?? run.started_ms, ...nodes.map((node) => node.span.ended_ms ?? node.span.started_ms));
        const total = Math.max(1, end - run.started_ms);
        const isFolded = folded.has(run.id);
        return (
          <section key={run.id} className="overflow-hidden rounded-xl bg-foreground/[0.03] ring-1 ring-foreground/8">
            <button type="button" onClick={() => toggle(run.id)} className="flex w-full items-center gap-2 px-2.5 py-2 text-left hover:bg-foreground/[0.04]">
              <ChevronRightIcon className={cn("size-3.5 shrink-0 text-muted-foreground transition-transform duration-200", !isFolded && "rotate-90")} />
              <span className={cn("size-1.5 shrink-0 rounded-full", run.status === "error" ? "bg-destructive" : run.status === "running" ? "bg-success" : "bg-muted-foreground/50")} />
              <span className="min-w-0 truncate text-xs font-medium">{run.detail || run.name}</span>
              <span className="shrink-0 text-3xs text-muted-foreground">{t("{count} {count:step|steps}", { count: nodes.length })}</span>
              <span className="ms-auto font-mono text-2xs text-muted-foreground tabular-nums">{duration(run)}</span>
            </button>
            {!isFolded ? (
              <div className="border-t border-foreground/8 py-1">
                {nodes.map(({ span, depth }) => {
                  const look = KIND[span.kind] ?? KIND.tool!;
                  const left = ((span.started_ms - run.started_ms) / total) * 100;
                  const width = Math.max(0.8, (((span.ended_ms ?? end) - span.started_ms) / total) * 100);
                  const selected = open === span.id;
                  return (
                    <div key={span.id}>
                      <button
                        type="button"
                        onClick={() => setOpen(selected ? null : span.id)}
                        className={cn("grid w-full grid-cols-[minmax(0,40%)_minmax(0,1fr)_2.75rem] items-center gap-2 px-2.5 py-1 text-left hover:bg-foreground/[0.04]", selected && "bg-foreground/[0.06]")}
                      >
                        <span className="flex min-w-0 items-center gap-1.5" style={{ paddingInlineStart: depth * 10 }}>
                          <span className={cn("size-1.5 shrink-0 rounded-full", span.status === "error" || span.status === "denied" ? "bg-destructive" : look.dot)} />
                          <span className="truncate text-xs">{span.name}</span>
                        </span>
                        <span className="relative h-4">
                          <span className="absolute inset-y-[7px] start-0 end-0 rounded-full bg-foreground/[0.05]" />
                          <span
                            className={cn("absolute inset-y-1 rounded-full shadow-[inset_0_1px_0_rgb(255_255_255/25%)]", span.status === "error" ? "bg-destructive/80" : look.bar)}
                            style={{ left: `${Math.min(left, 99)}%`, width: `${Math.min(width, 100 - Math.min(left, 99))}%` }}
                          />
                        </span>
                        <span className="text-end font-mono text-3xs text-muted-foreground tabular-nums">{duration(span)}</span>
                      </button>
                      {selected ? (
                        <div className="mx-2.5 my-1.5 overflow-hidden rounded-lg bg-code ring-1 ring-foreground/8">
                          <div className="flex items-center gap-1 border-b border-foreground/8 px-2 py-1.5">
                            {(["output", "input", "error"] as const)
                              .filter((name) => (name === "error" ? span.error : name === "input" ? span.input : span.output || span.detail))
                              .map((name) => (
                                <button key={name} type="button" onClick={() => setTab(name)} className={cn("rounded-md px-2 py-0.5 text-3xs capitalize", tab === name ? "bg-foreground/10 text-foreground" : "text-muted-foreground hover:text-foreground")}>
                                  {t(TRACE_SIDE[name])}
                                </button>
                              ))}
                            <span className="ms-auto truncate text-3xs text-muted-foreground">
                              {t(look.label)}
                              {span.model ? ` · ${span.model}` : ""}
                              {span.usage && span.usage.input_tokens + span.usage.output_tokens > 0 ? ` · ${shortTokens(span.usage.input_tokens)}↓ ${shortTokens(span.usage.output_tokens)}↑` : ""}
                            </span>
                          </div>
                          <pre className={cn("max-h-56 overflow-auto px-2.5 py-2 font-mono text-3xs leading-relaxed whitespace-pre-wrap", tab === "error" && "text-destructive-foreground")}>
                            {(tab === "error" ? span.error : tab === "input" ? span.input : span.output || span.detail).slice(0, 6000) || t("Nothing here.")}
                          </pre>
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </section>
        );
      })}
    </div>
  );
}
