// Getting the engine onto this computer: from the desktop app, which opens the installer, and from a browser,
// which can only say what to run and wait for it.
import { CheckIcon, CopyIcon, RefreshCwIcon, TerminalIcon } from "lucide-react";
import { useState } from "react";
import { t } from "~/i18n";
import { daemonPrompt, manualSteps } from "~/lib/install";
import { shell } from "~/platform";
import type { Setup } from "~/state/setup";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { CopyBox } from "./CopyBox";

export function EngineInstall({ problem, onCheck }: { problem: string | null; onCheck: () => Promise<void> }) {
  const [command, setCommand] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [checking, setChecking] = useState(false);
  return (
    <div className="flex flex-col gap-3 rounded-2xl border bg-card p-4">
      <p className="text-sm">{problem ? t("The engine answered with a problem: {problem}", { problem }) : t("The engine is not on this computer yet. The installer needs no admin rights.")}</p>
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
          <TerminalIcon /> {t("Install in Terminal")}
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
          {checking ? <Spinner size="sm" /> : <RefreshCwIcon />} {t("Check again")}
        </Button>
      </div>
    </div>
  );
}

/**
 * The engine step in a browser: Plural is not on this computer yet (or does not know the person). The page cannot
 * install anything, so it says what to run or hand to an agent, and notices on its own when it is done.
 */
export function BrowserEngineSetup({ engine, stuck }: { engine: Setup["engine"]; stuck: boolean }) {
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
