// Teams in one place: start one or join one with a code when this computer is in none, and when it
// is in one, see who is in it, make an invite code, switch to another team or leave. When the relay
// has dropped this computer from its team, the window says so first and offers the way out.
import { Alert, Chip, CloseButton, Description, FieldError, InputGroup, Label, Radio, RadioGroup, Switch, Tabs, TextField, type Key } from "@heroui/react";
import { ArrowRightIcon, CheckIcon, CircleStopIcon, ServerIcon, ClipboardIcon, CopyIcon, GlobeIcon, LogOutIcon, PlusIcon, RefreshCwIcon, TicketIcon, Trash2Icon, UsersRoundIcon, XIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { desktop, reason, type HostedTeam, type TeamFailure, type TeamInfo, type TeamMember, type TunnelKind, type TunnelTool } from "~/platform";
import { Avatar, orbFor } from "./chat/Timeline";
import { AccountCard } from "./setup/AccountCard";
import { Button } from "./ui/button";
import { Dialog, DialogAction, DialogDescription, DialogFooter, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "./ui/dialog";
import { Spinner } from "./ui/spinner";

const DEFAULT_RELAY = "wss://relay.plrl.host";
const MEMBER_NAME = /^[A-Za-z0-9][A-Za-z0-9_.-]{0,31}$/;
const CODE_BODY = /^[2-9a-hjkmnp-z]{10}$/;

export function TeamMark({ name, className }: { name: string; className?: string }) {
  return (
    <span className={cn("inline-flex size-5 shrink-0 items-center justify-center rounded-md text-3xs font-bold text-black/80 shadow-[inset_0_1px_1px_rgb(255_255_255/45%)]", className)} style={orbFor(`team:${name}`)} aria-hidden>
      {name.trim().slice(0, 1).toUpperCase()}
    </span>
  );
}

/** A name the engine accepts, made from the computer's user name. */
function memberName(raw: string): string {
  return raw.replace(/[^A-Za-z0-9_.-]/g, "").replace(/^[^A-Za-z0-9]+/, "").slice(0, 32);
}

function nameProblem(name: string): string | null {
  if (name === "") return t("Pick the name teammates see.");
  return MEMBER_NAME.test(name) ? null : t("Use letters, digits, dots, dashes or underscores, and start with a letter or digit.");
}

interface ReadCode {
  code: string;
  relay: string | null;
}

/** An invite code from what was pasted: the code alone, or the whole "plural team join" line. */
function readCode(text: string): ReadCode | { error: string } | null {
  const trimmed = text.trim();
  if (trimmed === "") return null;
  const relay = /--relay[=\s]+(\S+)/.exec(trimmed)?.[1] ?? null;
  if (relay !== null && !/^wss?:\/\/[^\s/]+\/?$/.test(relay)) return { error: t("The relay in that line is not a wss:// address.") };
  const found = /\btm[-\s]?[a-z0-9]{5}[-\s]?[a-z0-9]{5}\b/i.exec(trimmed)?.[0] ?? trimmed.replace(/^plural(-host)?\s+team\s+join\s+/, "").split(/\s+/)[0]!;
  const body = found.toLowerCase().replace(/[^a-z0-9]/g, "").replace(/^tm/, "");
  if (!CODE_BODY.test(body)) return { error: t("Invite codes look like tm-ab3de-fg5hk.") };
  return { code: `tm-${body.slice(0, 5)}-${body.slice(5)}`, relay: relay === null || relay.replace(/\/$/, "") === DEFAULT_RELAY ? null : relay.replace(/\/$/, "") };
}

/** Addresses of tunnels that last only while their owner's computer runs them (as in plural-host). */
const TUNNEL_HOSTS = [".trycloudflare.com", ".ngrok-free.app", ".ngrok-free.dev", ".ngrok.app", ".ngrok.dev", ".ngrok.io", ".loca.lt"];

function onTunnel(relay: string): boolean {
  const host = relayHost(relay).split(":")[0]!.toLowerCase();
  return TUNNEL_HOSTS.some((suffix) => host.endsWith(suffix));
}

function relayHost(relay: string | null): string {
  return (relay ?? DEFAULT_RELAY).replace(/^wss?:\/\//, "").replace(/\/$/, "");
}

/** What to tell the person when the engine says no, in their words. */
function problemText(failure: TeamFailure): string {
  switch (failure.problem) {
    case "signin":
      return t("This relay asks you to sign in to your Plural account first.");
    case "bad-code":
      return t("That code does not open a team. Ask for a fresh one.");
    case "name-taken":
      return t("Someone in this team already goes by that name, or this computer is already in it.");
    case "full":
      return t("This team is full. Ask the owner to make room.");
    case "unreachable":
      return t("Could not reach the relay. Check your connection and try again.");
    case "bad-name":
      return t("Use letters, digits, dots, dashes or underscores, and start with a letter or digit.");
    case "owner":
      return t("Only the team owner can do that.");
    case "no-team":
      return t("This computer is not in a team any more.");
    case "not-member":
      return t("The relay no longer lists you in this team. The owner may have removed you, or the relay was reset.");
    case "expired":
      return t("Your pass for this team has expired. Ask the owner for a new invite code.");
    case "tunnel-closed":
      return t("The tunnel this team ran on is closed, and the team ended with it.");
    default:
      return failure.message;
  }
}

/** One message in the window: what happened, and the next step beside it when there is one. */
function Notice({ status, title, children, action, live = "polite" }: { status: "success" | "warning" | "danger"; title?: string; children?: React.ReactNode; action?: React.ReactNode; live?: "polite" | "assertive" }) {
  return (
    <div className="join-chip flex flex-col gap-2">
      <Alert status={status} role={live === "assertive" ? "alert" : "status"} className="hero">
        <Alert.Indicator />
        <Alert.Content className="min-w-0">
          {title ? <Alert.Title>{title}</Alert.Title> : null}
          {children ? <Alert.Description className="text-pretty">{children}</Alert.Description> : null}
        </Alert.Content>
      </Alert>
      {action ? <div className="flex flex-wrap gap-2">{action}</div> : null}
    </div>
  );
}

function Problem({ failure, onSignedIn }: { failure: TeamFailure; onSignedIn: () => void }) {
  if (failure.problem === "signin") {
    return (
      <div className="join-preview flex flex-col gap-3 rounded-xl bg-muted/72 p-3 ring-1 ring-border">
        <p className="text-xs leading-relaxed text-foreground">{problemText(failure)}</p>
        <AccountCard
          account={null}
          onChanged={async () => {
            const { account } = await desktop().engine();
            if (account.linked) onSignedIn();
          }}
        />
      </div>
    );
  }
  return (
    <Notice status="danger" live="assertive">
      {problemText(failure)}
    </Notice>
  );
}

/** A primary action that keeps its label while it works: a spinner takes the icon's place. */
function BusyIcon({ busy, icon }: { busy: boolean; icon: React.ReactNode }) {
  return busy ? <Spinner size="sm" /> : <>{icon}</>;
}

/** What the engine says while a hosted team starts, in the person's words. */
function hostStep(step: string): string {
  if (/relay/.test(step)) return t("Starting the team's relay…");
  if (/opening/.test(step)) return t("Opening the tunnel…");
  if (/waiting/.test(step)) return t("Waiting for the tunnel to answer…");
  if (/creating/.test(step)) return t("Creating the team…");
  return step;
}

const TUNNEL_INSTALL = "brew install cloudflared";

/** "No server?": the team's relay on this computer, reachable through a tunnel. */
function HostHere({ on, onToggle, kind, onKind, tools, disabled }: { on: boolean; onToggle: (on: boolean) => void; kind: TunnelKind; onKind: (kind: TunnelKind) => void; tools: TunnelTool[] | null; disabled: boolean }) {
  const none = tools !== null && tools.every((tool) => tool.path === null);
  const note = (tool: TunnelTool): string => (tool.path === null ? t("Not installed") : !tool.ready ? t("Needs “ngrok config add-authtoken” once") : tool.kind === "cloudflared" ? t("Installed · no account needed") : t("Installed"));
  return (
    <div className="flex flex-col gap-3">
      <Switch className="flex-row items-start gap-3" isSelected={on} onChange={onToggle} isDisabled={disabled}>
        <Switch.Content className="flex items-start gap-3">
          <Switch.Control className="mt-0.5 shrink-0">
            <Switch.Thumb />
          </Switch.Control>
          <Label className="text-pretty">{t("No server? Host the team on this computer through a tunnel")}</Label>
        </Switch.Content>
      </Switch>
      {on ? (
        <div className="join-preview flex flex-col gap-3 rounded-xl bg-foreground/[0.03] p-3 ring-1 ring-border">
          {tools === null ? (
            <div className="flex items-center gap-2 text-2xs text-muted-foreground" role="status">
              <Spinner size="xs" /> {t("Looking for cloudflared and ngrok…")}
            </div>
          ) : none ? (
            <div className="flex flex-col gap-2" role="status">
              <p className="text-xs text-foreground">{t("This computer has no tunnel program yet. Install cloudflared, it needs no account:")}</p>
              <div className="flex min-w-0 items-center gap-2 rounded-lg bg-background px-2 py-1 ring-1 ring-border">
                <code className="min-w-0 flex-1 truncate font-mono text-xs text-foreground">{TUNNEL_INSTALL}</code>
                <CopyButton text={TUNNEL_INSTALL} label={t("Copy the install command")} />
              </div>
              <p className="text-2xs text-muted-foreground">{t("Run it in a terminal, then turn this on again.")}</p>
            </div>
          ) : (
            <RadioGroup value={kind} onChange={(value: string) => onKind(value as TunnelKind)} isDisabled={disabled} className="flex flex-col gap-1">
              <Label className="text-xs font-medium text-foreground">{t("Tunnel")}</Label>
              {tools.map((tool) => (
                <Radio key={tool.kind} value={tool.kind} isDisabled={!tool.ready} className="w-full data-[disabled=true]:opacity-100">
                  <Radio.Content className="flex w-full items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-foreground/[0.04] data-[selected=true]:bg-foreground/[0.05]">
                    {/* HeroUI fills an empty radio with the field colour, near black on this card in dark mode. */}
                    <Radio.Control className={cn("shrink-0 [.radio:not([data-selected])_&]:border-muted-foreground/60 [.radio:not([data-selected])_&]:bg-transparent", !tool.ready && "opacity-50")}>
                      <Radio.Indicator />
                    </Radio.Control>
                    <span className="flex min-w-0 flex-col">
                      <span className={cn("font-mono text-xs", tool.ready ? "text-foreground" : "text-muted-foreground")}>{tool.kind}</span>
                      <span className="text-2xs text-muted-foreground">{note(tool)}</span>
                    </span>
                  </Radio.Content>
                </Radio>
              ))}
            </RadioGroup>
          )}
          <ul className="flex list-disc flex-col gap-1 ps-4 text-2xs leading-relaxed text-muted-foreground marker:text-muted-foreground">
            <li>{t("The team lives while Plural stays open here. Quitting Plural, or stopping the team, disbands it for everyone.")}</li>
            <li>{t("A free tunnel gets a new address each time, so after a restart everyone joins again with a new code.")}</li>
            <li>{t("While it is down, nobody can join the team or see its sessions.")}</li>
          </ul>
        </div>
      ) : null}
    </div>
  );
}

type Done = { kind: "created"; team: string; code: string; relay: string } | { kind: "joined"; team: string } | { kind: "left"; team: string; how: Gone };
type Mode = "join" | "create";
/** How a team went: left, forgotten here after the relay dropped it, or disbanded by stopping its host. */
type Gone = "left" | "removed" | "ended";

/** No team yet (or another one): join with a code, or start a team. */
function Start({ open, teams, done, onDone, onCancel, adding }: { open: boolean; teams: TeamInfo[]; done: Done | null; onDone: (done: Done) => void; onCancel: () => void; adding: boolean }) {
  const [mode, setMode] = useState<Mode>("join");
  const [text, setText] = useState("");
  const [fromClipboard, setFromClipboard] = useState(false);
  const [teamName, setTeamName] = useState("");
  const [who, setWho] = useState("");
  const [touched, setTouched] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<TeamFailure | null>(null);
  const [host, setHost] = useState(false);
  const [kind, setKind] = useState<TunnelKind>("cloudflared");
  const [tools, setTools] = useState<TunnelTool[] | null>(null);
  const [step, setStep] = useState<string | null>(null);
  const codeField = useRef<HTMLInputElement>(null);
  const problemRef = useRef<HTMLDivElement>(null);
  // An answer below the fold is brought into view, so a small window still shows what went wrong.
  useEffect(() => {
    if (failure !== null) problemRef.current?.scrollIntoView({ block: "nearest", behavior: "smooth" });
  }, [failure]);

  useEffect(() => desktop().onTeamHost((event) => event.step && setStep(hostStep(event.step))), []);
  const toggleHost = (next: boolean) => {
    setHost(next);
    setFailure(null);
    if (!next) return;
    setTools(null);
    void desktop()
      .tunnelTools()
      .then((found) => {
        setTools(found);
        const usable = found.find((tool) => tool.ready);
        if (usable && !found.find((tool) => tool.kind === kind)?.ready) setKind(usable.kind);
      })
      .catch(() => setTools([]));
  };

  useEffect(() => {
    if (!open) return;
    setText("");
    setTeamName("");
    setTouched({});
    setFailure(null);
    setFromClipboard(false);
    void desktop()
      .whoami()
      .then((me) => setWho((current) => current || memberName(me.name)))
      .catch(() => undefined);
    void desktop()
      .paste()
      .then((clip) => {
        const read = readCode(clip.slice(0, 300));
        if (read !== null && "code" in read) {
          setText(clip.trim());
          setFromClipboard(true);
          setMode("join");
        }
      })
      .catch(() => undefined);
  }, [open]);

  const read = readCode(text);
  const codeError = read === null ? t("Paste the invite code a teammate sent.") : "error" in read ? read.error : null;
  const whoError = nameProblem(who);
  const teamError = teamName.trim() === "" ? t("Give the team a name.") : teamName.trim().length > 60 ? t("Keep it to 60 characters.") : null;
  const hostReady = !host || (tools?.some((tool) => tool.kind === kind && tool.ready) ?? false);
  const ready = mode === "join" ? codeError === null && whoError === null : teamError === null && whoError === null && hostReady;

  const submit = async () => {
    setTouched({ code: true, team: true, who: true });
    if (!ready || busy) return;
    setBusy(true);
    setFailure(null);
    try {
      if (mode === "join" && read !== null && "code" in read) {
        const result = await desktop().teamJoin(read.code, who, read.relay);
        if (!result.ok) return setFailure(result);
        const name = /joined (.+?) as /.exec(result.message)?.[1] ?? "";
        onDone({ kind: "joined", team: name });
      } else if (host) {
        setStep(null);
        const result = await desktop().hostTeam(teamName.trim(), who, kind);
        if (!result.ok) return setFailure({ ok: false, problem: "other", message: result.message });
        onDone({ kind: "created", team: result.team, code: result.code, relay: result.relay });
      } else {
        const result = await desktop().teamCreate(teamName.trim(), who);
        if (!result.ok) return setFailure(result);
        onDone({ kind: "created", team: result.team, code: result.code, relay: result.relay });
      }
    } catch (error) {
      setFailure({ ok: false, problem: "other", message: reason(error) });
    } finally {
      setBusy(false);
      setStep(null);
    }
  };

  const others = teams.filter((team) => !team.current);
  const nameFailure = failure?.problem === "name-taken" || failure?.problem === "bad-name";
  const nameField = (
    <TextField value={who} onChange={(value) => { setWho(value); setTouched((current) => ({ ...current, who: true })); setFailure(null); }} isInvalid={Boolean(touched.who && whoError) || nameFailure} isDisabled={busy} maxLength={32}>
      <Label>{t("Your name in the team")}</Label>
      <InputGroup>
        <InputGroup.Prefix>
          <Avatar name={who || "?"} className="size-5" />
        </InputGroup.Prefix>
        <InputGroup.Input spellCheck={false} autoComplete="off" placeholder={t("How teammates see you")} />
      </InputGroup>
      {touched.who && whoError ? <FieldError>{whoError}</FieldError> : nameFailure && failure !== null ? <FieldError>{problemText(failure)}</FieldError> : <Description>{t("Letters, digits, dots, dashes or underscores.")}</Description>}
    </TextField>
  );
  const codeShown = touched.code && codeError !== null;
  // The engine's answer goes on the field it is about; anything else shows below the form.
  const codeFailure = mode === "join" && failure?.problem === "bad-code";
  const formFailure = failure !== null && !codeFailure && !nameFailure ? failure : null;
  return (
    <>
      <DialogHeader>
        <DialogTitle>{adding ? t("Join or create a team") : t("Work with a team")}</DialogTitle>
        <DialogDescription>{t("Teammates see each other's sessions, join them, and let their agents ask each other for help.")}</DialogDescription>
      </DialogHeader>
      <DialogPanel className="flex flex-col gap-4">
        {done?.kind === "left" && failure === null && !busy && Object.keys(touched).length === 0 ? (
          <Notice status="success">{done.how === "removed" ? t("{team} is removed from this computer.", { team: done.team }) : done.how === "ended" ? t("{team} is disbanded and its tunnel is closed.", { team: done.team }) : t("You left {team}.", { team: done.team })}</Notice>
        ) : null}
        <form
          className="hero flex flex-col gap-4"
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            void submit();
          }}
        >
          <Tabs
            selectedKey={mode}
            onSelectionChange={(key: Key) => {
              setMode(String(key) as Mode);
              setFailure(null);
              setTouched({});
            }}
            className="w-full"
          >
            <Tabs.ListContainer>
              <Tabs.List aria-label={t("Join or create a team")} className="w-full">
                <Tabs.Tab id="join" className="flex-1 gap-1.5 whitespace-nowrap">
                  <TicketIcon className="size-3.5" aria-hidden />
                  {t("Join with a code")}
                  <Tabs.Indicator />
                </Tabs.Tab>
                <Tabs.Tab id="create" className="flex-1 gap-1.5 whitespace-nowrap">
                  <PlusIcon className="size-3.5" aria-hidden />
                  {t("Create a team")}
                  <Tabs.Indicator />
                </Tabs.Tab>
              </Tabs.List>
            </Tabs.ListContainer>
            <Tabs.Panel id="join" className="flex flex-col gap-4 px-0 pt-4">
              <TextField
                value={text}
                onChange={(value) => {
                  setText(value);
                  setFromClipboard(false);
                  setFailure(null);
                }}
                onBlur={() => setTouched((current) => ({ ...current, code: text.trim() !== "" || current.code === true }))}
                isInvalid={codeShown || codeFailure}
                isDisabled={busy}
              >
                <div className="flex min-w-0 items-baseline justify-between gap-2">
                  <Label>{t("Invite code")}</Label>
                  {fromClipboard ? (
                    <span className="join-chip inline-flex min-w-0 items-center gap-1 truncate text-2xs text-muted-foreground">
                      <ClipboardIcon className="size-3 shrink-0" aria-hidden /> {t("From your clipboard")}
                    </span>
                  ) : null}
                </div>
                <InputGroup>
                  <InputGroup.Prefix>
                    <TicketIcon className="size-4 text-muted-foreground" aria-hidden />
                  </InputGroup.Prefix>
                  <InputGroup.Input ref={codeField} autoFocus spellCheck={false} autoComplete="off" placeholder="tm-ab3de-fg5hk" className="font-mono tracking-wide" />
                  {text ? (
                    <InputGroup.Suffix>
                      <CloseButton
                        aria-label={t("Clear")}
                        onPress={() => {
                          setText("");
                          setFromClipboard(false);
                          codeField.current?.focus();
                        }}
                      />
                    </InputGroup.Suffix>
                  ) : null}
                </InputGroup>
                {codeShown ? (
                  <FieldError>{codeError}</FieldError>
                ) : codeFailure && failure !== null ? (
                  <FieldError>{problemText(failure)}</FieldError>
                ) : read !== null && "code" in read ? (
                  <Description className="join-chip flex min-w-0 items-center gap-1.5">
                    <CheckIcon className="size-3 shrink-0 text-success" aria-hidden />
                    <span className="shrink-0 font-mono text-foreground">{read.code}</span>
                    <span aria-hidden>·</span>
                    <GlobeIcon className="size-3 shrink-0" aria-hidden />
                    <span className="truncate">{t("Through {host}", { host: relayHost(read.relay) })}</span>
                  </Description>
                ) : (
                  <Description>{t("Paste the code, or the whole “plural team join” line a teammate sent.")}</Description>
                )}
              </TextField>
              {nameField}
            </Tabs.Panel>
            <Tabs.Panel id="create" className="flex flex-col gap-4 px-0 pt-4">
              <TextField
                value={teamName}
                onChange={(value) => {
                  setTeamName(value);
                  setFailure(null);
                }}
                onBlur={() => setTouched((current) => ({ ...current, team: teamName !== "" || current.team === true }))}
                isInvalid={Boolean(touched.team && teamError)}
                isDisabled={busy}
                maxLength={60}
              >
                <Label>{t("Team name")}</Label>
                <InputGroup>
                  <InputGroup.Prefix>
                    <TeamMark name={teamName || "?"} className={cn("transition-opacity", teamName.trim() === "" && "opacity-40")} />
                  </InputGroup.Prefix>
                  <InputGroup.Input autoFocus autoComplete="off" placeholder={t("For example, Payments squad")} />
                </InputGroup>
                {touched.team && teamError ? <FieldError>{teamError}</FieldError> : <Description>{t("Everyone in the team sees this name.")}</Description>}
              </TextField>
              {nameField}
              <HostHere on={host} onToggle={toggleHost} kind={kind} onKind={setKind} tools={tools} disabled={busy} />
            </Tabs.Panel>
          </Tabs>
          <button type="submit" hidden aria-hidden tabIndex={-1} />
        </form>

        {busy && mode === "create" && host ? (
          <p role="status" className="join-chip flex items-center gap-2 text-xs text-muted-foreground">
            <Spinner size="xs" /> {step ?? t("Starting the team's relay…")}
          </p>
        ) : null}
        {formFailure !== null ? (
          <div ref={problemRef}>
            <Problem failure={formFailure} onSignedIn={() => setFailure(null)} />
          </div>
        ) : null}

        {!adding && others.length > 0 ? <OtherTeams teams={others} title={t("Or go back to one of your teams")} onSwitched={() => onDone({ kind: "joined", team: "" })} /> : null}
      </DialogPanel>
      <DialogFooter>
        <Button variant="ghost" onClick={onCancel} disabled={busy}>
          {adding ? t("Back") : t("Cancel")}
        </Button>
        <DialogAction aria-busy={busy || undefined} disabled={busy} onClick={() => void submit()} className="group min-w-32">
          {mode === "join" ? t("Join team") : t("Create team")}
          <BusyIcon busy={busy} icon={<ArrowRightIcon className="transition-transform duration-200 ease-[cubic-bezier(0.16,1,0.3,1)] group-hover:translate-x-0.5" />} />
        </DialogAction>
      </DialogFooter>
    </>
  );
}

function OtherTeams({ teams, title, onSwitched }: { teams: TeamInfo[]; title: string; onSwitched: () => void }) {
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  return (
    <section className="flex flex-col gap-1" aria-label={title}>
      <h3 className="text-xs font-medium text-muted-foreground">{title}</h3>
      <ul className="flex flex-col">
        {teams.map((team) => (
          <li key={team.id} className="flex min-w-0 items-center gap-2.5 rounded-lg px-2 py-1.5 transition-colors hover:bg-accent">
            <TeamMark name={team.name} />
            <span className="min-w-0 flex-1 truncate text-sm" title={team.name}>
              {team.name} <span className="text-2xs text-muted-foreground">{t("as {name}", { name: team.as })}</span>
            </span>
            <Button
              size="xs"
              variant="outline"
              aria-busy={busy === team.id || undefined}
              aria-label={t("Switch to {team}", { team: team.name })}
              disabled={busy !== null}
              onClick={async () => {
                setBusy(team.id);
                setError(null);
                const result = await desktop().useTeam(team.id);
                setBusy(null);
                if (result.ok) onSwitched();
                else setError(result.message);
              }}
            >
              {busy === team.id ? <Spinner size="xs" /> : null}
              {t("Switch")}
            </Button>
          </li>
        ))}
      </ul>
      {error ? <Notice status="danger" live="assertive">{error}</Notice> : null}
    </section>
  );
}

function CopyButton({ text, label, autoFocus }: { text: string; label: string; autoFocus?: boolean }) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return;
    const timer = setTimeout(() => setCopied(false), 1600);
    return () => clearTimeout(timer);
  }, [copied]);
  return (
    <Button
      size="xs"
      variant="ghost"
      aria-label={label}
      autoFocus={autoFocus}
      className="shrink-0"
      onClick={() => {
        void desktop().copy(text);
        setCopied(true);
      }}
    >
      {copied ? <CheckIcon className="text-success" /> : <CopyIcon />}
      <span aria-live="polite">{copied ? t("Copied") : t("Copy")}</span>
    </Button>
  );
}

type Invite = { code: string; command: string; permanent: boolean };

function InviteCard({ invite, focus }: { invite: Invite; focus: boolean }) {
  return (
    <div className="join-preview flex flex-col gap-2 rounded-xl bg-muted/72 p-3 ring-1 ring-border">
      <div className="flex min-w-0 items-center gap-2">
        <code className="min-w-0 flex-1 truncate font-mono text-base font-semibold tracking-[0.08em] text-foreground select-all">{invite.code}</code>
        <CopyButton text={invite.code} label={t("Copy the invite code")} autoFocus={focus} />
      </div>
      <p className="text-2xs leading-relaxed text-muted-foreground">
        {invite.permanent ? t("Reusable and does not expire. Anyone with it can join, so send it only to your team.") : t("Anyone with it can join, so send it only to your team.")}
      </p>
      <div className="flex min-w-0 items-center gap-2 rounded-lg bg-background px-2 py-1 ring-1 ring-border">
        <code className="min-w-0 flex-1 truncate font-mono text-3xs text-muted-foreground" title={invite.command}>
          {invite.command}
        </code>
        <CopyButton text={invite.command} label={t("Copy the terminal line")} />
      </div>
    </div>
  );
}

function MemberRow({ member, me }: { member: TeamMember; me: boolean }) {
  return (
    <li className="flex min-w-0 items-center gap-2.5 px-2 py-1.5">
      <Avatar name={member.name} className="size-6" />
      <span className="min-w-0 flex-1 truncate text-sm text-foreground" title={member.name}>
        {member.name}
        {me ? <span className="ms-1.5 text-2xs text-muted-foreground">{t("(you)")}</span> : null}
      </span>
      {member.role === "owner" ? (
        <Chip size="sm" variant="soft" color="accent" className="hero shrink-0">
          <Chip.Label>{t("Owner")}</Chip.Label>
        </Chip>
      ) : null}
    </li>
  );
}

function MembersSkeleton() {
  return (
    <ul className="flex flex-col" aria-busy aria-label={t("Loading members")}>
      {[0.7, 0.5].map((width, index) => (
        <li key={index} className="flex items-center gap-2.5 px-2 py-1.5">
          <span className="size-6 shrink-0 animate-pulse rounded-full bg-muted" />
          <span className="h-2.5 animate-pulse rounded-full bg-muted" style={{ width: `${width * 10}rem` }} />
        </li>
      ))}
    </ul>
  );
}

function SectionTitle({ icon: Icon, children, count, action }: { icon: typeof TicketIcon; children: React.ReactNode; count?: number; action?: React.ReactNode }) {
  return (
    <div className="flex min-h-6 items-center gap-2">
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <h3 className="min-w-0 flex-1 truncate text-xs font-medium text-foreground">
        {children}
        {count !== undefined ? <span className="ms-1.5 font-normal text-muted-foreground tabular-nums">{count}</span> : null}
      </h3>
      {action}
    </div>
  );
}

/** In a team: who is in it, an invite code, the other teams, and the way out. */
function InTeam({ team, teams, done, onChanged, onLeft, onAdd, onClose }: { team: TeamInfo; teams: TeamInfo[]; done: Done | null; onChanged: () => void; onLeft: (how: Gone) => void; onAdd: () => void; onClose: () => void }) {
  const [members, setMembers] = useState<TeamMember[] | TeamFailure | null>(null);
  const [invite, setInvite] = useState<Invite | TeamFailure | "busy" | null>(done?.kind === "created" ? { code: done.code, command: `plural team join ${done.code}${done.relay && done.relay !== DEFAULT_RELAY ? ` --relay ${done.relay}` : ""}`, permanent: true } : null);
  const [madeHere, setMadeHere] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [removeFailure, setRemoveFailure] = useState<TeamFailure | null>(null);
  const [hosted, setHosted] = useState<HostedTeam | null>(null);
  const [stopping, setStopping] = useState(false);
  useEffect(() => {
    const read = () => void desktop().hostedTeam().then(setHosted).catch(() => setHosted(null));
    read();
    return desktop().onTeamHost((event) => event.changed && read());
  }, []);

  const loadMembers = useCallback(() => {
    setMembers(null);
    void desktop()
      .teamMembers()
      .then((result) => setMembers(result.ok ? result.members : result))
      .catch((error: unknown) => setMembers({ ok: false, problem: "other", message: reason(error) }));
  }, []);
  useEffect(loadMembers, [loadMembers, team.id]);

  const makeInvite = async () => {
    setInvite("busy");
    try {
      const result = await desktop().teamInvite();
      setInvite(result.ok ? { code: result.code, command: result.command, permanent: result.permanent } : result);
      setMadeHere(result.ok);
    } catch (error) {
      setInvite({ ok: false, problem: "other", message: reason(error) });
    }
  };

  /** The relay no longer counts this computer in the team: leaving only forgets it here. */
  const removeHere = async () => {
    setRemoving(true);
    setRemoveFailure(null);
    try {
      const result = await desktop().teamLeave();
      if (!result.ok) return setRemoveFailure(result);
      onLeft("removed");
    } catch (error) {
      setRemoveFailure({ ok: false, problem: "other", message: reason(error) });
    } finally {
      setRemoving(false);
    }
  };

  const failure = members !== null && !Array.isArray(members) ? members : null;
  const here = hosted !== null && hosted.relay === team.relay ? hosted : null;
  // A quick tunnel's name leaves DNS when it closes, so a closed one often just does not answer.
  const silent = failure?.problem === "unreachable" && onTunnel(team.relay) && here === null;
  const closed = (failure?.problem === "tunnel-closed" || silent) && here === null;
  const lost = failure?.problem === "not-member" || failure?.problem === "no-team" || closed;
  const expired = failure?.problem === "expired";
  const owner = team.role === "owner";
  const ownerName = Array.isArray(members) ? (members.find((member) => member.role === "owner")?.name ?? null) : null;
  const others = teams.filter((item) => !item.current);
  return (
    <>
      <DialogHeader className="flex-row items-center gap-3.5 pe-12">
        <TeamMark name={team.name} className={cn("size-11 rounded-xl text-lg", lost && "opacity-50 grayscale")} />
        <div className="min-w-0 flex-1">
          <DialogTitle className="truncate text-lg" title={team.name}>
            {team.name}
          </DialogTitle>
          <DialogDescription className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs">
            <span className="min-w-0 truncate">{t("You are {name}", { name: team.as })}</span>
            <span aria-hidden>·</span>
            {lost && !closed ? (
              <span className="shrink-0 text-warning-foreground">{t("Not in this team")}</span>
            ) : (
              <span className="shrink-0">{owner ? t("Owner") : t("Member")}</span>
            )}
            {team.relay && team.relay !== DEFAULT_RELAY ? (
              <>
                <span aria-hidden>·</span>
                <span className="min-w-0 truncate font-mono text-3xs">{relayHost(team.relay)}</span>
              </>
            ) : null}
          </DialogDescription>
        </div>
      </DialogHeader>
      <DialogPanel className="flex flex-col gap-5">
        {done !== null && done.kind !== "left" ? (
          <Notice status="success">{done.kind === "created" ? t("Your team is ready. Send this code to your teammates.") : t("You are in. New sessions you start show to this team.")}</Notice>
        ) : null}

        {lost ? (
          <div className="flex flex-col gap-3">
            {closed ? (
              <Notice
                status="warning"
                title={silent ? t("The tunnel for {team} does not answer", { team: team.name }) : t("The tunnel for {team} is closed", { team: team.name })}
                action={
                  silent ? (
                    <Button size="xs" variant="outline" disabled={removing} onClick={loadMembers}>
                      <RefreshCwIcon /> {t("Try again")}
                    </Button>
                  ) : undefined
                }
              >
                {silent
                  ? t("This team runs on its owner's computer through a tunnel. If the owner stopped hosting it, the team has ended: remove it here. If they start it again, they will send a new invite code.")
                  : t("This team ran on its owner's computer, and that has stopped. Remove it here. If the owner starts the team again, they will send a new invite code.")}
              </Notice>
            ) : (
              <Notice status="warning" title={t("You are no longer in {team}", { team: team.name })}>
                {t("The relay does not list this computer in the team any more. The owner may have removed you, or the relay was reset. Remove the team from this computer; to come back, join with a new invite code.")}
              </Notice>
            )}
            {removeFailure !== null ? (
              <Notice status="danger" live="assertive">
                {removeFailure.problem === "not-member" ? t("This version of the Plural engine cannot remove a team the relay already dropped. Update Plural, then try again.") : problemText(removeFailure)}
              </Notice>
            ) : null}
          </div>
        ) : expired ? (
          <Notice
            status="warning"
            title={t("Your pass for {team} has expired", { team: team.name })}
            action={
              <Button size="xs" variant="outline" onClick={onAdd}>
                <TicketIcon /> {t("Join with a new code")}
              </Button>
            }
          >
            {t("Ask the owner for a new invite code, then join with it.")}
          </Notice>
        ) : (
          <>
            {here !== null ? (
              <section className="flex flex-col gap-2" aria-labelledby="team-hosted-title">
                <SectionTitle icon={ServerIcon}>
                  <span id="team-hosted-title">{t("Hosted on this computer")}</span>
                </SectionTitle>
                {here.lost !== null ? (
                  <Notice status="danger" live="assertive" title={t("The {tunnel} tunnel stopped", { tunnel: here.tunnel })}>
                    {t("Teammates cannot reach the team now. Stop hosting to end it, then create it again.")}
                  </Notice>
                ) : (
                  <p className="text-2xs leading-relaxed text-muted-foreground">
                    {t("Through {tunnel} at {host}. The team ends when Plural quits on this computer.", { tunnel: here.tunnel, host: relayHost(here.relay) })}
                  </p>
                )}
              </section>
            ) : null}
            <section className="flex flex-col gap-1.5" aria-labelledby="team-members-title">
              <SectionTitle icon={UsersRoundIcon} count={Array.isArray(members) ? members.length : undefined}>
                <span id="team-members-title">{t("Members")}</span>
              </SectionTitle>
              {members === null ? (
                <MembersSkeleton />
              ) : Array.isArray(members) ? (
                <ul className="flex flex-col">
                  {members.map((member) => (
                    <MemberRow key={member.name} member={member} me={member.name === team.as} />
                  ))}
                  {members.length === 1 ? <li className="px-2 pt-1 text-2xs text-muted-foreground">{t("Just you so far. Invite someone below.")}</li> : null}
                </ul>
              ) : (
                <Notice
                  status="danger"
                  title={t("Could not load the members")}
                  action={
                    <Button size="xs" variant="outline" onClick={loadMembers}>
                      <RefreshCwIcon /> {t("Try again")}
                    </Button>
                  }
                >
                  {problemText(members)}
                </Notice>
              )}
            </section>

            <section className="flex flex-col gap-2" aria-labelledby="team-invite-title">
              <SectionTitle icon={TicketIcon}>
                <span id="team-invite-title">{t("Invite teammates")}</span>
              </SectionTitle>
              {invite !== null && typeof invite === "object" && "code" in invite ? (
                <InviteCard invite={invite} focus={madeHere} />
              ) : !owner ? (
                <p className="text-2xs leading-relaxed text-muted-foreground">
                  {ownerName ? t("Only the owner, {name}, can make invite codes. Ask them for one to bring someone in.", { name: ownerName }) : t("Only the team owner can make invite codes. Ask them for one to bring someone in.")}
                </p>
              ) : (
                <div className="flex flex-col items-start gap-2">
                  <p className="text-2xs leading-relaxed text-muted-foreground">{t("Make a code and send it. They paste it in Plural, under Work with a team.")}</p>
                  <Button size="sm" variant="outline" aria-busy={invite === "busy" || undefined} disabled={invite === "busy"} onClick={() => void makeInvite()}>
                    <BusyIcon busy={invite === "busy"} icon={<TicketIcon />} />
                    {t("Make an invite code")}
                  </Button>
                  {invite !== null && invite !== "busy" && !("code" in invite) ? (
                    <Notice status="danger" live="assertive">
                      {problemText(invite)}
                    </Notice>
                  ) : null}
                </div>
              )}
            </section>
          </>
        )}

        {others.length > 0 ? <OtherTeams teams={others} title={t("Your other teams")} onSwitched={onChanged} /> : null}
        {lost || expired ? null : (
          <Button size="sm" variant="ghost-muted" className="-ms-2 self-start" onClick={onAdd}>
            <PlusIcon /> {t("Join or create another team")}
          </Button>
        )}
      </DialogPanel>
      <DialogFooter className="flex-row flex-wrap items-center justify-between gap-2 sm:justify-between">
        {here !== null ? (
          <Button variant="ghost-destructive" className="min-w-0" onClick={() => setStopping(true)}>
            <CircleStopIcon /> <span className="truncate">{t("Stop hosting")}</span>
          </Button>
        ) : owner || lost ? null : (
          <Button variant="ghost-destructive" className="min-w-0" onClick={() => setLeaving(true)}>
            <LogOutIcon /> <span className="truncate">{t("Leave team")}</span>
          </Button>
        )}
        {/* One primary button for every state, so focus stays on it when the members answer changes it. */}
        <DialogAction className="ms-auto min-w-0" aria-busy={removing || undefined} disabled={removing} onClick={lost ? () => void removeHere() : onClose}>
          {lost ? <BusyIcon busy={removing} icon={<Trash2Icon />} /> : null}
          <span className="truncate">{lost ? t("Remove from this computer") : t("Done")}</span>
        </DialogAction>
      </DialogFooter>
      <LeaveDialog open={leaving} team={team} owner={owner} onOpenChange={setLeaving} onLeft={onLeft} />
      <StopHostingDialog open={stopping} team={team} onOpenChange={setStopping} onStopped={() => onLeft("ended")} />
    </>
  );
}

function StopHostingDialog({ open, team, onOpenChange, onStopped }: { open: boolean; team: TeamInfo; onOpenChange: (open: boolean) => void; onStopped: () => void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogPopup className="max-w-sm" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{t("Stop hosting {team}?", { team: team.name })}</DialogTitle>
          <DialogDescription>{t("This disbands the team for everyone and closes its tunnel. Teammates are told it is closed. To work together again, create a new team and send the new code.")}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <DialogAction variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
            {t("Keep hosting")}
          </DialogAction>
          <Button
            variant="destructive"
            aria-busy={busy || undefined}
            disabled={busy}
            onClick={async () => {
              setBusy(true);
              try {
                await desktop().stopHostingTeam();
                onOpenChange(false);
                onStopped();
              } finally {
                setBusy(false);
              }
            }}
          >
            <BusyIcon busy={busy} icon={<CircleStopIcon />} /> {t("Stop and disband")}
          </Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

function LeaveDialog({ open, team, owner, onOpenChange, onLeft }: { open: boolean; team: TeamInfo; owner: boolean; onOpenChange: (open: boolean) => void; onLeft: (how: Gone) => void }) {
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<TeamFailure | null>(null);
  useEffect(() => {
    if (open) setFailure(null);
  }, [open]);
  const cannot = owner || failure?.problem === "owner";
  return (
    <Dialog open={open} onOpenChange={(next) => !busy && onOpenChange(next)}>
      <DialogPopup className="max-w-sm" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{cannot ? t("You own {team}", { team: team.name }) : t("Leave {team}?", { team: team.name })}</DialogTitle>
          <DialogDescription>
            {cannot
              ? t("A team cannot go on without its owner, so you cannot leave it. To end it for everyone, run “plural team disband” in a terminal.")
              : t("Its sessions stop showing here, and yours stop showing to it. To come back, you need an invite code from the owner.")}
          </DialogDescription>
        </DialogHeader>
        {failure !== null && !cannot ? (
          <DialogPanel>
            <Notice status="danger" live="assertive">
              {failure.problem === "not-member" ? t("This version of the Plural engine cannot remove a team the relay already dropped. Update Plural, then try again.") : problemText(failure)}
            </Notice>
          </DialogPanel>
        ) : null}
        <DialogFooter>
          {cannot ? (
            <DialogAction onClick={() => onOpenChange(false)}>{t("Got it")}</DialogAction>
          ) : (
            <>
              <DialogAction variant="ghost" disabled={busy} onClick={() => onOpenChange(false)}>
                {t("Stay")}
              </DialogAction>
              <Button
                variant="destructive"
                aria-busy={busy || undefined}
                disabled={busy}
                onClick={async () => {
                  setBusy(true);
                  try {
                    const result = await desktop().teamLeave();
                    if (!result.ok) return setFailure(result);
                    onOpenChange(false);
                    onLeft(result.local ? "removed" : "left");
                  } catch (error) {
                    setFailure({ ok: false, problem: "other", message: reason(error) });
                  } finally {
                    setBusy(false);
                  }
                }}
              >
                <BusyIcon busy={busy} icon={<LogOutIcon />} /> {t("Leave team")}
              </Button>
            </>
          )}
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export function TeamDialog({ open, onOpenChange, teams, onChanged, startAdding = false }: { open: boolean; onOpenChange: (open: boolean) => void; teams: TeamInfo[]; onChanged: () => Promise<TeamInfo[]> | void; startAdding?: boolean }) {
  const current = teams.find((team) => team.current) ?? null;
  const [adding, setAdding] = useState(false);
  const [done, setDone] = useState<Done | null>(null);
  useEffect(() => {
    if (open) {
      setAdding(startAdding);
      setDone(null);
    }
  }, [open, startAdding]);

  const changed = async (next: Done | null) => {
    setDone(next);
    setAdding(false);
    await onChanged();
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogPopup className="max-w-md">
        {current !== null && !adding ? (
          <InTeam
            key={current.id}
            team={current}
            teams={teams}
            done={done}
            onChanged={() => void changed(null)}
            onLeft={(how) => void changed({ kind: "left", team: current.name, how })}
            onAdd={() => setAdding(true)}
            onClose={() => onOpenChange(false)}
          />
        ) : (
          <Start
            open={open}
            teams={teams}
            done={done}
            adding={adding && current !== null}
            onDone={(next) => void changed(next.kind === "joined" && next.team === "" ? null : next)}
            onCancel={() => (adding && current !== null && !startAdding ? setAdding(false) : onOpenChange(false))}
          />
        )}
      </DialogPopup>
    </Dialog>
  );
}
