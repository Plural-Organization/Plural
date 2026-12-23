// Settings as T3 Code lays them out: a sheet over the app with search and grouped pages on the
// left, and on the right one page at a time, built from the parts in SettingsKit.
import { LANGUAGES, setLang, t, useLang, type Lang } from "~/i18n";
import type { JoinLink } from "@plural/client";
import { NumberField } from "@heroui/react";
import { BugIcon, BotIcon, CableIcon, GraduationCapIcon, CreditCardIcon, ExternalLinkIcon, LockIcon, CheckIcon, CopyIcon, DownloadIcon, GaugeIcon, InfoIcon, LogInIcon, MessageSquareIcon, MonitorIcon, SendIcon, PaletteIcon, RotateCcwIcon, SearchIcon, ShieldCheckIcon, SlidersHorizontalIcon, UserIcon, WrenchIcon, XIcon } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { DEFAULT_APPEARANCE, setAppearance } from "~/state/appearance";
import { DEFAULTS, setPreferences, usePreferences } from "~/state/preferences";
import { readDefaultBudget, writeDefaultBudget } from "~/lib/pricing";
import { MyAvatar } from "../MyAvatar";
import { Kbd } from "../ui/kbd";
import { DialogSheet } from "../ui/dialog";
import { cn } from "~/lib/utils";
import { agent, signInCommand } from "~/state/agent";
import { notReady, type Setup } from "~/state/setup";
import { shell } from "~/platform";
import { AppearanceSettings } from "./AppearanceSettings";
import { ProviderLogo } from "../ProviderLogo";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { AccountSection, ComputersSection } from "./AccountCard";
import { Computers } from "./Computers";
import { AvatarPicker } from "./AvatarPicker";
import { AgentPicker } from "./AgentPicker";
import { Skeleton } from "../ui/skeleton";
import { ChatApps } from "./ChatApps";
import { Connectors } from "./Connectors";
import { Learning, type LearningOf } from "./Learning";
import { Plans, type PlansOf } from "./Plans";
import { Choice, Outcome, Page, Pick, Row, Section, Toggle } from "./SettingsKit";
import { firstRunDone, PRIVACY_URL, setAnalytics, useAnalytics } from "~/lib/analytics";
import { USAGE_TEXT } from "../UsageNotice";
import { openReport } from "~/state/bugReport";
import { askForUpdate, useUpdate } from "~/state/update";

export type Section = "learning" | "general" | "appearance" | "chat" | "ai" | "apps" | "usage" | "connectors" | "messengers" | "computers" | "account" | "plans" | "privacy" | "about";

interface Entry {
  id: Section;
  label: string;
  icon: typeof UserIcon;
  /** Words people may search for that live in this section. */
  words: string;
}

const GROUPS: { title: string | null; items: Entry[] }[] = [
  {
    title: null,
    items: [
      { id: "learning", label: "Learning", icon: GraduationCapIcon, words: "lessons tour help start onboarding how team setup first steps обучение уроки помощь как" },
      { id: "general", label: "General", icon: SlidersHorizontalIcon, words: "language язык тіл 语言 русский қазақша 中文 notifications alerts sidebar projects fold confirmations delete" },
      { id: "appearance", label: "Appearance", icon: PaletteIcon, words: "theme dark light accent colour color wallpaper halftone background" },
      { id: "chat", label: "Chat", icon: MessageSquareIcon, words: "agent answers every message mention @plrl plrl team chat send enter composer crew tools steps timeline voice mic option hold talk dictate dictation speech" },
    ],
  },
  {
    title: "Agents",
    items: [
      { id: "ai", label: "AI provider", icon: BotIcon, words: "model claude codex gemini openai anthropic api key ollama" },
      { id: "apps", label: "Agent apps", icon: WrenchIcon, words: "install sign in claude code codex cli" },
      { id: "usage", label: "Usage and budget", icon: GaugeIcon, words: "budget spend cost money price tokens limit usage dollars" },
    ],
  },
  {
    title: "Connections",
    items: [
      { id: "connectors", label: "Connectors", icon: CableIcon, words: "mcp servers tools" },
      { id: "messengers", label: "Chat apps", icon: SendIcon, words: "telegram discord bot messenger мессенджер телеграм notifications phone pair owner" },
      { id: "computers", label: "Computers", icon: MonitorIcon, words: "remote pair pairing phone device control another computer browser" },
    ],
  },
  {
    title: null,
    items: [
      { id: "account", label: "Account", icon: UserIcon, words: "sign in google email avatar photo orb profile" },
      { id: "plans", label: "Plans", icon: CreditCardIcon, words: "plan price pay payment billing subscription invoice card organization members guests team тариф оплата подписка цена счёт карта" },
      { id: "privacy", label: "Privacy", icon: LockIcon, words: "usage data analytics telemetry tracking posthog privacy statistics" },
      { id: "about", label: "About", icon: InfoIcon, words: "version engine setup licence license credits update bug report problem help support баг ошибка помощь" },
    ],
  },
];
/** Remote control: the desktop app sets this computer up, a browser build with `VITE_REMOTE=true` also controls others. */
const remote = () => shell().can.remote || shell().kind === "desktop";
const available = (item: Entry) => (item.id !== "plans" || shell().can.hub) && (item.id !== "computers" || remote()) && (shell().can.host || !NEEDS_ENGINE.has(item.id));
const NEEDS_ENGINE: ReadonlySet<Section> = new Set(["ai", "apps", "connectors", "messengers"]);
const ALL = GROUPS.flatMap((group) => group.items);

/** Settings as T3 Code shows them: a sheet over the app, pages on the left, one page on the right. */
export function Settings({ setup, section: asked, onSection: setSection, plans, learning, onClose, onRunSetup, onOpenRoom }: { setup: Setup; section: Section; onSection: (section: Section) => void; plans: PlansOf; learning: LearningOf; onClose: () => void; onRunSetup: () => void; onOpenRoom: (link: JoinLink) => void }) {
  const update = useUpdate()?.latest ?? null;
  const section = ALL.some((item) => item.id === asked && available(item)) ? asked : "general";
  const [query, setQuery] = useState("");
  const search = useRef<HTMLInputElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const needle = query.trim().toLowerCase();
  const matches = (item: Entry) => available(item) && (needle === "" || `${item.label} ${t(item.label)} ${item.words}`.toLowerCase().includes(needle));

  // Focus moves into the sheet and stays there; the dialog puts it back where it was when the sheet closes.
  // Escape first empties a search being typed, then closes.
  const escape = () => {
    const typing = document.activeElement === search.current;
    if (typing && query !== "") {
      setQuery("");
      return false;
    }
    return true;
  };

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // Keys meant for a dialog or menu opened from settings (a dialog, a select's list) stay there.
      const target = event.target instanceof Node ? event.target : null;
      if (target !== null && target !== document.body && !panel.current?.contains(target)) return;
      const typing = event.target instanceof HTMLElement && (event.target.isContentEditable || ["INPUT", "TEXTAREA", "SELECT"].includes(event.target.tagName));
      if (event.key === "/" && !typing) {
        event.preventDefault();
        search.current?.focus();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);

  return (
    <DialogSheet
      onClose={onClose}
      onEscape={escape}
      label={t("Settings")}
      panelRef={panel}
      initialFocus={panel}
      layout="overlay settings-sheet fixed inset-0 z-50 flex items-center justify-center p-3 sm:p-6 phone:p-0"
      scrim="settings-scrim fixed inset-0 z-50 bg-black/55 backdrop-blur-[3px]"
      className="settings-panel @container relative flex h-full max-h-[52rem] w-full max-w-[72rem] overflow-hidden rounded-2xl border bg-background shadow-[0_40px_120px_-30px_rgb(0_0_0/70%)] phone:max-h-none phone:flex-col phone:rounded-none phone:border-0 phone:pt-[env(safe-area-inset-top)] phone:pb-[env(safe-area-inset-bottom)]"
    >
        <nav aria-label={t("Settings")} className="flex w-14 shrink-0 flex-col border-e bg-sidebar @3xl:w-56 phone:w-full phone:border-e-0 phone:border-b">
          <div className="p-2 @3xl:p-3 phone:flex phone:h-13 phone:items-center phone:px-4">
            <h2 className="hidden text-base font-semibold phone:block">{t("Settings")}</h2>
            <label className="hidden h-8 items-center gap-2 rounded-lg bg-foreground/[0.04] px-2.5 ring-1 ring-foreground/8 focus-within:ring-2 focus-within:ring-primary/60 @3xl:flex">
              <SearchIcon className="size-3.5 shrink-0 text-muted-foreground" />
              <input
                ref={search}
                value={query}
                aria-label={t("Search settings")}
                onChange={(event) => setQuery(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === "Enter") {
                    const first = ALL.find(matches);
                    if (first) setSection(first.id);
                  }
                }}
                placeholder={t("Search")}
                className="min-w-0 flex-1 bg-transparent text-sm outline-none placeholder:text-muted-foreground"
              />
              <Kbd className="h-5 min-w-5 justify-center">/</Kbd>
            </label>
          </div>
          <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-1.5 pb-2 @3xl:px-2 phone:flex-none phone:flex-row phone:gap-1 phone:overflow-x-auto phone:px-3 phone:[scrollbar-width:none]">
            {GROUPS.map((group, index) => {
              const items = group.items.filter(matches);
              if (items.length === 0) return null;
              return (
                <div key={index} className={cn("flex flex-col gap-px phone:mt-0 phone:flex-row phone:gap-1", index > 0 && "mt-3", index === GROUPS.length - 1 && needle === "" && "@3xl:mt-auto @3xl:pt-3")}>
                  {group.title ? <p className="hidden px-2.5 pb-1 text-2xs font-medium text-muted-foreground @3xl:block">{t(group.title)}</p> : null}
                  {items.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setSection(item.id)}
                      title={t(item.label)}
                      aria-label={t(item.label)}
                      aria-current={section === item.id ? "page" : undefined}
                      data-tour={item.id === "plans" ? "plans" : undefined}
                      className={cn(
                        "flex min-h-8 items-center justify-center gap-2.5 phone:min-h-10 phone:shrink-0 phone:gap-2 phone:px-3 rounded-lg text-sm transition-colors duration-150 outline-none focus-visible:ring-2 focus-visible:ring-ring @3xl:justify-start @3xl:px-2.5",
                        section === item.id ? "bg-foreground/[0.07] font-medium text-foreground" : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
                      )}
                    >
                      <item.icon className="size-4 shrink-0" strokeWidth={1.75} />
                      <span className="hidden min-w-0 py-1.5 text-start leading-tight @3xl:inline phone:inline phone:whitespace-nowrap">{t(item.label)}</span>
                      {item.id === "about" && update !== null ? <span role="status" aria-label={t("Update available")} className="update-dot size-2 shrink-0 rounded-full bg-primary @3xl:ms-auto" /> : null}
                    </button>
                  ))}
                </div>
              );
            })}
            {needle !== "" && !ALL.some(matches) ? <p className="hidden px-2.5 py-2 text-xs text-muted-foreground @3xl:block">{t("Nothing matches “{query}”", { query: query.trim() })}</p> : null}
          </div>
          <button
            type="button"
            onClick={() => setSection("account")}
            className="flex items-center justify-center gap-2.5 border-t p-3 text-left outline-none hover:bg-foreground/[0.03] focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset @3xl:justify-start phone:hidden"
            title={t("Account")}
            aria-label={t("Account")}
          >
            <MyAvatar seed={setup.account?.email ?? "you"} className="size-7" />
            <span className="hidden min-w-0 flex-1 @3xl:block">
              <span className="block truncate text-xs font-medium">{setup.account?.email ?? t("Not signed in")}</span>
              <span className="block truncate text-3xs text-muted-foreground">{setup.account?.linked ? t("Plural account") : t("Sign in to share sessions")}</span>
            </span>
          </button>
        </nav>

        <div className="relative flex min-h-0 min-w-0 flex-1 flex-col">
          <Button size="icon-sm" variant="ghost" className="absolute end-3 top-3 z-10 phone:fixed phone:top-[calc(env(safe-area-inset-top)+0.6rem)]" onClick={onClose} title={`${t("Close")} (Esc)`} aria-label={t("Close")}>
            <XIcon />
          </Button>
          <div className="min-h-0 flex-1 overflow-y-auto">
            <div key={section} className={cn("settings-page mx-auto flex w-full min-w-0 flex-col px-5 pt-6 pb-10 @3xl:px-10 @3xl:pt-8", section === "ai" || section === "plans" || section === "learning" ? "max-w-5xl" : "max-w-3xl")}>
              {section === "learning" ? <Learning {...learning} signedIn={setup.account?.linked === true} onPlans={() => setSection("plans")} onSignIn={() => setSection("account")} /> : null}
              {section === "general" ? <General /> : null}
              {section === "chat" ? <Chat /> : null}
              {section === "account" ? (
                <Page title="Account" note="Your Plural account links this computer to you, so your team and the relay know who is hosting.">
                  <AccountSection account={setup.account} onChanged={setup.refresh} loading={setup.loading} />
                  {shell().can.computers && setup.account?.linked ? <ComputersSection key={setup.account.email ?? "you"} /> : null}
                  <AvatarPicker seed={setup.account?.email ?? "you"} />
                </Page>
              ) : null}
              {section === "plans" ? <Plans {...plans} signedIn={setup.account?.linked === true} onSignIn={() => setSection("account")} /> : null}
              {section === "computers" && remote() ? <Computers setup={setup} onOpen={onOpenRoom} /> : null}
              {section === "ai" ? <AiProvider setup={setup} /> : null}
              {section === "apps" ? <AgentApps setup={setup} /> : null}
              {section === "usage" ? <Usage /> : null}
              {section === "connectors" ? <Connectors /> : null}
              {section === "messengers" ? <ChatApps /> : null}
              {section === "appearance" ? (
                <Page title="Appearance" note="Light or dark, an accent colour, and a wallpaper behind new sessions." action={<ResetButton onReset={() => setAppearance(DEFAULT_APPEARANCE)} />}>
                  <AppearanceSettings />
                </Page>
              ) : null}
              {section === "privacy" ? <Privacy /> : null}
              {section === "about" ? <About setup={setup} onRunSetup={onRunSetup} /> : null}
            </div>
          </div>
        </div>
    </DialogSheet>
  );
}

/** Puts this page's settings back as they came. Cheap to redo, so it asks nothing. */
function ResetButton({ onReset }: { onReset: () => void }) {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!done) return;
    const timer = setTimeout(() => setDone(false), 1600);
    return () => clearTimeout(timer);
  }, [done]);
  return (
    <Button
      size="sm"
      variant="ghost-muted"
      onClick={() => {
        onReset();
        setDone(true);
      }}
    >
      {done ? <CheckIcon className="text-success" /> : <RotateCcwIcon />}
      {t("Reset this page")}
    </Button>
  );
}

function General() {
  const prefs = usePreferences();
  const current = useLang();
  return (
    <Page
      title="General"
      note="How the app behaves on this computer."
      action={<ResetButton onReset={() => setPreferences({ notify: DEFAULTS.notify, sounds: DEFAULTS.sounds, perProject: DEFAULTS.perProject, foldProjects: DEFAULTS.foldProjects, confirmDelete: DEFAULTS.confirmDelete })} />}
    >
      <Section title="Language and alerts">
        <Row title="Interface language" note="The language of the app. Agents answer in the language you write to them.">
          <Pick value={current} label="Language" options={LANGUAGES.map((item) => ({ value: item.value, label: item.native }))} onChange={(value) => setLang(value as Lang)} />
        </Row>
        <Row title="Alerts" note="A system alert when the agent finishes, fails, or waits for your approval, and when a colleague sends you something.">
          <Pick
            label="Alerts"
            value={prefs.notify}
            onChange={(notify) => {
              setPreferences({ notify });
              if (notify !== "off" && typeof Notification !== "undefined" && Notification.permission === "default") void Notification.requestPermission();
            }}
            options={[
              { value: "off", label: "Off" },
              { value: "background", label: "In the background" },
              { value: "always", label: "Always" },
            ]}
          />
        </Row>
        <Row title="Agent sounds" note="A quiet chime when an agent needs you, another when it is done. Quiet for a short run you started and watch.">
          <Toggle label="Agent sounds" on={prefs.sounds} onChange={(sounds) => setPreferences({ sounds })} />
        </Row>
      </Section>
      <Section title="Sidebar">
        <Row title="Sessions per project" note="How many show under each project before “Show more”.">
          <Pick
            label="Sessions per project"
            className="w-28"
            value={prefs.perProject}
            onChange={(perProject) => setPreferences({ perProject })}
            options={[
              { value: 3, label: "3" },
              { value: 6, label: "6" },
              { value: 10, label: "10" },
              { value: 1000, label: "All" },
            ]}
          />
        </Row>
        <Row title="Start with projects folded" note="The sidebar shows only project names until you open one.">
          <Toggle label="Start with projects folded" on={prefs.foldProjects} onChange={(foldProjects) => setPreferences({ foldProjects })} />
        </Row>
        <Row title="Ask before deleting a session" note="Deleting ends the session for everyone in it and removes its history from this computer.">
          <Toggle label="Ask before deleting a session" on={prefs.confirmDelete} onChange={(confirmDelete) => setPreferences({ confirmDelete })} />
        </Row>
      </Section>
    </Page>
  );
}

const VIA: Record<string, string> = {
  macos: "Dictation uses macOS speech recognition on this computer.",
  openai: "Dictation uses OpenAI with your saved key.",
  groq: "Dictation uses Groq with your saved key.",
};

function Chat() {
  const prefs = usePreferences();
  const [voice, setVoice] = useState<{ ready: boolean; via: string | null } | null | "failed">(null);
  useEffect(() => {
    let live = true;
    shell()
      .voice()
      .then((status) => live && setVoice(status))
      .catch(() => live && setVoice("failed"));
    return () => {
      live = false;
    };
  }, []);
  return (
    <Page
      title="Chat"
      note="Who the agent listens to, how you send, and what the timeline shows."
      action={<ResetButton onReset={() => setPreferences({ chatMode: DEFAULTS.chatMode, send: DEFAULTS.send, crewStrip: DEFAULTS.crewStrip, showTools: DEFAULTS.showTools, holdToTalk: DEFAULTS.holdToTalk })} />}
    >
      <Section title="Who the agent answers" note="For new sessions you host. To change one session, click the badge under its message box.">
        <Choice
          label="Who the agent answers"
          value={prefs.chatMode}
          onChange={(chatMode) => setPreferences({ chatMode })}
          options={[
            { value: "all", label: "Every message goes to the agent", note: "Talk to it without @plrl. Best when you work alone or lead the session." },
            { value: "mention", label: "Only messages with @plrl", note: "Everything else is team chat between the people in the session." },
          ]}
        />
      </Section>
      <Section title="Composer">
        <Row title="Send with" note="The key that sends a message. Shift+Enter always adds a new line.">
          <Pick
            label="Send with"
            className="w-32"
            value={prefs.send}
            onChange={(send) => setPreferences({ send })}
            options={[
              { value: "enter", label: "Enter" },
              { value: "mod-enter", label: "⌘ Enter" },
            ]}
          />
        </Row>
        <Row title="Sub-agent crew" note="While sub-agents work, show them as little figures above the message box.">
          <Toggle label="Sub-agent crew" on={prefs.crewStrip} onChange={(crewStrip) => setPreferences({ crewStrip })} />
        </Row>
      </Section>
      <Section title="Voice">
        <Row
          title="Dictation"
          badge={
            voice === null ? (
              <Spinner size="xs" tone="muted" />
            ) : voice !== "failed" && voice.ready ? (
              <Badge variant="success" size="sm">
                {t("Ready")}
              </Badge>
            ) : (
              <Badge variant="warning" size="sm">
                {t("Not set up")}
              </Badge>
            )
          }
          note={
            voice === null
              ? t("Checking how dictation works on this computer…")
              : voice === "failed"
                ? t("Could not check dictation. Close and open settings to try again.")
                : voice.ready && voice.via
                  ? t(VIA[voice.via] ?? "Dictation is ready.")
                  : t("Save an OpenAI or Groq key under AI provider to dictate.")
          }
        >
          <span className="flex items-center gap-1" aria-label={t("Shortcut: {keys}", { keys: "⌘⇧V" })}>
            <Kbd>⌘</Kbd>
            <Kbd>⇧</Kbd>
            <Kbd>V</Kbd>
          </span>
        </Row>
        <Row title="Hold ⌥ to talk" note="While the message box has focus, hold Option to dictate and let go to stop.">
          <Toggle label="Hold ⌥ to talk" on={prefs.holdToTalk} onChange={(holdToTalk) => setPreferences({ holdToTalk })} />
        </Row>
      </Section>
      <Section title="Timeline">
        <Row title="Agent steps" note="Show the tools the agent used, the files it read and the commands it ran between its replies.">
          <Toggle label="Agent steps" on={prefs.showTools} onChange={(showTools) => setPreferences({ showTools })} />
        </Row>
      </Section>
    </Page>
  );
}

function LoadError({ reason, onRetry }: { reason: string; onRetry: () => Promise<void> }) {
  const [retrying, setRetrying] = useState(false);
  return (
    <Outcome tone="danger">
      <span className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <span className="min-w-0 flex-1 basis-56">{t("Could not load the agents: {reason}", { reason })}</span>
        <Button
          size="xs"
          variant="outline"
          disabled={retrying}
          aria-busy={retrying}
          onClick={async () => {
            setRetrying(true);
            await onRetry().finally(() => setRetrying(false));
          }}
        >
          {retrying ? <Spinner size="xs" /> : <RotateCcwIcon />}
          {t("Try again")}
        </Button>
      </span>
    </Outcome>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <div aria-busy="true" className="flex flex-col gap-2">
      <p role="status" className="flex items-center gap-2 px-1 text-xs text-muted-foreground">
        <Spinner size="xs" tone="muted" /> {t(label)}
      </p>
      <div aria-hidden className="flex flex-col divide-y divide-border overflow-hidden rounded-xl border bg-card">
        {[0, 1, 2].map((index) => (
          <div key={index} className="flex items-center gap-3 px-4 py-3.5">
            <Skeleton className="size-8 shrink-0 rounded-lg" />
            <span className="flex flex-1 flex-col gap-1.5">
              <Skeleton className="h-3 w-32 rounded-full" />
              <Skeleton className="h-2.5 w-52 max-w-full rounded-full" />
            </span>
            <Skeleton className="h-6 w-16 rounded-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

function AiProvider({ setup }: { setup: Setup }) {
  return (
    <Page title="AI provider" note="The agent new sessions run on: an agent app with your subscription, an API key, or a model on this computer.">
      {setup.catalog ? (
        <AgentPicker catalog={setup.catalog} onChanged={setup.refreshCatalog} />
      ) : setup.catalogError ? (
        <LoadError reason={setup.catalogError} onRetry={setup.refreshCatalog} />
      ) : (
        <Loading label="Checking which agents this computer has…" />
      )}
    </Page>
  );
}

function AgentApps({ setup }: { setup: Setup }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [notes, setNotes] = useState<Record<string, { ok: boolean; message: string }>>({});
  const [copied, setCopied] = useState<string | null>(null);
  const tools = setup.catalog?.tools ?? [];
  const presetOf = (tool: string) => setup.catalog?.presets.find((preset) => preset.tool === tool);
  const installed = tools.filter((tool) => tool.installed).length;
  const run = async (id: string, work: () => Promise<{ ok: boolean; message: string }>, refresh: boolean) => {
    setBusy(id);
    setNotes(({ [id]: _drop, ...rest }) => rest);
    try {
      const done = await work();
      setNotes((all) => ({ ...all, [id]: done }));
      if (refresh) await setup.refreshCatalog();
    } catch (error) {
      setNotes((all) => ({ ...all, [id]: { ok: false, message: error instanceof Error ? error.message : String(error) } }));
    } finally {
      setBusy(null);
    }
  };
  return (
    <Page title="Agent apps" note="Command line agents Plural can drive. Install one, sign in with its own account, then pick it under AI provider.">
      {setup.catalog === null ? (
        setup.catalogError ? (
          <LoadError reason={setup.catalogError} onRetry={setup.refreshCatalog} />
        ) : (
          <Loading label="Checking which agents this computer has…" />
        )
      ) : (
        <Section title="Command line agents" aside={<span className="text-xs text-muted-foreground tabular-nums">{t("{installed} of {total} installed", { installed, total: tools.length })}</span>}>
          {tools.map((tool) => {
            const preset = presetOf(tool.id);
            const note = notes[tool.id];
            // Installed: what signs it in. A daemon that cannot run it shows how, as it says it.
            const signIn = signInCommand(tool);
            const command = tool.installed ? (signIn ?? tool.login) : tool.command;
            // The app is ready when a provider that runs on it is; "needs_sign_in" says it is not.
            const signedIn = tool.installed && (setup.catalog?.presets ?? []).some((item) => item.tool === tool.id && item.readiness.state === "ready");
            return (
              <Row
                key={tool.id}
                media={<ProviderLogo id={preset?.id ?? tool.id} label={tool.label} size={32} />}
                title={tool.label}
                badge={
                  !tool.installed ? (
                    <Badge variant="outline" size="sm">
                      {t("Not installed")}
                    </Badge>
                  ) : signedIn ? (
                    <Badge variant="success" size="sm">
                      {t("Ready")}
                    </Badge>
                  ) : (
                    <Badge variant="warning" size="sm">
                      {t("Needs sign-in")}
                    </Badge>
                  )
                }
                note={
                  command ? (
                    <span className="flex min-w-0 items-center gap-1">
                      <code className="min-w-0 truncate font-mono text-2xs">{command}</code>
                      <button
                        type="button"
                        className="shrink-0 rounded p-0.5 text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
                        aria-label={t("Copy the command")}
                        title={t("Copy the command")}
                        onClick={() => {
                          void shell().copy(command);
                          setCopied(tool.id);
                          setTimeout(() => setCopied((current) => (current === tool.id ? null : current)), 1400);
                        }}
                      >
                        {copied === tool.id ? <CheckIcon className="size-3 text-success" /> : <CopyIcon className="size-3" />}
                      </button>
                    </span>
                  ) : null
                }
                footer={note ? <Outcome tone={note.ok ? "success" : "danger"}>{note.message || (note.ok ? t("Done.") : t("That did not work."))}</Outcome> : null}
              >
                {tool.installed && signIn === null ? null : tool.installed ? (
                  <Button
                    size="sm"
                    title={tool.login}
                    variant={signedIn ? "ghost-muted" : "outline"}
                    disabled={busy !== null}
                    aria-busy={busy === tool.id}
                    onClick={() => void run(tool.id, () => agent.signIn(tool.id), false)}
                  >
                    {busy === tool.id ? <Spinner size="xs" /> : <LogInIcon />} {signedIn ? t("Sign in again") : t("Sign in")}
                  </Button>
                ) : (
                  <Button
                    size="sm"
                    disabled={busy !== null || !tool.canInstall}
                    aria-busy={busy === tool.id}
                    title={tool.canInstall ? undefined : t("Install it from a terminal with the command shown.")}
                    onClick={() => void run(tool.id, () => agent.install(tool.id), true)}
                  >
                    {busy === tool.id ? <Spinner size="xs" /> : <DownloadIcon />} {t("Install")}
                  </Button>
                )}
              </Row>
            );
          })}
        </Section>
      )}
    </Page>
  );
}

function Usage() {
  const [budget, setBudget] = useState<number | null>(() => readDefaultBudget());
  const save = (next: number | null) => {
    setBudget(next);
    writeDefaultBudget(next);
  };
  return (
    <Page title="Usage and budget" note="Spending is counted per session. See it under Usage in a session's side panel, with tokens and an estimated cost by model.">
      <Section title="Spending alert">
        <Row
          title="Warn me past"
          note={
            budget === null
              ? t("Off. A session warns you only when it has its own budget.")
              : t("A banner shows when a session's estimated cost passes {amount}. A budget set from a session's meter wins.", { amount: `$${budget}` })
          }
        >
          <NumberField
            aria-label={t("Warn me past")}
            className="w-32"
            minValue={0}
            step={1}
            value={budget ?? Number.NaN}
            formatOptions={{ style: "currency", currency: "USD", maximumFractionDigits: 2 }}
            onChange={(value) => save(Number.isFinite(value) && value > 0 ? value : null)}
          >
            <NumberField.Group>
              <NumberField.Input placeholder={t("No limit")} />
            </NumberField.Group>
          </NumberField>
          {budget !== null ? (
            <Button size="sm" variant="ghost-muted" onClick={() => save(null)}>
              {t("Turn off")}
            </Button>
          ) : null}
        </Row>
      </Section>
      <p className="px-1 text-xs leading-relaxed text-pretty text-muted-foreground">{t("Costs are estimates from public prices. Agent apps on a subscription bill through that subscription.")}</p>
    </Page>
  );
}

function Privacy() {
  const status = useAnalytics();
  const on = status?.consent === "granted";
  return (
    <Page title="Privacy" note="What this app sends about how it is used, and how to stop it.">
      <Section title="Usage data">
        <Row
          title="Share usage data"
          note={
            <span className="flex flex-col gap-1">
              <span>{t(USAGE_TEXT.what)}</span>
              <span className="text-foreground">{t(USAGE_TEXT.never)}</span>
              <span>{t("Turning it off stops sending at once and forgets the id this computer was known by.")}</span>
            </span>
          }
          footer={status !== null && !status.active ? <Outcome tone="muted">{t("This build sends nothing, whatever this switch says.")}</Outcome> : null}
        >
          <Toggle label="Share usage data" on={on} onChange={(next) => void setAnalytics(next).then(() => next && firstRunDone())} />
        </Row>
        <Row title="Privacy policy" note="How Plural handles data, in full.">
          <Button size="sm" variant="ghost-muted" onClick={() => void shell().openUrl(PRIVACY_URL)}>
            {t("Open")} <ExternalLinkIcon />
          </Button>
        </Row>
      </Section>
    </Page>
  );
}

/** The installed desktop app downloads the newest release by itself; the restart is the person's. Nothing is shown where it cannot. */
function Updates() {
  const update = useUpdate();
  const [checking, setChecking] = useState(false);
  const check = async () => {
    setChecking(true);
    await askForUpdate();
    setChecking(false);
  };
  useEffect(() => {
    void check();
  }, []);
  if (update === null) return null;
  const version = update.latest ?? "";
  const note =
    update.stage === "ready"
      ? t("Plural {version} is downloaded. It installs when you restart or quit.", { version })
      : update.stage === "downloading"
        ? t("Plural {version} is downloading. You can keep working.", { version })
        : (update.problem ?? (update.latest === null ? t("Plural is up to date.") : t("Plural {version} is available.", { version })));
  return (
    <Section title="Updates">
      <Row title="Plural for desktop" note={note}>
        {update.stage === "ready" ? (
          <Button size="sm" onClick={() => shell().updateRestart()}>
            <RotateCcwIcon /> {t("Restart to update")}
          </Button>
        ) : (
          <Button size="sm" variant="outline" disabled={checking || update.stage === "downloading"} onClick={() => void check()}>
            {checking || update.stage === "downloading" ? <Spinner size="xs" tone="muted" /> : <RotateCcwIcon />} {update.stage === "downloading" ? t("Downloading…") : t("Check for updates")}
          </Button>
        )}
      </Row>
    </Section>
  );
}

function About({ setup, onRunSetup }: { setup: Setup; onRunSetup: () => void }) {
  const version = /plural\/([\w.-]+)/.exec(navigator.userAgent)?.[1] ?? null;
  const engine = setup.engine;
  return (
    <Page title="About" note={version ? t("Plural for desktop, version {version}.", { version }) : "Plural for desktop."}>
      {shell().can.host ? <Section title="Engine">
        <Row
          title="Plural engine"
          badge={
            engine === null ? (
              <Spinner size="xs" tone="muted" />
            ) : engine.installed ? (
              <Badge variant="success" size="sm">
                {t("Installed")}
              </Badge>
            ) : (
              <Badge variant="warning" size="sm">
                {t("Not installed")}
              </Badge>
            )
          }
          note={engine?.installed ? <code className="font-mono text-2xs break-all">{engine.command}</code> : (engine?.problem ?? t("Run setup to install it."))}
        />
        {engine !== null && notReady(engine) ? (
          <Row title="Setup" note="Put the engine on this computer, step by step.">
            <Button size="sm" variant="outline" onClick={onRunSetup}>
              <RotateCcwIcon /> {t("Run setup")}
            </Button>
          </Row>
        ) : null}
      </Section> : null}
      <Updates />
      <Section title="Help">
        <Row title="Report a problem" note="Something broke or works oddly? You see all that is sent.">
          <Button size="sm" variant="outline" onClick={() => openReport()}>
            <BugIcon /> {t("Report")}
          </Button>
        </Row>
      </Section>
      <Section title="Credits">
        <Row title="Interface" note="Adapted from T3 Code (MIT License)." />
      </Section>
    </Page>
  );
}
