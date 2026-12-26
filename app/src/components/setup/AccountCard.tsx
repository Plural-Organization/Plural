// Sign in with the Plural account: the app asks for a code, the browser opens Plural's sign-in
// (Google), the person checks the code there, and the app hears back on its own.
import { CheckCircle2Icon, ExternalLinkIcon, LogOutIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { reason, shell, type Account, type LoginEvent } from "~/platform";
import { unknownYet } from "~/state/setup";
import type { Claim, Machine } from "~/shell/accounts";
import { lang, t } from "~/i18n";
import { MyAvatar } from "../MyAvatar";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Skeleton, useLoadingVisible } from "../ui/skeleton";
import { agentPrompt, linkCommand } from "~/lib/install";
import { CopyBox } from "./CopyBox";
import { Outcome, Row, Section } from "./SettingsKit";

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="size-4" aria-hidden>
      <path fill="#4285F4" d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.27-4.74 3.27-8.1z" />
      <path fill="#34A853" d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84A11 11 0 0 0 12 23z" />
      <path fill="#FBBC05" d="M5.84 14.09A6.6 6.6 0 0 1 5.49 12c0-.73.13-1.43.35-2.09V7.07H2.18A11 11 0 0 0 1 12c0 1.78.43 3.45 1.18 4.93l3.66-2.84z" />
      <path fill="#EA4335" d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1A11 11 0 0 0 2.18 7.07l3.66 2.84C6.71 7.31 9.14 5.38 12 5.38z" />
    </svg>
  );
}

/** The browser sign-in as it goes: waiting for the browser, or what went wrong. */
function useLogin(onChanged: () => Promise<void>) {
  const [waiting, setWaiting] = useState<LoginEvent | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(
    () =>
      shell().onLogin((event) => {
        if (event.error) {
          setWaiting(null);
          setError(event.error);
        } else if (event.email) {
          setWaiting(null);
          void onChanged();
        } else {
          setWaiting(event);
        }
      }),
    [onChanged],
  );
  /** Starts the sign-in; a shell that cannot (a build without accounts) says why instead of waiting forever. */
  const start = () => {
    setError(null);
    setWaiting({});
    shell()
      .login()
      .catch((problem: unknown) => {
        setWaiting(null);
        setError(reason(problem));
      });
  };
  return { waiting, setWaiting, error, setError, start };
}

export function AccountCard({ account, onChanged }: { account: Account | null; onChanged: () => Promise<void> }) {
  const { waiting, setWaiting, error, setError, start } = useLogin(onChanged);

  if (account?.linked) {
    return (
      <div className="flex items-center gap-3 rounded-2xl border bg-card p-4">
        <MyAvatar seed={account.email ?? "you"} className="size-10" />
        <div className="min-w-0 flex-1">
          <p className="flex items-center gap-1.5 text-sm font-medium">
            <CheckCircle2Icon className="size-4 text-success" /> {t("Signed in")}
          </p>
          <p className="truncate text-xs text-muted-foreground">{account.email}</p>
        </div>
        <Button
          size="sm"
          variant="ghost-muted"
          onClick={async () => {
            await shell().logout();
            await onChanged();
          }}
        >
          <LogOutIcon /> {t("Sign out")}
        </Button>
      </div>
    );
  }

  if (waiting !== null) {
    return (
      <div className="flex flex-col items-center gap-4 rounded-2xl border bg-card p-6 text-center">
        <Spinner size="lg" tone="muted" />
        <div>
          <p className="text-sm font-medium">{t("Finish in your browser")}</p>
          <p className="text-xs text-muted-foreground">{t("Sign in with Google, then type this code on the page.")}</p>
        </div>
        {waiting.code ? <code className="rounded-xl border bg-code px-4 py-2 font-mono text-2xl font-semibold tracking-[0.25em]">{waiting.code}</code> : null}
        <div className="flex gap-2">
          {waiting.url ? (
            <Button size="sm" variant="outline" onClick={() => void shell().openUrl(waiting.url!)}>
              <ExternalLinkIcon /> {t("Open the page again")}
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost-muted"
            onClick={() => {
              void shell().loginCancel();
              setWaiting(null);
            }}
          >
            {t("Cancel")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <Button
        size="lg"
        variant="outline"
        className="h-11 w-full justify-center gap-2.5 rounded-xl text-sm"
        onClick={start}
      >
        <GoogleMark /> {t("Continue with Google")}
      </Button>
      {shell().kind === "desktop" ? <p className="text-center text-2xs text-muted-foreground">{t("Your Plural account links this computer, so your team knows it is you.")}</p> : null}
      {error !== null ? <p className="rounded-lg bg-destructive/10 px-2.5 py-1.5 text-xs text-destructive-foreground">{error}</p> : null}
    </div>
  );
}

/** The account as Settings shows it: one row in a card, with every state of the sign-in. */
export function AccountSection({ account, connecting, onChanged, loading = false }: { account: Account | null; connecting: boolean; onChanged: () => Promise<void>; loading?: boolean }) {
  const { waiting, setWaiting, error, setError, start } = useLogin(onChanged);
  const [leaving, setLeaving] = useState(false);
  const slow = useLoadingVisible(loading && account === null);

  if (loading && account === null) {
    return (
      <Section title="Plural account">
        <div aria-busy="true" className="flex items-center gap-3 px-4 py-3.5">
          <span className="sr-only" role="status">{t("Loading…")}</span>
          {slow ? (
            <>
              <Skeleton className="size-9 shrink-0 rounded-full" />
              <span className="flex flex-1 flex-col gap-1.5">
                <Skeleton className="h-3 w-40 rounded-full" />
                <Skeleton className="h-2.5 w-56 max-w-full rounded-full" />
              </span>
              <Skeleton className="h-8 w-20 rounded-lg" />
            </>
          ) : null}
        </div>
      </Section>
    );
  }

  if (waiting !== null) {
    return (
      <Section title="Plural account">
        <div role="status" className="flex flex-col items-center gap-4 px-6 py-7 text-center">
          <Spinner size="lg" tone="muted" />
          <div className="space-y-1">
            <p className="text-sm font-medium">{t("Finish in your browser")}</p>
            <p className="max-w-[36ch] text-xs leading-relaxed text-pretty text-muted-foreground">{t("Sign in with Google, then type this code on the page.")}</p>
          </div>
          {waiting.code ? <code className="rounded-xl border bg-code px-4 py-2 font-mono text-2xl font-semibold tracking-widest">{waiting.code}</code> : null}
          <div className="flex flex-wrap justify-center gap-2">
            {waiting.url ? (
              <Button size="sm" variant="outline" onClick={() => void shell().openUrl(waiting.url!)}>
                <ExternalLinkIcon /> {t("Open the page again")}
              </Button>
            ) : null}
            <Button
              size="sm"
              variant="ghost-muted"
              onClick={() => {
                void shell().loginCancel();
                setWaiting(null);
              }}
            >
              {t("Cancel")}
            </Button>
          </div>
        </div>
      </Section>
    );
  }

  if (account?.linked) {
    return (
      <Section title="Plural account">
        <Row
          media={<MyAvatar seed={account.email ?? "you"} className="size-9" />}
          title={<span className="break-all">{account.email}</span>}
          badge={
            <Badge variant="success" size="sm">
              <CheckCircle2Icon /> {t("Signed in")}
            </Badge>
          }
          note="Sessions you host carry this name. Signing out keeps your sessions on this computer."
          footer={error !== null ? <Outcome tone="danger">{error}</Outcome> : null}
        >
          <Button
            size="sm"
            variant="outline"
            disabled={leaving}
            aria-busy={leaving}
            onClick={async () => {
              setLeaving(true);
              setError(null);
              try {
                await shell().logout();
                await onChanged();
              } catch (problem) {
                setError(problem instanceof Error ? problem.message : String(problem));
              } finally {
                setLeaving(false);
              }
            }}
          >
            {leaving ? <Spinner size="xs" /> : <LogOutIcon />} {t("Sign out")}
          </Button>
        </Row>
      </Section>
    );
  }

  return (
    <Section title="Plural account">
      <Row
        media={<MyAvatar seed="you" className="size-9" />}
        title={account === null ? unknownYet(connecting) : "Not signed in"}
        note="Sign in to share sessions through the relay and to join your team."
        footer={error !== null ? <Outcome tone="danger">{t("Sign-in did not finish: {reason}", { reason: error })}</Outcome> : null}
      >
        <Button
          size="sm"
          variant="outline"
          onClick={start}
        >
          <GoogleMark /> {t("Continue with Google")}
        </Button>
      </Row>
    </Section>
  );
}

/** The computers linked to the account, with the way to remove one. Only where the shell can: the browser, with the accounts service. */
export function ComputersSection() {
  const [machines, setMachines] = useState<Machine[] | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);
  const load = () =>
    shell()
      .machines()
      .then(setMachines, (error: unknown) => setProblem(reason(error)));
  useEffect(() => {
    void load();
  }, []);

  if (machines === null && problem === null) return null;
  return (
    <Section title="Your computers" note="The computers linked to this account. Removing one signs it out of Plural.">
      <LinkComputer known={machines} onLinked={load} />
      {machines?.length === 0 ? <Row title="No computer is linked yet." note="Run `plural login` on a computer to link it." /> : null}
      {machines?.map((machine) => (
        <Row key={machine.id} title={<span className="font-mono text-xs break-all">{machine.id}</span>} note={seen(machine.last_seen_at)}>
          <Button
            size="sm"
            variant="outline"
            disabled={removing === machine.id}
            onClick={async () => {
              setRemoving(machine.id);
              setProblem(null);
              try {
                await shell().revokeMachine(machine.id);
                await load();
              } catch (error) {
                setProblem(reason(error));
              } finally {
                setRemoving(null);
              }
            }}
          >
            {t("Remove")}
          </Button>
        </Row>
      ))}
      {problem !== null ? <div className="px-4 py-3"><Outcome tone="danger">{problem}</Outcome></div> : null}
    </Section>
  );
}

function seen(stamp: string | null): string {
  return stamp === null ? t("never connected") : t("last seen {date}", { date: new Date(stamp).toLocaleDateString(lang(), { month: "short", day: "numeric" }) });
}

const CLAIM_POLL_MS = 3000;

/** Whether a computer appeared that was not linked when the code was made; one may have been removed meanwhile. */
export const appeared = (before: readonly Machine[], now: readonly Machine[]): boolean => now.some((machine) => !before.some((old) => old.id === machine.id));

/** Link another computer from its terminal with a code that works once; the page notices when the computer appears. */
function LinkComputer({ known, onLinked }: { known: Machine[] | null; onLinked: () => Promise<void> }) {
  const [claim, setClaim] = useState<Claim | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  const [linked, setLinked] = useState(false);
  const [now, setNow] = useState(Date.now());
  // Null when the list was not known yet: the first answer is then what new ones are told by.
  const [before, setBefore] = useState<Machine[] | null>(null);

  const open = () => {
    setProblem(null);
    setLinked(false);
    setBefore(known);
    shell()
      .createClaim()
      .then(setClaim, (error: unknown) => setProblem(reason(error)));
  };

  useEffect(() => {
    if (claim === null || linked) return;
    const tick = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => {
      void shell()
        .machines()
        .then((list) => {
          if (before === null) setBefore(list);
          else if (appeared(before, list)) {
            setLinked(true);
            void onLinked();
          }
        }, () => undefined);
    }, CLAIM_POLL_MS);
    return () => {
      clearInterval(tick);
      clearInterval(poll);
    };
  }, [claim, linked, before, onLinked]);

  if (claim === null) {
    return (
      <Row title="Link another computer" note="Run one command in its terminal, or hand it to an agent that works there.">
        <Button size="sm" variant="outline" onClick={open}>
          {t("Link a computer")}
        </Button>
        {problem !== null ? <Outcome tone="danger">{problem}</Outcome> : null}
      </Row>
    );
  }
  const left = Math.max(0, Math.ceil((Date.parse(claim.expires_at) - now) / 1000));
  return (
    <div className="flex flex-col gap-2.5 px-4 py-3.5">
      {linked ? (
        <Outcome tone="success">{t("This computer is linked to your account.")}</Outcome>
      ) : (
        <>
          <CopyBox text={linkCommand(claim.code)} label="Copy the link command" />
          <CopyBox text={agentPrompt(claim.code)} label="Copy the prompt for an agent" multiline />
          <div className="flex items-center justify-between gap-3 text-xs text-muted-foreground">
            <span className="flex items-center gap-2">
              {left === 0 ? (
                t("The code expired.")
              ) : (
                <>
                  <Spinner size="sm" tone="muted" /> {t("Waiting for the computer · {time}", { time: `${Math.floor(left / 60)}:${String(left % 60).padStart(2, "0")}` })}
                </>
              )}
            </span>
            <Button size="sm" variant="ghost-muted" onClick={open}>
              {t("New code")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}
