// Sharing a session through the person's own tunnel (cloudflared or ngrok): picking the program,
// switching a running session over to it, and its state at the top of the Invite menu.
import { Description, Label, Radio, RadioGroup } from "@heroui/react";
import { CheckIcon, CopyIcon, RefreshCwIcon, ShieldAlertIcon, TimerResetIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { desktop, type TunnelKind, type TunnelStatus, type TunnelTool } from "~/platform";
import { tunnelHost, useTunnelKind, useTunnelTools } from "~/state/tunnel";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Dialog, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Spinner } from "./ui/spinner";

const ABOUT: Record<TunnelKind, string> = {
  cloudflared: "No account needed",
  ngrok: "Uses your ngrok account",
};

/** A command the person runs in a terminal, with a copy button that confirms in place. */
export function Command({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <span className="flex min-w-0 items-center gap-1 rounded-md bg-foreground/[0.05] py-0.5 ps-2 pe-0.5 ring-1 ring-foreground/10">
      <code className="min-w-0 flex-1 truncate font-mono text-2xs text-foreground/90" title={text}>
        {text}
      </code>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={copied ? t("Copied") : t("Copy the command")}
        onClick={() => {
          void desktop().copy(text);
          setCopied(true);
        }}
      >
        {copied ? <CheckIcon className="text-success" /> : <CopyIcon />}
      </Button>
    </span>
  );
}

/** One line on a tunnel program: its version and what it needs, or how to install it. */
function ToolState({ tool }: { tool: TunnelTool | undefined }) {
  if (tool === undefined) {
    return (
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Spinner size="sm" /> {t("Looking for it…")}
      </span>
    );
  }
  if (tool.problem === "missing") {
    return (
      <span className="flex min-w-0 flex-col gap-1.5">
        <span className="text-xs text-muted-foreground">{t("Not installed. Install it in a terminal, then check again.")}</span>
        <Command text={tool.install} />
      </span>
    );
  }
  return (
    <span className="flex min-w-0 flex-col gap-1.5">
      <span className="text-xs text-muted-foreground">
        {t("Version {version}", { version: tool.version ?? "?" })} · {tool.problem === "no-token" ? t("needs your ngrok token") : t(ABOUT[tool.kind])}
      </span>
      {tool.problem === "no-token" && tool.setup !== null ? (
        <>
          <span className="text-xs text-muted-foreground">{t("Copy the token from dashboard.ngrok.com, then run this once:")}</span>
          <Command text={tool.setup} />
        </>
      ) : null}
    </span>
  );
}

/** The two tunnel programs as a choice; the one picked is remembered for next time. */
export function TunnelChoice({ value, onChange, tools, onRefresh }: { value: TunnelKind; onChange: (kind: TunnelKind) => void; tools: TunnelTool[] | null; onRefresh: () => void }) {
  const needsWork = tools?.some((tool) => tool.problem !== null) ?? false;
  return (
    <div className="hero flex flex-col gap-2">
      {/* The same card and rows as Settings' Choice, so both read as one control. */}
      <RadioGroup aria-label={t("Tunnel program")} value={value} onChange={(next) => onChange(next as TunnelKind)} className="gap-0 divide-y divide-border overflow-hidden rounded-xl border bg-card">
        {(["cloudflared", "ngrok"] as const).map((kind) => {
          const tool = tools?.find((item) => item.kind === kind);
          return (
            <Radio key={kind} value={kind} className="!mt-0 flex cursor-pointer flex-col gap-1 px-4 py-3 transition-colors duration-150 hover:bg-foreground/[0.025] data-[selected=true]:bg-primary/[0.05]">
              <Radio.Content className="flex w-full items-center gap-3">
                <Radio.Control>
                  <Radio.Indicator />
                </Radio.Control>
                <Label className="font-mono text-sm font-medium">{kind}</Label>
              </Radio.Content>
              <Description className="ps-7">
                <ToolState tool={tool} />
              </Description>
            </Radio>
          );
        })}
      </RadioGroup>
      {needsWork ? (
        <Button size="xs" variant="ghost" className="self-start text-muted-foreground" onClick={onRefresh}>
          <RefreshCwIcon /> {t("Check again")}
        </Button>
      ) : null}
    </div>
  );
}

/** The two things everyone sharing through a tunnel should know. */
export function TunnelWarnings({ className }: { className?: string }) {
  return (
    <ul className={cn("flex flex-col gap-1.5 text-xs text-muted-foreground", className)}>
      <li className="flex gap-2">
        <ShieldAlertIcon className="mt-px size-3.5 shrink-0 text-warning" />
        <span>{t("Anyone with a link can ask to join. Nobody gets in until you let them.")}</span>
      </li>
      <li className="flex gap-2">
        <TimerResetIcon className="mt-px size-3.5 shrink-0" />
        <span>{t("Free addresses change every time the session starts. Links sent before stop working.")}</span>
      </li>
    </ul>
  );
}

/** Moves a running session to a tunnel. It has to start again, so this says what that means. */
export function TunnelDialog({ open, onOpenChange, switching, onSwitch }: { open: boolean; onOpenChange: (open: boolean) => void; switching: boolean; onSwitch: (kind: TunnelKind) => Promise<string | null> }) {
  const [kind, setKind] = useTunnelKind();
  const { tools, refresh } = useTunnelTools();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (open) {
      refresh();
      setFailed(null);
    }
  }, [open, refresh]);
  const tool = tools?.find((item) => item.kind === kind);
  const ready = tool !== undefined && tool.problem === null;
  const go = async () => {
    setBusy(true);
    setFailed(null);
    const error = await onSwitch(kind);
    setBusy(false);
    if (error === null) onOpenChange(false);
    else setFailed(error);
  };
  return (
    <Dialog open={open} onOpenChange={(next) => (busy ? undefined : onOpenChange(next))}>
      <DialogPopup className="max-w-md">
        <DialogHeader>
          <DialogTitle>{switching ? t("Share through your own tunnel") : t("Open the tunnel again")}</DialogTitle>
          <DialogDescription>{t("cloudflared or ngrok gives this computer a public address, and invite links carry it. The Plural relay is not used.")}</DialogDescription>
        </DialogHeader>
        <DialogPanel className="flex flex-col gap-4">
          <TunnelChoice value={kind} onChange={setKind} tools={tools} onRefresh={refresh} />
          <TunnelWarnings />
          <p className="rounded-lg bg-foreground/[0.04] px-3 py-2 text-xs text-muted-foreground">
            {t("The session starts again to open the tunnel. The conversation stays. People in it lose the connection and need a new link from you.")}
          </p>
          {failed !== null ? (
            <div role="alert" className="flex flex-col gap-1 rounded-lg bg-destructive/8 px-3 py-2 dark:bg-destructive/16">
              <p className="text-xs font-medium text-destructive-foreground">{t("{tool} did not open a tunnel", { tool: kind })}</p>
              <pre className="max-h-28 overflow-auto font-mono text-2xs whitespace-pre-wrap text-destructive-foreground/90">{failed}</pre>
            </div>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("Cancel")}
          </Button>
          <Button disabled={!ready || busy} onClick={() => void go()}>
            {busy ? <Spinner size="sm" /> : null}
            {busy ? t("Opening the tunnel…") : failed !== null ? t("Try again") : t("Start again with {tool}", { tool: kind })}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

/** The top of the Invite menu for a session shared through a tunnel. */
export function TunnelState({ status, seen }: { status: TunnelStatus; seen: boolean }) {
  const changed = status.state === "live" && status.previous !== null && !seen;
  const badge =
    status.state === "starting" ? (
      <Badge variant="info" className="gap-1">
        <Spinner size="sm" className="size-3" /> {t("Opening")}
      </Badge>
    ) : status.state === "closed" ? (
      <Badge variant="error">{t("Tunnel closed")}</Badge>
    ) : changed ? (
      <Badge variant="warning">{t("New address")}</Badge>
    ) : (
      <Badge variant="success" className="gap-1">
        <span className="size-1.5 rounded-full bg-success" aria-hidden /> {t("Live")}
      </Badge>
    );
  return (
    <div className="flex flex-col gap-2 px-2 pt-1.5 pb-2" role="status" aria-live="polite">
      <div className="flex min-w-0 items-center gap-2">
        {badge}
        <span className="truncate text-xs text-muted-foreground">{t("Through {tool}", { tool: status.kind })}</span>
      </div>
      {status.url !== null && status.state !== "starting" ? (
        <code className={cn("block truncate font-mono text-xs", status.state === "closed" ? "text-muted-foreground line-through" : "text-foreground")} title={tunnelHost(status.url)}>
          {tunnelHost(status.url)}
        </code>
      ) : null}
      {status.state === "live" && !changed ? (
        <TunnelWarnings />
      ) : (
      <p className="text-xs leading-relaxed text-muted-foreground">
        {status.state === "starting"
          ? t("Waiting for {tool} to give an address. Invites work once it is live.", { tool: status.kind })
          : status.state === "closed"
            ? t("Links through it no longer work and nobody new can join. Opening it again gives a new address.")
            : changed
              ? t("The address changed when the session started again. Links you sent before no longer work, so send new ones.")
              : null}
      </p>
      )}
      {status.state === "closed" && status.error ? (
        <pre className="max-h-16 overflow-auto rounded-md bg-destructive/8 px-2 py-1.5 font-mono text-2xs whitespace-pre-wrap text-destructive-foreground dark:bg-destructive/16">{status.error}</pre>
      ) : null}
    </div>
  );
}
