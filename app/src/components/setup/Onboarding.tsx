// First run: the engine, the account, the AI, the chat apps, then a project. Each step says what
// it is for and can be done later from Settings, except the engine, without which nothing runs. Once the engine
// works the whole setup can be skipped; the walk through the workspace (Tour) follows it either way.
import { ArrowLeftIcon, ArrowRightIcon, CheckIcon, CopyIcon, FolderPlusIcon, RefreshCwIcon, TerminalIcon } from "lucide-react";
import { TagGroup, Tag, Label, type Key } from "@heroui/react";
import { useState } from "react";
import { t } from "~/i18n";
import { HEARD_FROM, setHeardFrom, track, useAnalytics, type HeardFrom } from "~/lib/analytics";
import { cn } from "~/lib/utils";
import type { Setup } from "~/state/setup";
import { shell } from "~/platform";
import { daemonPrompt, manualSteps } from "~/lib/install";
import { LogoMark } from "../LogoMark";
import { ProviderLogo } from "../ProviderLogo";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { AccountCard } from "./AccountCard";
import { AgentPicker } from "./AgentPicker";
import { CopyBox } from "./CopyBox";
import { FeatureGrid } from "../Features";

type Step = "welcome" | "engine" | "account" | "ai" | "done";
const STEPS: { id: Step; label: string }[] = [
  { id: "welcome", label: "Welcome" },
  { id: "engine", label: "Engine" },
  { id: "account", label: "Account" },
  { id: "ai", label: "AI" },
  { id: "done", label: "Start" },
];

const SHOWCASE = ["claude_code", "codex_cli", "gemini_cli", "copilot_cli", "cursor_cli", "openrouter", "ollama", "deepseek"];

export function Onboarding({ setup, onFinish, onOpenFolder, onJoin }: { setup: Setup; onFinish: () => void; onOpenFolder: () => void; onJoin?: () => void }) {
  const [step, setStep] = useState<Step>("welcome");
  const index = STEPS.findIndex((item) => item.id === step);
  const go = (offset: number) => {
    if (offset > 0) track("onboarding_step_completed", { step });
    setStep(STEPS[Math.min(STEPS.length - 1, Math.max(0, index + offset))]!.id);
  };
  const finish = () => {
    track("onboarding_step_completed", { step: "done" });
    onFinish();
  };
  const engineReady = setup.engine?.installed === true && setup.engine.problem === null;
  const aiReady = setup.catalog?.presets.find((preset) => preset.id === setup.catalog?.current.preset)?.readiness.state === "ready";
  const canNext = step !== "engine" || engineReady;

  return (
    <div className="onboarding-stage relative flex h-full flex-col overflow-hidden">
      <div className="pixel-grid" />
      <div className="drag-region relative flex h-(--workspace-topbar-height) shrink-0 items-center justify-center">
        <ol className="no-drag flex items-center gap-1.5">
          {STEPS.map((item, position) => (
            <li key={item.id} className="flex items-center gap-1.5">
              <button
                type="button"
                onClick={() => position <= index && setStep(item.id)}
                className={cn(
                  "flex h-6 items-center gap-1.5 rounded-full px-2.5 text-2xs font-medium transition",
                  position === index ? "bg-foreground text-background" : position < index ? "text-foreground" : "text-muted-foreground",
                )}
              >
                {position < index ? <CheckIcon className="size-3" /> : null}
                {item.label}
              </button>
              {position < STEPS.length - 1 ? <span className="h-px w-4 bg-border" /> : null}
            </li>
          ))}
        </ol>
        {engineReady && step !== "done" ? (
          <Button size="xs" variant="ghost-muted" className="no-drag absolute end-4" onClick={onFinish}>
            {t("Skip setup")} <ArrowRightIcon />
          </Button>
        ) : null}
      </div>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className={cn("onboarding-body mx-auto flex min-h-full w-full flex-col justify-center px-6 py-8", step === "ai" ? "max-w-4xl" : step === "welcome" ? "max-w-3xl" : "max-w-xl")}>
          {step === "welcome" ? (
            <div className="flex flex-col items-center gap-6 text-center">
              <LogoMark className="size-20 text-foreground drop-shadow-[0_8px_24px_rgb(0_0_0/45%)]" />
              <div className="space-y-3">
                <h1 className="text-4xl font-semibold tracking-tight text-balance">{t("A workspace for your team and its agents.")}</h1>
                <p className="mx-auto max-w-md text-base text-muted-foreground text-pretty">{t("Everyone keeps their own agent on their own computer, with their own login. Plural gives the agents the team's context, hands tasks from one to another, and opens live sessions in channels, where every risky step waits for a yes.")}</p>
              </div>
              <FeatureGrid className="w-full" />
              <div className="flex gap-2">
                {SHOWCASE.map((id) => (
                  <ProviderLogo key={id} id={id} size={36} />
                ))}
              </div>
              <Button size="lg" className="h-11 rounded-xl px-6" onClick={() => go(1)}>
                {t("Set up Plural")} <ArrowRightIcon />
              </Button>
              {onJoin ? (
                <button type="button" className="text-sm text-muted-foreground underline-offset-4 transition hover:text-foreground hover:underline" onClick={onJoin}>
                  {t("I only have a link to join")}
                </button>
              ) : null}
            </div>
          ) : null}

          {step === "engine" ? (
            <Section title="The Plural engine" note="The app drives plural, the part that runs sessions and the agent on this computer.">
              {setup.loading ? (
                <Spinner tone="muted" />
              ) : engineReady ? (
                <div className="flex items-center gap-3 rounded-2xl border bg-card p-4">
                  <span className="flex size-10 items-center justify-center rounded-xl bg-success/15 text-success">
                    <CheckIcon />
                  </span>
                  <div className="min-w-0">
                    <p className="text-sm font-medium">Installed and working</p>
                    <p className="truncate font-mono text-2xs text-muted-foreground">{setup.engine?.command}</p>
                  </div>
                </div>
              ) : shell().kind === "browser" ? (
                <BrowserEngineSetup engine={setup.engine} stuck={setup.stuck} />
              ) : (
                <EngineInstall problem={setup.engine?.problem ?? null} onCheck={setup.refresh} />
              )}
            </Section>
          ) : null}

          {step === "account" ? (
            <Section title="Your Plural account" note="Sign in to share sessions through the Plural relay and to join your team. You can do this later.">
              <AccountCard account={setup.account} onChanged={setup.refresh} />
            </Section>
          ) : null}

          {step === "ai" ? (
            <Section title="Pick the AI" note="The agent can run on an app you already pay for, an API key, or a model on this computer. You can switch any time.">
              {setup.catalog ? <AgentPicker catalog={setup.catalog} onChanged={setup.refreshCatalog} /> : <p className="text-sm text-muted-foreground">{setup.catalogError ?? "Loading the providers…"}</p>}
            </Section>
          ) : null}

          {step === "done" ? (
            <div className="flex flex-col items-center gap-5 text-center">
              <span className="flex size-14 items-center justify-center rounded-2xl bg-success/15 text-success">
                <CheckIcon className="size-7" />
              </span>
              <div className="space-y-2">
                <h2 className="text-3xl font-semibold tracking-tight">You are set</h2>
                <p className="text-sm text-muted-foreground">{aiReady ? "Open a project folder and start the first session." : "Pick an AI in Settings before the first prompt, or start with the demo agent."}</p>
              </div>
              <Button
                size="lg"
                className="h-11 rounded-xl px-6"
                onClick={() => {
                  finish();
                  onOpenFolder();
                }}
              >
                <FolderPlusIcon /> Open a project folder
              </Button>
              <button type="button" className="text-xs text-muted-foreground hover:text-foreground" onClick={finish}>
                Later
              </button>
              <HeardFromQuestion />
            </div>
          ) : null}
        </div>
      </div>

      {step !== "welcome" && step !== "done" ? (
        <div className="flex shrink-0 items-center justify-between border-t px-6 py-3">
          <Button size="sm" variant="ghost-muted" onClick={() => go(-1)}>
            <ArrowLeftIcon /> Back
          </Button>
          <div className="flex items-center gap-2">
            {step === "account" ? (
              <Button size="sm" variant="ghost-muted" onClick={() => go(1)}>
                Skip
              </Button>
            ) : null}
            <Button size="sm" disabled={!canNext} onClick={() => go(1)}>
              Continue <ArrowRightIcon />
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function Section({ title, note, children }: { title: string; note: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-5">
      <div className="space-y-1.5">
        <h2 className="text-2xl font-semibold tracking-tight">{title}</h2>
        <p className="text-sm text-muted-foreground">{note}</p>
      </div>
      {children}
    </div>
  );
}

function EngineInstall({ problem, onCheck }: { problem: string | null; onCheck: () => Promise<void> }) {
  const [command, setCommand] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  return (
    <div className="flex flex-col gap-3 rounded-2xl border bg-card p-4">
      <p className="text-sm">{problem ? `plural answered with a problem: ${problem}` : "plural is not on this computer yet. The installer puts it in ~/.local/bin and needs no admin rights."}</p>
      {command !== null ? (
        <div className="flex items-center gap-2 rounded-xl bg-code px-3 py-2 font-mono text-2xs">
          <span className="min-w-0 flex-1 truncate">{command}</span>
          <Button size="icon-xs" variant="ghost" aria-label={copied ? t("Copied") : t("Copy")} onClick={() => void shell().copy(command).then(() => {
            setCopied(true);
            setTimeout(() => setCopied(false), 2000);
          })}>
            {copied ? <CheckIcon className="text-success" /> : <CopyIcon />}
          </Button>
        </div>
      ) : null}
      <div className="flex gap-2">
        <Button
          size="sm"
          onClick={async () => {
            const opened = await shell().installEngine();
            setCommand(opened.command);
          }}
        >
          <TerminalIcon /> Install in Terminal
        </Button>
        <Button
          size="sm"
          variant="outline"
          disabled={checking}
          onClick={async () => {
            setChecking(true);
            await onCheck();
            setChecking(false);
          }}
        >
          {checking ? <Spinner size="sm" /> : <RefreshCwIcon />} Check again
        </Button>
      </div>
    </div>
  );
}

/**
 * The engine step in a browser: Plural is not on this computer yet (or does not know the person). The page cannot
 * install anything, so it says what to run or hand to an agent, and notices on its own when it is done.
 */
function BrowserEngineSetup({ engine, stuck }: { engine: Setup["engine"]; stuck: boolean }) {
  const [how, setHow] = useState<"agent" | "self">("agent");
  const unsigned = engine?.installed === true;
  const steps = unsigned ? manualSteps().slice(1) : manualSteps();
  return (
    <div className="flex flex-col gap-4 rounded-2xl border bg-card p-4">
      <p className="text-sm font-medium">{unsigned ? t("Plural is running on this computer, but is not signed in.") : t("Plural is not running on this computer yet.")}</p>
      <div className="flex gap-1.5" role="radiogroup" aria-label={t("How to set Plural up")}>
        {(["agent", "self"] as const).map((id) => (
          <Button key={id} size="sm" variant={how === id ? "default" : "outline"} role="radio" aria-checked={how === id} onClick={() => setHow(id)}>
            {id === "agent" ? t("Let my agent do it") : t("I'll do it myself")}
          </Button>
        ))}
      </div>
      {how === "agent" ? (
        <div className="flex flex-col gap-2">
          <CopyBox text={daemonPrompt()} label="Copy the prompt" multiline />
          <p className="text-xs text-muted-foreground">{t("Paste it into Claude Code, Codex, Cursor or another agent that can run commands. It installs Plural and signs in, and tells you the two things only you can do.")}</p>
        </div>
      ) : (
        <div className="flex flex-col gap-2">
          <ol className="flex flex-col gap-3">
            {steps.map((step, position) => (
              <li key={step.command} className="flex flex-col gap-1.5">
                <span className="text-xs text-muted-foreground">{unsigned ? t(step.title) : `${position + 1}. ${t(step.title)}`}</span>
                <CopyBox text={step.command} label="Copy the command" />
              </li>
            ))}
          </ol>
          <p className="text-xs text-muted-foreground">{t("Run these in a terminal, one after another (macOS and Linux). Signing in opens your browser to approve this computer and starts Plural in the background; when your browser asks to access the local network, choose Allow.")}</p>
        </div>
      )}
      <p className="flex items-center gap-2 text-xs text-muted-foreground" role="status">
        <Spinner size="sm" tone="muted" /> {t("Waiting for Plural on this computer…")}
      </p>
      {stuck ? (
        <p role="alert" className="rounded-lg bg-warning/10 px-3 py-2 text-xs leading-relaxed text-warning-foreground">
          {t("Your browser may be waiting for you. Look near the address bar: when it asks to access the local network (devices on your network), choose Allow. Plural talks only to your own computer. Nothing happens? Reload the page.")}
        </p>
      ) : null}
      <p className="text-xs text-muted-foreground">{t("Still not found after signing in? Run `plural daemon` in a terminal and leave it open.")}</p>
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
