// The one window a new person meets, over the app itself: which agent will do the work, then straight to a project,
// or to those Claude Code and Codex already worked in.
// While the engine is missing it is about that instead. In a browser with accounts only whoever asked to run sessions
// here meets that, and can leave it: channels need no engine.
import { ArrowLeftIcon, CheckIcon, ChevronRightIcon, FolderPlusIcon, GlobeIcon, GraduationCapIcon, KeyRoundIcon, RotateCcwIcon, ShieldIcon, UsersIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { lang, LANGUAGES, setLang, t } from "~/i18n";
import { HEARD_FROM, setHeardFrom, track, useAnalytics, type HeardFrom } from "~/lib/analytics";
import { foreignProjects, OFFERED_PROJECTS, type ForeignProject } from "~/lib/foreign-agents";
import { cn } from "~/lib/utils";
import { shell, type Preset } from "~/platform";
import { agent } from "~/state/agent";
import { listForeign } from "~/state/rooms";
import type { Setup } from "~/state/setup";
import { Backdrop } from "../Backdrop";
import { ProviderLogo } from "../ProviderLogo";
import { Button } from "../ui/button";
import { Dialog, DialogDescription, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Menu, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";
import { Spinner } from "../ui/spinner";
import { BrowserEngineSetup, EngineInstall } from "./EngineSetup";
import { ImportStep } from "./ImportStep";

const READY = "ready";

export function FirstRun({ setup, engine, onProject, onProjects, onAgents, onLessons, onLater, onTeam, onNoEngine, onJoin }: {
  setup: Setup;
  /** The engine is what is missing. */
  engine: boolean;
  onProject: () => void;
  /** Opens these folders, where other agents worked, as projects. */
  onProjects: (folders: string[]) => void;
  /** Opens the settings of agents, where one is installed, signed in or given a key. */
  onAgents: () => void;
  /** Goes through the lessons first. */
  onLessons: () => void;
  onLater: () => void;
  /** Signs in and opens the team's channel, for someone who came to one; absent for whoever is signed in. */
  onTeam?: () => void;
  /** Goes on without the engine; absent where nothing works without it. */
  onNoEngine?: () => void;
  /** A browser with no engine can still open a session by its link. */
  onJoin?: () => void;
}) {
  const found = useForeignProjects(!engine);
  const [projects, setProjects] = useState(false);
  return (
    <Dialog open onOpenChange={(open) => !open && (engine ? onNoEngine?.() : onLater())}>
      <DialogPopup className="max-w-[30rem] overflow-hidden" showCloseButton={false}>
        <Scene />
        <DialogPanel className="flex flex-col gap-5 space-y-0 p-6 max-sm:p-5">
          {engine ? <Engine setup={setup} onJoin={onJoin} onNoEngine={onNoEngine} /> : projects ? <Projects found={found} onOpen={onProjects} onOther={onProject} onBack={() => setProjects(false)} /> : <Agents setup={setup} onProject={found.length > 0 ? () => setProjects(true) : onProject} onAgents={onAgents} onLessons={onLessons} onLater={onLater} onTeam={onTeam} />}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}

/** What working here looks like, in a few seconds: a task, the agent's question, a yes. */
function Scene() {
  return (
    <div className="relative h-44 shrink-0 overflow-hidden border-b bg-background [@media(max-height:44rem)]:h-28">
      <div className="pixel-grid" />
      <Backdrop />
      <div aria-hidden className="first-run-scene absolute inset-x-6 bottom-4 flex flex-col gap-2 text-[13px]">
        <p className="max-w-[80%] self-end rounded-2xl rounded-ee-md bg-foreground px-3.5 py-2 leading-snug text-background shadow-sm [@media(max-height:44rem)]:hidden">{t("Make the “Contact us” button easier to notice")}</p>
        <p className="self-start rounded-2xl rounded-es-md border bg-popover px-3.5 py-2 leading-snug text-popover-foreground shadow-sm">{t("Done. May I check that the page still builds?")}</p>
        <p className="flex items-center gap-2 self-start rounded-2xl border bg-popover py-1.5 ps-3 pe-1.5 text-popover-foreground shadow-sm">
          <ShieldIcon className="size-3.5 text-muted-foreground" />
          <code className="font-mono text-xs">npm run build</code>
          <span className="rounded-lg bg-foreground px-2.5 py-1 text-xs font-medium text-background">{t("Allow it")}</span>
        </p>
      </div>
      <Languages />
    </div>
  );
}

function Languages() {
  return (
    <Menu>
      <MenuTrigger render={<Button size="xs" variant="outline" className="absolute start-3 top-3 bg-popover/85" aria-label={t("Interface language")} />}>
        <GlobeIcon /> {LANGUAGES.find((item) => item.value === lang())?.native}
      </MenuTrigger>
      <MenuPopup align="end">
        <MenuRadioGroup value={lang()} onValueChange={(value) => setLang(LANGUAGES.find((item) => item.value === value)!.value)}>
          {LANGUAGES.map((item) => (
            <MenuRadioItem key={item.value} value={item.value} lang={item.value} closeOnClick>
              {item.native}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}

function Heading({ title, note }: { title: string; note: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <DialogTitle className="text-2xl leading-tight font-bold tracking-tight text-balance">{title}</DialogTitle>
      <DialogDescription className="text-sm leading-relaxed text-pretty">{note}</DialogDescription>
    </div>
  );
}

function Engine({ setup, onJoin, onNoEngine }: { setup: Setup; onJoin?: () => void; onNoEngine?: () => void }) {
  return (
    <>
      <Heading title={t("One thing to install")} note={onNoEngine ? t("The engine runs agents on your computer. You need it only for sessions of your own: channels and chats work without it.") : t("The engine is the part of Plural that runs agents on your computer. Without it there is nothing to talk to.")} />
      {shell().kind === "browser" ? <BrowserEngineSetup engine={setup.engine} stuck={setup.stuck} /> : <EngineInstall problem={setup.engine?.problem ?? null} onCheck={setup.refresh} />}
      {onNoEngine ? <Button variant="ghost" className="self-center" onClick={onNoEngine}>{t("Not now")}</Button> : onJoin ? <Button variant="ghost" className="self-center" onClick={onJoin}>{t("I only have a link to join")}</Button> : null}
    </>
  );
}

/** Ready, and nothing left to say about it: a CLI whose sign-in nobody can ask about comes with a hint in `detail`. */
const signedIn = (preset: Preset): boolean => preset.readiness.state === READY && preset.readiness.detail === "";

/** The agents offered first: those signed in, then those only known to be installed. */
export function offered(presets: readonly Preset[]): Preset[] {
  const rank = (preset: Preset) => (signedIn(preset) ? 2 : preset.readiness.state === READY ? 1 : 0);
  // The best known two are always offered; the rest only when this computer has them.
  return presets
    .filter((preset) => preset.connection === "oauth" && preset.id !== "demo")
    .sort((a, b) => rank(b) - rank(a))
    .filter((preset, index) => index < 2 || rank(preset) > 0)
    .slice(0, 3);
}

/** What a found agent still needs, in a word at its end and a sentence under its name. */
function needs(preset: Preset): { note: string; word: string } {
  if (signedIn(preset)) return { note: t("Your own subscription, already signed in"), word: t("Ready") };
  if (preset.readiness.state === READY) return { note: t("Installed. Whether it is signed in shows when it first answers."), word: t("Installed") };
  if (preset.readiness.state === "needs_sign_in") return { note: t("Installed, not signed in yet"), word: t("Sign in") };
  return { note: t("Not on this computer yet"), word: t("Install") };
}

function Agents({ setup, onProject, onAgents, onLessons, onLater, onTeam }: { setup: Setup; onProject: () => void; onAgents: () => void; onLessons: () => void; onLater: () => void; onTeam?: () => void }) {
  const { catalog } = setup;
  const ready = (preset: Preset) => preset.readiness.state === READY;
  const known = offered(catalog?.presets ?? []);
  const inUse = catalog?.presets.find((preset) => preset.id === catalog.current.preset && preset.id !== "demo" && ready(preset)) ?? null;
  // One set up already with a key or a model of its own is offered like the rest.
  const shown = inUse === null || known.includes(inUse) ? known : [inUse, ...known.slice(0, 2)];
  const [picked, setPicked] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const chosen = shown.find((preset) => preset.id === picked && ready(preset)) ?? inUse ?? shown.find(ready) ?? null;

  const start = async () => {
    if (catalog === null || chosen === null) return onAgents();
    if (catalog.current.preset !== chosen.id) {
      setBusy(true);
      setProblem(null);
      const model = chosen.saved?.model || chosen.models[0] || "";
      const tested = await agent.test(catalog, chosen, { model });
      const used = tested.ok ? await agent.use(catalog, chosen, { model }) : tested;
      if (used.ok) await setup.refreshCatalog();
      setBusy(false);
      if (!used.ok) return setProblem(used.message || t("That did not work."));
    }
    track("onboarding_step_completed", { step: "ai" });
    onProject();
  };

  return (
    <>
      <Heading title={t("Who will do the work?")} note={t("Plural does not sell AI. It takes the one you already have and runs it on your computer.")} />
      {catalog === null ? (
        setup.catalogError !== null ? (
          <div className="flex flex-col items-start gap-3 rounded-xl border p-4 text-sm">
            <p role="alert">{t(setup.catalogError)}</p>
            <Button size="sm" variant="outline" onClick={() => void setup.refreshCatalog()}>
              <RotateCcwIcon /> {t("Try again")}
            </Button>
          </div>
        ) : (
          <p role="status" className="flex h-32 items-center justify-center gap-3 text-sm text-muted-foreground">
            <Spinner size="sm" tone="muted" /> {t("Looking for agents on this computer…")}
          </p>
        )
      ) : (
        <div className="flex flex-col gap-2">
          {shown.map((preset) => {
            const { note, word } = needs(preset);
            const on = chosen?.id === preset.id;
            return (
              <button
                key={preset.id}
                type="button"
                aria-pressed={ready(preset) ? on : undefined}
                onClick={() => (ready(preset) ? setPicked(preset.id) : onAgents())}
                className={cn(
                  "flex min-h-16 w-full items-center gap-3.5 rounded-xl border px-3.5 py-2.5 text-start transition-colors duration-150 outline-none hover:bg-foreground/[0.04] focus-visible:ring-2 focus-visible:ring-ring",
                  on && "border-foreground/70 bg-foreground/[0.05] ring-1 ring-foreground/70",
                )}
              >
                <ProviderLogo id={preset.id} label={preset.label} size={32} />
                <span className="min-w-0 flex-1">
                  <span className="block text-sm leading-snug font-semibold">{preset.label}</span>
                  <span className="block text-xs text-pretty text-muted-foreground">{preset.connection === "oauth" ? note : t("Already set up on this computer")}</span>
                </span>
                {ready(preset) ? (
                  <span className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-success-foreground"><CheckIcon className="size-3.5" /> {word}</span>
                ) : (
                  <span className="flex shrink-0 items-center gap-0.5 text-xs font-medium">{word} <ChevronRightIcon className="size-3.5" /></span>
                )}
              </button>
            );
          })}
          <Button size="sm" variant="ghost-muted" className="self-start" onClick={onAgents}>
            <KeyRoundIcon /> {t("Another agent or an API key")}
          </Button>
        </div>
      )}
      {problem !== null ? <p role="alert" className="rounded-lg bg-destructive/8 px-3 py-2 text-sm text-destructive-foreground">{problem}</p> : null}
      <div className="flex flex-col gap-1.5">
        <Button data-slot="dialog-action" size="lg" className="h-12 w-full rounded-xl text-[15px] sm:h-12 sm:text-[15px]" disabled={busy || catalog === null} aria-busy={busy || undefined} onClick={() => void start()}>
          {busy ? <Spinner size="sm" /> : chosen !== null ? <FolderPlusIcon /> : null}
          {chosen !== null || catalog === null ? t("Open the first project") : t("Set up an agent")}
        </Button>
        <div className="grid grid-cols-2 gap-1.5">
          <Button variant="outline" disabled={busy} onClick={onLessons}><GraduationCapIcon /> {t("Show me around")}</Button>
          <Button variant="ghost" disabled={busy} onClick={onLater}>{t("Set up later")}</Button>
        </div>
        {onTeam ? <Button variant="ghost" disabled={busy} onClick={onTeam}><UsersIcon /> {t("My team is already in Plural")}</Button> : null}
      </div>
      <p className="text-center text-xs text-pretty text-muted-foreground">{t("Short lessons are always in Settings, under Learning.")}</p>
      <Heard />
    </>
  );
}

/** What Claude Code and Codex left on this computer. Only the desktop app is told the folders; none found, none offered. */
function useForeignProjects(ready: boolean): ForeignProject[] {
  const [found, setFound] = useState<ForeignProject[]>([]);
  useEffect(() => {
    if (!ready || !shell().can.imports) return;
    let stale = false;
    void listForeign().then(
      (sessions) => !stale && setFound(foreignProjects(sessions)),
      () => undefined,
    );
    return () => {
      stale = true;
    };
  }, [ready]);
  return found;
}

function Projects({ found, onOpen, onOther, onBack }: { found: ForeignProject[]; onOpen: (folders: string[]) => void; onOther: () => void; onBack: () => void }) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set(found.slice(0, OFFERED_PROJECTS).map((project) => project.folder)));
  const open = () => {
    track("onboarding_step_completed", { step: "import" });
    onOpen(found.filter((project) => picked.has(project.folder)).map((project) => project.folder));
  };
  return (
    <>
      <Heading title={t("Bring your projects in")} note={t("Claude Code and Codex already worked in these folders. The ones you tick open as projects, with their sessions under them: opening a session continues it here with its history.")} />
      <ImportStep projects={found} picked={picked} onPick={(folder, on) => setPicked((current) => new Set(on ? [...current, folder] : [...current].filter((item) => item !== folder)))} />
      <div className="flex flex-col gap-1.5">
        <Button data-slot="dialog-action" size="lg" className="h-12 w-full rounded-xl text-[15px] sm:h-12 sm:text-[15px]" disabled={picked.size === 0} onClick={open}>
          <CheckIcon /> {t("Open the ticked projects")}
        </Button>
        <div className="grid grid-cols-2 gap-1.5">
          <Button variant="ghost" onClick={onBack}><ArrowLeftIcon /> {t("Back")}</Button>
          <Button variant="outline" onClick={onOther}><FolderPlusIcon /> {t("Another folder")}</Button>
        </div>
      </div>
    </>
  );
}

const HEARD_LABELS: Record<HeardFrom, string> = {
  x: "X",
  product_hunt: "Product Hunt",
  hacker_news: "Hacker News",
  telegram: "Telegram",
  github: "GitHub",
  friend: "A friend",
  other: "Other",
};

/** One optional question for the first-run event; unasked when usage data is off. */
function Heard() {
  const status = useAnalytics();
  if (status === null || !status.active || status.consent === "denied") return null;
  const heard = HEARD_FROM.find((id) => id === status.heardFrom);
  return (
    <Menu>
      <MenuTrigger render={<Button size="xs" variant="ghost-muted" className="-mt-3 self-center" />}>
        {heard === undefined ? t("How did you hear about Plural? (optional)") : t(HEARD_LABELS[heard])}
      </MenuTrigger>
      <MenuPopup align="center">
        <MenuRadioGroup value={heard ?? ""} onValueChange={(value) => void setHeardFrom(value as HeardFrom)}>
          {HEARD_FROM.map((id) => (
            <MenuRadioItem key={id} value={id} closeOnClick>
              {t(HEARD_LABELS[id])}
            </MenuRadioItem>
          ))}
        </MenuRadioGroup>
      </MenuPopup>
    </Menu>
  );
}
