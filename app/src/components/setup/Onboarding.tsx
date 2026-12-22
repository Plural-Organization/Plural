// The first run: a welcome, how the person will work, then short chapters for that way (lib/onboarding.ts says
// which). Every screen can be passed, and the whole of it left, except the engine, without which nothing runs.
// The same chapters open again from Settings and from a new team's first screen.
import { TagGroup, Tag, Label, type Key } from "@heroui/react";
import type { OrganizationView } from "@plural/client";
import { ArrowRightIcon, CheckIcon, FolderPlusIcon, MessagesSquareIcon, UsersIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useState } from "react";
import { LANGUAGES, lang, setLang, t, type Lang } from "~/i18n";
import { HEARD_FROM, setHeardFrom, track, useAnalytics, type HeardFrom } from "~/lib/analytics";
import { chaptersOf, keepPlace, keptPlace, stepsFor, type Chapter, type Entry, type Needs, type Path, type Step } from "~/lib/onboarding";
import { cn } from "~/lib/utils";
import { shell } from "~/platform";
import { holdDark } from "~/state/appearance";
import type { Setup } from "~/state/setup";
import { LogoMark } from "../LogoMark";
import { Face, Glass, MainButton, QuietButton, Scene, type Mood } from "./onboarding/parts";
import { PlanStep } from "./onboarding/PlanStep";
import { AgentStep, EngineStep, MapStep, TryStep } from "./onboarding/Solo";
import { CreateStep, InviteStep, LiveStep, TeamStep } from "./onboarding/Team";

/** Where the person goes from the first run. */
export type Leave = { to: "workspace" } | { to: "folder" } | { to: "organization"; id: string } | { to: "session"; link: string };

const MOOD: Record<Step, Mood> = { welcome: "night", fork: "night", done: "night", engine: "solo", account: "solo", ai: "solo", try: "solo", map: "solo", team: "team", live: "team", create: "team", invite: "team", plan: "plan" };
const CHAPTERS: Record<Chapter, string> = { solo: "Solo", team: "The team", plan: "The plan" };

export function Onboarding({ setup, entry = "welcome", organizations, invite, name, onHoldInvite, onOrganization, onLeave, onJoin }: {
  setup: Setup;
  entry?: Entry;
  organizations: readonly OrganizationView[];
  /** An organization's invite the app was opened with: the welcome leads straight to it. */
  invite: string | null;
  /** What to call this person in an organization they join. */
  name: string;
  onHoldInvite: (code: string) => void;
  /** An organization was made or joined on the way. */
  onOrganization: (id: string) => void;
  onLeave: (leave: Leave) => void;
  /** A browser with no engine can still open a session by its link. */
  onJoin?: () => void;
}) {
  // The scene is dark whatever the theme is, so the whole window is, menus included.
  useLayoutEffect(() => holdDark(), []);
  const engineReady = setup.engine?.installed === true && setup.engine.problem === null;
  const [kept] = useState(() => (entry === "welcome" ? keptPlace() : null));
  // Settled when the way is chosen: its screen does not leave the row because the engine arrived meanwhile.
  const [engineNeeded, setEngineNeeded] = useState(kept?.step === "engine");
  const needs = (engine: boolean): Needs => ({ engine, hub: shell().can.hub, guest: shell().kind === "browser" });
  const [path, setPath] = useState<Path>(kept?.path ?? null);
  const steps = stepsFor(path, entry, needs(engineNeeded));
  const [step, setStepNow] = useState<Step>(kept !== null && steps.includes(kept.step) ? kept.step : steps[0]!);
  // Which way the last move went, so a step comes in from the side it lies on.
  const [back, setBack] = useState(false);
  const [made, setMade] = useState<OrganizationView | null>(null);
  const [joined, setJoined] = useState<string | null>(null);

  useEffect(() => {
    if (entry === "welcome") keepPlace(step === "welcome" ? null : { path, step });
  }, [entry, path, step]);

  const show = (next: Step, backwards = false) => {
    setBack(backwards);
    setStepNow(next);
  };
  const leave = (where: Leave) => {
    keepPlace(null);
    onLeave(where);
  };
  const next = () => {
    track("onboarding_step_completed", { step });
    const at = steps[steps.indexOf(step) + 1];
    if (at === undefined) leave({ to: "workspace" });
    else show(at);
  };
  const previous = () => show(steps[Math.max(0, steps.indexOf(step) - 1)]!, true);
  const choose = (chosen: Exclude<Path, null>) => {
    track("onboarding_step_completed", { step });
    setEngineNeeded(!engineReady);
    setPath(chosen);
    show(stepsFor(chosen, "welcome", needs(!engineReady))[2]!);
  };
  const chapters = path === "invited" ? [] : chaptersOf(steps, step);
  const current = chapters.filter((chapter) => chapter.at > 0).at(-1);
  const open = made?.organization ?? organizations.find((view) => view.organization.id === joined)?.organization ?? organizations[0]?.organization ?? null;
  const first = steps[0] === step;
  const walk = (label?: string) => (
    <>
      <MainButton onClick={next}>{label ?? t("Next")}</MainButton>
      {first ? null : <QuietButton onClick={previous}>{t("Back")}</QuietButton>}
    </>
  );

  return (
    <div className="onb dark relative isolate flex h-full flex-col overflow-hidden">
      <Scene mood={MOOD[step]} />
      <header className="drag-region relative flex h-(--workspace-topbar-height) min-h-12 shrink-0 items-center justify-center px-4">
        {chapters.length > 0 && entry !== "engine" ? (
          <ol className="flex items-center gap-5 sm:gap-7" aria-label={t("Chapters")}>
            {chapters.map((chapter) => {
              const now = chapter === current;
              const passed = chapter.at > 0 && !now;
              return (
                <li key={chapter.id} aria-current={now ? "step" : undefined} className={cn("flex items-center gap-2 text-[13px]", now ? "font-semibold" : passed ? "font-medium" : "font-medium text-white/75")}>
                  {passed ? <CheckIcon className="size-3.5" aria-hidden /> : null}
                  {t(CHAPTERS[chapter.id])}
                  <span aria-hidden className="hidden gap-1 sm:flex">
                    {Array.from({ length: now ? chapter.of : 1 }, (_, index) => (
                      <span key={index} className={cn("h-[3px] w-5 rounded-full transition-colors", (passed || (now && index < chapter.at)) ? "bg-white" : "bg-white/30")} />
                    ))}
                  </span>
                </li>
              );
            })}
          </ol>
        ) : null}
        {step !== "welcome" && step !== "done" && entry !== "engine" ? (
          <QuietButton className="absolute end-[max(0.75rem,calc(100vw-env(titlebar-area-width,100vw)-env(titlebar-area-x,0px)+0.75rem))] min-h-9 text-[13px]" onClick={() => leave({ to: "workspace" })}>
            {entry === "team" ? t("Close") : t("Skip")}
          </QuietButton>
        ) : null}
        {step === "welcome" ? <Language /> : null}
      </header>

      <main className="onb-body flex min-h-0 flex-1 overflow-x-hidden overflow-y-auto">
        {/* Keyed by the step, so each one is mounted anew and comes in with the motion of `.onboarding-step`. */}
        <div key={step} data-back={back || undefined} className="onboarding-step m-auto flex min-h-0 w-full">
          {step === "welcome" ? (
            <div className="onb-in m-auto flex max-w-5xl flex-col items-center gap-6 px-6 py-8 text-center">
              <LogoMark className="size-28 sm:size-36" />
              <h1 className="onb-display">{t("Welcome to Plural")}</h1>
              <p className="max-w-[35rem] text-lg leading-relaxed text-white/88 text-balance sm:text-xl">{t("This is where you work together with AI agents. Alone or with your whole team.")}</p>
              <div className="mt-3 flex flex-col items-center gap-1.5">
                <MainButton className="min-h-14 px-8 text-[17px]" autoFocus onClick={() => (invite !== null ? choose("invited") : next())}>{t("Start")}</MainButton>
                {engineReady || setup.loading ? <QuietButton onClick={() => leave({ to: "workspace" })}>{t("I already know Plural")}</QuietButton> : onJoin ? <QuietButton onClick={onJoin}>{t("I only have a link to join")}</QuietButton> : null}
              </div>
            </div>
          ) : null}

          {step === "fork" ? (
            <div className="onb-in m-auto flex w-full max-w-[78rem] flex-col items-center gap-9 px-6 py-8">
              <h1 className="onb-title text-center">{t("How will you work?")}</h1>
              <div className="grid w-full gap-5 md:grid-cols-3">
                <Way title={t("On my own")} note={t("Your agent works on your computer. There is nothing to pay.")} hint={t("3 short screens")} onPick={() => choose("solo")}>
                  <span className="flex items-center gap-2.5"><Face letter="A" size={64} /><span className="w-10 border-t-2 border-dashed border-white/45" /><Bot size={64} /></span>
                </Way>
                <Way title={t("With a team")} note={t("First try the agent yourself, then set up the team and see how the plan works.")} hint={t("Solo, team and plan")} onPick={() => choose("team")}>
                  <span className="flex gap-5 rounded-[1.375rem] border-[1.5px] border-white/35 px-6 py-4">
                    {["A", "L", "M"].map((letter) => <span key={letter} className="flex flex-col items-center gap-2"><Face letter={letter} size={46} /><Bot size={30} /></span>)}
                  </span>
                </Way>
                <Way title={t("I was invited")} note={t("Paste the link. We show where it leads and what you can do there.")} hint={t("One screen and you are in")} onPick={() => choose("invited")}>
                  <span className="flex items-center gap-3 rounded-2xl bg-white px-4 py-3 text-[15px] font-semibold text-[#0b0c0f]"><Face letter="L" size={32} /> {t("Join us in Acme")}</span>
                </Way>
              </div>
              <p className="text-center text-[15px] text-white/80 text-pretty">{t("Starting alone and building a team later? The team and plan chapters wait on your team's first screen.")}</p>
            </div>
          ) : null}

          {step === "engine" ? <EngineStep setup={setup} actions={entry === "engine" ? onJoin ? <QuietButton line onClick={onJoin}>{t("I only have a link to join")}</QuietButton> : null : <><MainButton disabled={!engineReady} onClick={next}>{t("Next")}</MainButton><QuietButton onClick={previous}>{t("Back")}</QuietButton></>} /> : null}
          {step === "ai" ? <AgentStep setup={setup} onNext={next} onBack={previous} /> : null}
          {step === "try" ? <TryStep onNext={next} onBack={previous} /> : null}
          {step === "map" ? <MapStep actions={walk()} /> : null}
          {step === "team" ? <TeamStep actions={walk()} /> : null}
          {step === "live" ? <LiveStep actions={walk()} /> : null}
          {step === "create" ? (
            <CreateStep
              account={setup.account}
              onAccount={setup.refresh}
              organizations={organizations}
              made={made}
              onMade={(view) => {
                setMade(view);
                onOrganization(view.organization.id);
              }}
              onNext={next}
              onBack={previous}
            />
          ) : null}
          {step === "plan" ? <PlanStep actions={walk(entry === "team" ? t("Got it") : undefined)} /> : null}
          {step === "invite" ? (
            <InviteStep
              key={invite}
              code={invite}
              account={setup.account}
              onAccount={setup.refresh}
              name={name}
              onHold={onHoldInvite}
              onJoined={(id) => {
                setJoined(id);
                onOrganization(id);
                next();
              }}
              onSession={(link) => leave({ to: "session", link })}
              onBack={previous}
            />
          ) : null}

          {step === "done" ? (
            <div className="onb-in m-auto flex w-full max-w-4xl flex-col items-center gap-5 px-6 py-8 text-center">
              <LogoMark className="size-20" />
              <h1 className="onb-display !text-[clamp(2.5rem,5vw,4.25rem)]">{t("You are all set")}</h1>
              <p className="text-lg text-white/88">{t("Where do we start?")}</p>
              <div className="mt-3 flex w-full flex-wrap justify-center gap-5 text-start">
                {path !== "invited" || engineReady ? <Go icon={FolderPlusIcon} title={t("Open my project")} note={t("The agent works in the folder you choose.")} onPick={() => (track("onboarding_step_completed", { step }), leave({ to: "folder" }))} /> : null}
                {open !== null ? (
                  <Go icon={MessagesSquareIcon} title={t("Open “{name}”", { name: open.name })} note={t("Channels, chat and your team's sessions.")} onPick={() => (track("onboarding_step_completed", { step }), leave({ to: "organization", id: open.id }))} />
                ) : (
                  <Go icon={UsersIcon} title={t("Set up a team")} note={t("How a team works, inviting people and the price.")} onPick={() => (setPath("team"), show("team"))} />
                )}
              </div>
              <QuietButton onClick={() => (track("onboarding_step_completed", { step }), leave({ to: "workspace" }))}>{t("Just look around")} <ArrowRightIcon className="size-4" /></QuietButton>
              <p className="text-[13px] text-white/75">{t("You can go through this again from Settings, under About.")}</p>
              <HeardFromQuestion />
            </div>
          ) : null}
        </div>
      </main>
    </div>
  );
}

function Bot({ size }: { size: number }) {
  return (
    <span aria-hidden className="flex items-center justify-center bg-white text-[#0b0c0f]" style={{ width: size, height: size, borderRadius: size * 0.3 }}>
      <LogoMark className="size-[62%]" />
    </span>
  );
}

function Way({ title, note, hint, onPick, children }: { title: string; note: string; hint: string; onPick: () => void; children: React.ReactNode }) {
  return (
    <button type="button" onClick={onPick} className="onb-glass onb-card group flex flex-col overflow-hidden text-start">
      <span className="flex h-36 w-full items-center justify-center border-b border-white/10 bg-white/[0.045] px-4 lg:h-48">{children}</span>
      <span className="flex w-full flex-1 flex-col gap-2 p-6">
        <span className="flex items-center justify-between gap-3 font-(family-name:--font-display) text-[1.375rem] font-bold tracking-tight">{title} <ArrowRightIcon className="size-5 shrink-0 transition-transform group-hover:translate-x-1" /></span>
        <span className="text-[15px] leading-relaxed text-white/85">{note}</span>
        <span className="mt-auto pt-3 text-[13px] text-white/75">{hint}</span>
      </span>
    </button>
  );
}

function Go({ icon: Icon, title, note, onPick }: { icon: typeof UsersIcon; title: string; note: string; onPick: () => void }) {
  return (
    <button type="button" onClick={onPick} className="onb-glass onb-card flex max-w-md flex-1 basis-72 flex-col gap-2 p-6 text-start">
      <Icon className="size-6.5" strokeWidth={1.75} />
      <span className="mt-4 flex items-center justify-between gap-3 font-(family-name:--font-display) text-xl font-bold"><span className="min-w-0 truncate">{title}</span> <ArrowRightIcon className="size-5 shrink-0" /></span>
      <span className="text-[15px] leading-relaxed text-white/85">{note}</span>
    </button>
  );
}

/** The language, before anything is read. */
function Language() {
  return (
    <div role="group" aria-label={t("Interface language")} className="no-drag absolute end-[max(0.75rem,calc(100vw-env(titlebar-area-width,100vw)-env(titlebar-area-x,0px)+0.75rem))] flex">
      {LANGUAGES.map((item) => (
        <button key={item.value} type="button" lang={item.value} aria-pressed={lang() === item.value} onClick={() => setLang(item.value as Lang)} className={cn("h-9 cursor-pointer rounded-lg px-2.5 text-[13px] outline-none focus-visible:ring-2 focus-visible:ring-white", lang() === item.value ? "font-semibold text-white" : "text-white/75 hover:text-white")}>
          {item.native}
        </button>
      ))}
    </div>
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

/** One optional question for the first-run event; skipped by not answering, unasked when usage data is off. */
function HeardFromQuestion() {
  const status = useAnalytics();
  const [picked, setPicked] = useState<HeardFrom | null | undefined>(undefined);
  if (status === null || !status.active || status.consent === "denied") return null;
  const saved = status.heardFrom !== null && (HEARD_FROM as readonly string[]).includes(status.heardFrom) ? (status.heardFrom as HeardFrom) : null;
  const shown = picked === undefined ? saved : picked;
  return (
    <TagGroup
      className="hero mt-4 flex w-full max-w-md flex-col items-center gap-2 border-t pt-5"
      selectionMode="single"
      selectedKeys={shown ? [shown] : []}
      onSelectionChange={(keys) => {
        const next = ([...(keys as Set<Key>)][0] ?? null) as HeardFrom | null;
        setPicked(next);
        void setHeardFrom(next);
      }}
    >
      <Label className="text-xs text-muted-foreground">{t("How did you hear about Plural? (optional)")}</Label>
      <TagGroup.List className="flex flex-wrap justify-center gap-1.5">
        {HEARD_FROM.map((id) => (
          <Tag key={id} id={id} textValue={t(HEARD_LABELS[id])}>
            {t(HEARD_LABELS[id])}
          </Tag>
        ))}
      </TagGroup.List>
    </TagGroup>
  );
}
