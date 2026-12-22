// The chapter about working alone: the agent, a first task to try, and where things are.
import { ArrowDownIcon, ArrowLeftIcon, ArrowUpIcon, CheckIcon, ChevronRightIcon, CpuIcon, FolderIcon, KeyRoundIcon, LayoutGridIcon, LinkIcon, RotateCcwIcon, ShieldIcon, SquarePenIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import type { Preset } from "~/platform";
import { shell } from "~/platform";
import { agent } from "~/state/agent";
import type { Setup } from "~/state/setup";
import { ProviderLogo } from "../../ProviderLogo";
import { Spinner } from "../../ui/spinner";
import { AgentPicker } from "../AgentPicker";
import { BrowserEngineSetup, EngineInstall } from "../EngineSetup";
import { Glass, MainButton, Pin, Places, QuietButton, Split, Spot } from "./parts";

export function EngineStep({ setup, actions }: { setup: Setup; actions?: React.ReactNode }) {
  const ready = setup.engine?.installed === true && setup.engine.problem === null;
  return (
    <Split
      title={t("One thing to install")}
      text={t("The engine is the part of Plural that runs agents on your computer. Without it there is nothing to talk to.")}
      actions={actions}
      aside={
        <Glass className="hero p-6">
          {setup.loading ? (
            <Spinner tone="muted" />
          ) : ready ? (
            <p className="flex items-center gap-3 text-base font-semibold">
              <span className="flex size-9 items-center justify-center rounded-full bg-[#7ff0b2] text-[#06301b]"><CheckIcon className="size-5" /></span>
              {t("Installed and working")}
            </p>
          ) : shell().kind === "browser" ? (
            <BrowserEngineSetup engine={setup.engine} stuck={setup.stuck} />
          ) : (
            <EngineInstall problem={setup.engine?.problem ?? null} onCheck={setup.refresh} />
          )}
        </Glass>
      }
    />
  );
}

const READY = "ready";

function AgentRow({ logo, title, note, state, on, onPick }: { logo: React.ReactNode; title: string; note: string; state: React.ReactNode; on: boolean; onPick: () => void }) {
  return (
    <button
      type="button"
      onClick={onPick}
      aria-pressed={on}
      className={cn("onb-card flex w-full items-center gap-4 rounded-[1.125rem] border-[1.5px] px-4 py-3.5 text-start hover:translate-y-0", on ? "border-white bg-white/12" : "border-white/14 bg-white/[0.03]")}
    >
      <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-white/10">{logo}</span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="text-base leading-snug font-semibold text-pretty">{title}</span>
        <span className="text-sm text-white/75">{note}</span>
      </span>
      {state}
    </button>
  );
}

/** What a found agent still needs, in a word on its row and a sentence under its name. */
function needs(preset: Preset): { note: string; word: string } {
  const state = preset.readiness.state;
  if (state === READY) return { note: t("Your own subscription, already signed in"), word: t("Ready") };
  if (state === "needs_sign_in") return { note: t("Installed, not signed in yet"), word: t("Sign in") };
  return { note: t("Not on this computer yet"), word: t("Install") };
}

export function AgentStep({ setup, onNext, onBack }: { setup: Setup; onNext: () => void; onBack: () => void }) {
  const { catalog } = setup;
  const apps = (catalog?.presets ?? []).filter((preset) => preset.connection === "oauth" && preset.id !== "demo").sort((a, b) => Number(b.readiness.state === READY) - Number(a.readiness.state === READY));
  // The best known two are always offered; the rest only when this computer has them.
  const shown = apps.filter((preset, index) => index < 2 || preset.readiness.state === READY).slice(0, 4);
  const current = catalog?.presets.find((preset) => preset.id === catalog.current.preset && preset.id !== "demo" && preset.readiness.state === READY) ?? null;
  const [picked, setPicked] = useState<string | null>(null);
  // Everything about one provider: its key, its model, signing in.
  const [open, setOpen] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const chosen = shown.find((preset) => preset.id === picked && preset.readiness.state === READY) ?? current ?? shown.find((preset) => preset.readiness.state === READY) ?? null;

  // Chosen on a provider's own page: back to the list, where it shows as chosen.
  const inUse = catalog?.current.preset;
  useEffect(() => setOpen(null), [inUse]);

  const use = async () => {
    if (catalog === null || chosen === null) return;
    if (catalog.current.preset === chosen.id) return onNext();
    setBusy(true);
    setProblem(null);
    const model = chosen.saved?.model || chosen.models[0] || null;
    const tested = await agent.test(catalog, chosen, model);
    const used = tested.ok ? await agent.use(catalog, chosen, model) : tested;
    if (used.ok) await setup.refreshCatalog();
    setBusy(false);
    if (used.ok) onNext();
    else setProblem(used.message || t("That did not work."));
  };
  const first = (connection: Preset["connection"]) => catalog?.presets.find((preset) => preset.id !== "demo" && preset.connection === connection)?.id ?? null;
  const other = (id: string | null) => id !== null && setOpen(id);

  return (
    <Split
      title={t("Which agent will do the work?")}
      text={t("Plural does not sell AI. It takes the one you already have and runs it on your computer.")}
      actions={
        // One provider's own page has its own button to press.
        open !== null ? <QuietButton line onClick={() => setOpen(null)}>{t("Back")}</QuietButton> : <>
          {chosen !== null ? <MainButton busy={busy} onClick={() => void use()}>{t("Use {name}", { name: chosen.label })}</MainButton> : <MainButton onClick={onNext}>{t("Choose later")}</MainButton>}
          <QuietButton onClick={onBack}>{t("Back")}</QuietButton>
        </>
      }
      note={problem !== null ? <span role="alert" className="text-[#ffb4b4]">{problem}</span> : t("You can change it in Settings at any time.")}
      aside={
        <Glass className="flex max-h-[min(40rem,calc(100dvh-9rem))] flex-col gap-3 overflow-y-auto p-5">
          {catalog === null ? (
            setup.catalogError !== null ? (
              <div className="flex flex-col items-start gap-4 p-3 text-sm text-white/85">
                <p role="alert">{t(setup.catalogError)}</p>
                <QuietButton line onClick={() => void setup.refreshCatalog()}><RotateCcwIcon className="size-4" /> {t("Try again")}</QuietButton>
              </div>
            ) : (
              <p className="flex items-center gap-3 p-3 text-sm text-white/80"><Spinner size="sm" /> {t("Looking for agents on this computer…")}</p>
            )
          ) : open !== null ? (
            <>
              <QuietButton className="self-start px-3" onClick={() => setOpen(null)}>
                <ArrowLeftIcon className="size-4" /> {t("All agents")}
              </QuietButton>
              <AgentPicker key={open} catalog={catalog} onChanged={setup.refreshCatalog} compact start={open} />
            </>
          ) : (
            <>
              <p className="px-1 text-sm font-semibold text-white/85">{t("On this computer")}</p>
              {shown.map((preset) => {
                const { note, word } = needs(preset);
                const ready = preset.readiness.state === READY;
                return (
                  <AgentRow
                    key={preset.id}
                    logo={<ProviderLogo id={preset.id} label={preset.label} size={28} />}
                    title={preset.label}
                    note={note}
                    on={chosen?.id === preset.id}
                    onPick={() => (ready ? setPicked(preset.id) : setOpen(preset.id))}
                    state={ready ? <span className="flex items-center gap-1.5 text-[13px] font-semibold text-[#7ff0b2]"><CheckIcon className="size-4" /> {word}</span> : <span className="text-sm font-semibold">{word}</span>}
                  />
                );
              })}
              <p className="px-1 pt-2 text-sm font-semibold text-white/85">{t("Or connect")}</p>
              {/* The key of a provider in use shows here as chosen too. */}
              <AgentRow logo={<KeyRoundIcon className="size-5" />} title={t("API key")} note={t("Anthropic, OpenAI, Google and others")} on={chosen !== null && chosen.connection !== "oauth" && chosen.connection !== "local"} onPick={() => other(first("api_key"))} state={<ChevronRightIcon className="size-5 text-white/70" />} />
              <AgentRow logo={<CpuIcon className="size-5" />} title={t("A model on this computer")} note={t("For example, through Ollama")} on={chosen?.connection === "local"} onPick={() => other(first("local"))} state={<ChevronRightIcon className="size-5 text-white/70" />} />
            </>
          )}
        </Glass>
      }
    />
  );
}

/** How far the example is: the person sends, the agent asks, the person answers, the change is there. */
type Try = "write" | "reading" | "asks" | "running" | "refused" | "done";

function Bubble({ children }: { children: React.ReactNode }) {
  return <div className="max-w-[80%] self-end rounded-[1.125rem] bg-[#2b4aa8] px-4 py-3 text-[15px] leading-snug">{children}</div>;
}

function Working({ text }: { text: string }) {
  return (
    <p role="status" className="flex items-center gap-3 text-sm text-white/80">
      <span className="onb-dots" aria-hidden><i /><i /><i /></span> {text}
    </p>
  );
}

/** A session to try with nothing behind it: no agent runs, and it says so. */
export function TryStep({ onNext, onBack }: { onNext: () => void; onBack: () => void }) {
  const [at, setAt] = useState<Try>("write");
  useEffect(() => {
    if (at !== "reading" && at !== "running") return;
    const timer = setTimeout(() => setAt(at === "reading" ? "asks" : "done"), at === "reading" ? 1500 : 1300);
    return () => clearTimeout(timer);
  }, [at]);
  const step = at === "write" ? 0 : at === "done" ? 3 : at === "reading" || at === "asks" || at === "refused" ? 1 : 2;
  const steps = [
    { title: t("Say what to do"), note: t("In your own words, like to a colleague.") },
    { title: t("Decide what it may do"), note: t("Before a risky step the agent waits for your yes.") },
    { title: t("See what changed"), note: t("Green was added, red was removed.") },
  ];
  const task = t("Make the “Contact us” button easier to notice");
  return (
    <Split
      title={t("Give it a first task")}
      text={t("Try it here: this is an example, no agent runs and your files are not touched.")}
      actions={
        <>
          {/* Until the example is through, the one thing to press is in it. */}
          {at === "done" ? <MainButton onClick={onNext}>{t("Got it, next")}</MainButton> : <QuietButton line className="min-h-12 px-6" onClick={onNext}>{t("Next")}</QuietButton>}
          <QuietButton onClick={onBack}>{t("Back")}</QuietButton>
        </>
      }
      aside={
        <Glass className="flex min-h-[32rem] flex-col overflow-hidden">
          <div className="flex h-14 shrink-0 items-center gap-3 border-b border-white/10 px-5 text-[15px] font-semibold">
            <span className={cn("size-2 rounded-full", at === "asks" ? "bg-[#ffc53d]" : at === "reading" || at === "running" ? "bg-[#46d98a]" : "bg-white/40")} />
            {t("Example")}
            <span className="ms-auto text-[13px] font-medium text-white/80">{at === "asks" ? <span className="text-[#ffd77a]">{t("The agent is waiting for you")}</span> : at === "reading" || at === "running" ? t("The agent is working") : at === "done" ? t("Done") : null}</span>
          </div>
          <div className="onb-in flex flex-1 flex-col gap-4 p-6">
            {at === "write" ? <p className="m-auto flex max-w-64 flex-col items-center gap-2 text-center text-[15px] leading-relaxed text-white/80 text-pretty">{t("The task is already written. Press Send and see how it goes.")} <ArrowDownIcon className="size-5" aria-hidden /></p> : <Bubble>{task}</Bubble>}
            {at === "reading" ? <Working text={t("Reading the page…")} /> : null}
            {step >= 1 && at !== "reading" ? <p className="max-w-[90%] text-[15px] leading-relaxed text-white/90">{t("I made the button bigger and its text bolder. I want to check that the page still builds.")}</p> : null}
            {at === "asks" ? (
              <div className="flex flex-col gap-4 rounded-[1.25rem] border-[1.5px] border-[#ffc53d] bg-[#ffc53d]/10 p-5">
                <p className="flex items-center gap-3 text-base font-semibold"><ShieldIcon className="size-5 text-[#ffd77a]" /> {t("May I run this command?")}</p>
                <code className="rounded-xl bg-black/45 px-4 py-3 font-mono text-sm">npm run build</code>
                <div className="flex flex-wrap gap-2">
                  <MainButton arrow={false} className="min-h-11" onClick={() => setAt("running")}>{t("Allow")}</MainButton>
                  <QuietButton line onClick={() => setAt("refused")}>{t("No")}</QuietButton>
                </div>
              </div>
            ) : null}
            {at === "refused" ? (
              <div className="flex flex-col items-start gap-3">
                <p className="text-[15px] leading-relaxed text-white/90">{t("Nothing ran. The agent does not go around your no: it offers another way or asks what to do.")}</p>
                <QuietButton line onClick={() => setAt("asks")}><RotateCcwIcon className="size-4" /> {t("Answer again")}</QuietButton>
              </div>
            ) : null}
            {at === "running" ? <Working text={t("Building the page…")} /> : null}
            {at === "done" ? (
              <div className="overflow-hidden rounded-[1.125rem] border border-white/14">
                <p className="flex items-center gap-3 border-b border-white/10 px-4 py-2.5 font-mono text-[13px]">
                  <span className="min-w-0 flex-1 truncate">button.css</span> <span className="text-[#7ff0b2]">+2</span> <span className="text-[#ffb4b4]">−1</span>
                </p>
                <div className="font-mono text-[13px] leading-7">
                  <p className="bg-[#f87171]/18 px-4 text-[#ffc4c4]">- padding: 8px 12px;</p>
                  <p className="bg-[#46d98a]/18 px-4 text-[#a9f5cc]">+ padding: 14px 22px;</p>
                  <p className="bg-[#46d98a]/18 px-4 text-[#a9f5cc]">+ font-weight: 600;</p>
                </div>
              </div>
            ) : null}
            <button
              type="button"
              disabled={at !== "write"}
              onClick={() => setAt("reading")}
              className={cn("mt-auto flex w-full items-center gap-3 rounded-[1.125rem] border px-4 py-3 text-start text-[15px]", at === "write" ? "cursor-pointer border-white/50 bg-white/[0.07]" : "border-white/14 bg-white/[0.03] text-white/70")}
            >
              <span className="min-w-0 flex-1">{at === "write" ? task : t("Message the agent")}</span>
              <span className={cn("flex shrink-0 items-center gap-2 rounded-full text-sm font-semibold", at === "write" ? "bg-white px-3.5 py-2 text-[#0b0c0f]" : "bg-white/14 p-2")}>
                {at === "write" ? t("Send") : null} <ArrowUpIcon className="size-4" />
              </span>
            </button>
          </div>
        </Glass>
      }
    >
      <ol className="flex flex-col gap-4">
        {steps.map((item, index) => (
          <li key={item.title} aria-current={index === step ? "step" : undefined} className="flex gap-3.5">
            <span className={cn("flex size-7 shrink-0 items-center justify-center rounded-full text-[13px] font-bold", index < step ? "bg-[#7ff0b2] text-[#06301b]" : index === step ? "bg-white text-[#0b0c0f]" : "border-[1.5px] border-white/45 text-white/85")}>
              {index < step ? <CheckIcon className="size-4" strokeWidth={2.6} /> : index + 1}
            </span>
            <span className="flex min-w-0 flex-col gap-0.5 pt-0.5">
              <span className="text-base font-semibold">{item.title}</span>
              {index === step ? <span className="text-sm leading-snug text-white/80 text-pretty">{item.note}</span> : null}
            </span>
          </li>
        ))}
      </ol>
    </Split>
  );
}

function Session({ title, dot, on = false }: { title: string; dot: string; on?: boolean }) {
  return (
    <p className={cn("flex h-9 items-center gap-2.5 rounded-lg px-3 text-[13px]", on ? "bg-white/12" : "text-white/75")}>
      <span className="size-2 shrink-0 rounded-full" style={{ background: dot }} /> <span className="truncate">{title}</span>
    </p>
  );
}

export function MapStep({ actions }: { actions: React.ReactNode }) {
  const [at, setAt] = useState<number | null>(null);
  return (
    <Split
      wide
      title={t("Everything is close by")}
      text={t("Four places you will use every day.")}
      actions={actions}
      aside={
        <Glass aria-hidden className="flex h-[34rem] w-full overflow-hidden rounded-e-none border-e-0 lg:min-w-[46rem]">
          <div className="flex w-60 shrink-0 flex-col gap-1.5 border-e border-white/10 p-3 pt-4">
            <p className="flex h-9 items-center gap-2.5 px-3 text-[13px] text-white/75"><SquarePenIcon className="size-4" /> {t("New session")}</p>
            <Spot index={1} at={at} className="flex h-11 items-center gap-2.5 ps-3 pe-1.5 text-[13px]"><LayoutGridIcon className="size-4 shrink-0" /> <span className="min-w-0 flex-1 truncate">{t("Mission control")}</span> <Pin>2</Pin></Spot>
            <Spot index={0} at={at} className="mt-3 p-1.5">
              <p className="flex items-center gap-2 pb-1 ps-2 text-[13px] font-semibold"><FolderIcon className="size-4" /> <span className="flex-1">{t("website")}</span> <Pin>1</Pin></p>
              <Session title={t("Button in the header")} dot="#46d98a" on />
              <Session title={t("Texts on the main page")} dot="#ffc53d" />
              <Session title={t("Loading speed")} dot="#7b8494" />
            </Spot>
          </div>
          <div className="flex min-w-0 flex-1 flex-col">
            <div className="flex h-15 shrink-0 items-center gap-6 border-b border-white/10 px-5 text-sm font-semibold">
              <span className="truncate">{t("Button in the header")}</span>
              <Spot index={3} at={at} className="flex h-10 shrink-0 items-center gap-2 ps-3 pe-1.5 text-[13px] font-medium"><LinkIcon className="size-4" /> {t("Link")} <Pin>4</Pin></Spot>
            </div>
            <div className="flex max-w-[27rem] flex-1 flex-col gap-4 p-5">
              <Bubble>{t("Make the button easier to notice")}</Bubble>
              <p className="text-sm leading-relaxed text-white/90">{t("I made the button bigger and its text bolder.")}</p>
              <Spot index={2} at={at} className="flex flex-col gap-3 p-3">
                <p className="flex items-center gap-1 text-[13px]"><span className="rounded-lg bg-white/15 px-2.5 py-1.5 font-semibold">{t("Changes")}</span><span className="px-2 text-white/80">{t("Preview")}</span><span className="px-2 text-white/80">{t("Terminal")}</span><span className="ms-auto"><Pin>3</Pin></span></p>
                <div className="overflow-hidden rounded-lg font-mono text-xs leading-6">
                  <p className="bg-[#f87171]/18 px-3 text-[#ffc4c4]">- padding: 8px 12px;</p>
                  <p className="bg-[#46d98a]/18 px-3 text-[#a9f5cc]">+ padding: 14px 22px;</p>
                </div>
              </Spot>
              <p className="mt-auto rounded-2xl border border-white/14 px-4 py-3.5 text-sm text-white/70">{t("Message the agent")}</p>
            </div>
          </div>
        </Glass>
      }
    >
      <Places
        at={at}
        onAt={setAt}
        places={[
          { title: t("Projects and sessions"), note: t("Each task lives in a session of its own.") },
          { title: t("Mission control"), note: t("All agents at once. A yellow one is waiting for you.") },
          { title: t("Changes, preview, terminal"), note: t("See the result without leaving the session.") },
          { title: t("Link"), note: t("Ask someone to look. They have nothing to install.") },
        ]}
      />
    </Split>
  );
}
