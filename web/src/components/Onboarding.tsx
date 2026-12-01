// First run: the account, Plural on this computer, the AI, then a room. The same steps as the desktop app,
// built from the pieces "Start a room" already uses. Each step says what it is for, and the person who only
// came to join can leave at any of them.
import { Alert, Button, Spinner } from "@heroui/react";
import { ArrowLeft, ArrowRight, Check, GoogleLogo } from "@phosphor-icons/react";
import { useState, type ReactNode } from "react";
import type { JoinLink } from "@plural/client";
import type { AccountState } from "../hooks/useAccount";
import { useAgentSetup } from "../hooks/useAgentSetup";
import { useDaemon } from "../hooks/useDaemon";
import { signIn } from "../lib/accounts";
import { saveAgent } from "../lib/agent";
import { SETUP_STEPS, type SetupStep } from "../lib/onboarding";
import { AgentLogo } from "./AgentLogo";
import { AgentSetup } from "./AgentSetup";
import { LogoMark } from "./LogoMark";
import { PersonAvatar } from "./PersonAvatar";
import { Searching, Setup, StartRoom } from "./StartRoom";
import { StartStep } from "./StartStep";

const LABELS: Record<SetupStep, string> = { welcome: "Welcome", account: "Account", computer: "Computer", agent: "AI", start: "Start" };
const SHOWCASE = ["Claude", "OpenAI", "Gemini", "OpenRouter", "Ollama"];

interface OnboardingProps {
  step: SetupStep;
  account: AccountState;
  onStep: (step: SetupStep) => void;
  /** Leaves for the page that joins or starts a room. */
  onExit: () => void;
  onOpen: (link: JoinLink, name: string) => void;
}

export function Onboarding({ step, account, onStep, onExit, onOpen }: OnboardingProps) {
  const signedIn = account.status === "in" && account.account !== null;
  // Everything after the account needs it: signed out since, the person is back at that step.
  const shown: SetupStep = step !== "welcome" && !signedIn ? "account" : step;
  const index = SETUP_STEPS.indexOf(shown);
  const go = (offset: number) => onStep(SETUP_STEPS[index + offset]!);
  const back = () => go(-1);
  // The last step starts with one press; the form with every option is a step aside.
  const [options, setOptions] = useState(false);

  return (
    <div className="relative isolate flex h-full flex-col overflow-hidden">
      <div className="pixel-grid" aria-hidden="true" />
      <nav aria-label="Setup steps" className="flex flex-none justify-center px-3 pt-4">
        <ol className="m-0 flex list-none flex-wrap items-center justify-center gap-1.5 p-0">
          {SETUP_STEPS.map((item, position) => (
            <li key={item} className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={position >= index}
                aria-current={position === index ? "step" : undefined}
                onClick={() => onStep(item)}
                className={`flex h-7 items-center gap-1.5 rounded-full border-0 px-3 text-xs font-medium enabled:cursor-pointer ${position === index ? "bg-foreground text-background" : position < index ? "bg-transparent text-foreground" : "bg-transparent text-muted"}`}
              >
                {position < index ? <Check size={12} weight="bold" aria-hidden="true" /> : null}
                {LABELS[item]}
              </button>
              {position < SETUP_STEPS.length - 1 ? <span aria-hidden="true" className="h-px w-3 bg-separator max-sm:hidden" /> : null}
            </li>
          ))}
        </ol>
      </nav>

      <main className="min-h-0 flex-1 overflow-y-auto">
        <div key={shown} className={`enter mx-auto flex min-h-full w-full flex-col justify-center gap-6 px-5 py-8 ${shown === "agent" ? "max-w-2xl" : "max-w-xl"}`}>
          {shown === "welcome" ? (
            <div className="flex flex-col items-center gap-6 text-center">
              <LogoMark size={72} className="text-foreground" />
              <div className="flex flex-col gap-3">
                <h1 className="m-0 font-display text-4xl font-medium leading-[1.08] tracking-[-0.022em] text-balance">One coding agent. Your whole team.</h1>
                <p className="m-0 mx-auto max-w-md text-[15px] leading-relaxed text-muted text-pretty">Plural runs the agent on your computer with your model. Teammates join the same session and prompt it, and you decide what it may change.</p>
              </div>
              <div className="flex gap-4">
                {SHOWCASE.map((name) => (
                  <AgentLogo key={name} label={name} size={28} />
                ))}
              </div>
              <Button size="lg" onPress={() => go(1)}>
                Set up Plural
                <ArrowRight size={16} />
              </Button>
            </div>
          ) : null}

          {shown === "account" ? <AccountStep account={account} onNext={() => go(1)} /> : null}
          {shown === "computer" ? <ComputerStep onBack={back} onNext={() => go(1)} /> : null}
          {shown === "agent" ? <AgentStep onBack={back} onNext={() => go(1)} /> : null}
          {shown === "start" && account.account !== null ? (
            options ? (
              <StartRoom account={account.account} onBack={() => setOptions(false)} onOpen={onOpen} continuing={false} />
            ) : (
              <StartStep account={account.account} onBack={back} onOptions={() => setOptions(true)} onOpen={onOpen} />
            )
          ) : null}

          <button type="button" className="pl-quiet-button self-center" onClick={onExit}>
            I have a link, just let me join
          </button>
        </div>
      </main>
    </div>
  );
}

function Step({ title, note, children, footer }: { title: string; note: string; children: ReactNode; footer: ReactNode }) {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 font-display text-3xl font-medium tracking-[-0.022em]">{title}</h1>
        <p className="m-0 text-[15px] leading-relaxed text-muted text-pretty">{note}</p>
      </div>
      {children}
      <div className="flex flex-wrap items-center justify-between gap-2">{footer}</div>
    </>
  );
}

function Back({ onPress }: { onPress: () => void }) {
  return (
    <Button variant="ghost" onPress={onPress}>
      <ArrowLeft size={15} />
      Back
    </Button>
  );
}

function AccountStep({ account, onNext }: { account: AccountState; onNext: () => void }) {
  const signedIn = account.status === "in" && account.account !== null;
  return (
    <Step
      title="Your Plural account"
      note="Sign in so this page can set up rooms on your computer and show your teams. Joining someone's room needs no account."
      footer={
        signedIn ? (
          <Button className="ml-auto" onPress={onNext}>
            Continue
            <ArrowRight size={15} />
          </Button>
        ) : null
      }
    >
      {account.loginError !== null && !signedIn ? (
        <Alert status="warning">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{account.loginError}</Alert.Description>
          </Alert.Content>
        </Alert>
      ) : null}
      {account.status === "loading" ? (
        <p role="status" className="m-0 flex items-center gap-2 text-sm text-muted">
          <Spinner size="sm" color="current" />
          Checking your sign-in…
        </p>
      ) : signedIn ? (
        <div className="frame flex items-center gap-3 p-4">
          <PersonAvatar seed={account.account!.email} />
          <span className="min-w-0 flex-1 truncate text-[15px]">{account.account!.email}</span>
          <Button size="sm" variant="ghost" onPress={() => void account.signOut()}>
            Sign out
          </Button>
        </div>
      ) : (
        <Button
          size="lg"
          fullWidth
          // The step is already saved, so Google sends the person back to it.
          onPress={() => signIn(`${window.location.origin}${window.location.pathname}`)}
        >
          <GoogleLogo size={18} weight="bold" />
          Continue with Google
        </Button>
      )}
    </Step>
  );
}

function ComputerStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const { phase, stuck } = useDaemon(true);
  return (
    <Step
      title="Plural on your computer"
      note="Rooms run on your own computer: the agent works in a folder there, and nothing runs without it."
      footer={
        <>
          <Back onPress={onBack} />
          <Button onPress={onNext} isDisabled={phase !== "ready"}>
            Continue
            <ArrowRight size={15} />
          </Button>
        </>
      }
    >
      {phase === "ready" ? (
        <div role="status" className="frame flex items-center gap-3 p-4">
          <Check size={20} weight="bold" className="flex-none text-success" aria-hidden="true" />
          <span className="text-[15px]">Installed, signed in and running.</span>
        </div>
      ) : phase === "checking" ? (
        <Searching stuck={stuck} />
      ) : (
        <Setup unlinked={phase === "unlinked"} />
      )}
    </Step>
  );
}

function AgentStep({ onBack, onNext }: { onBack: () => void; onNext: () => void }) {
  const agent = useAgentSetup(true);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  // An older program on the computer has no choice to save: rooms start with its own agent.
  const save = () => {
    if (agent.outdated) {
      onNext();
      return;
    }
    setBusy(true);
    setProblem(null);
    agent
      .commit()
      .then(saveAgent)
      .then(onNext)
      .catch((error: unknown) => {
        setProblem(error instanceof Error ? error.message : String(error));
        setBusy(false);
      });
  };
  return (
    <Step
      title="Pick the AI"
      note="The agent can run on an app you already pay for, an API key, or a model on this computer. You can switch any time."
      footer={
        <>
          <Back onPress={onBack} />
          <div className="flex gap-2">
            <Button variant="ghost" onPress={onNext}>
              Skip
            </Button>
            <Button onPress={save} isDisabled={busy || (!agent.outdated && (agent.provider === null || agent.blocker !== null))}>
              {busy ? <Spinner size="sm" color="current" /> : null}
              Continue
              <ArrowRight size={15} />
            </Button>
          </div>
        </>
      }
    >
      <AgentSetup setup={agent} />
      {problem === null ? null : (
        <Alert status="danger">
          <Alert.Indicator />
          <Alert.Content>
            <Alert.Description>{problem}</Alert.Description>
          </Alert.Content>
        </Alert>
      )}
    </Step>
  );
}
