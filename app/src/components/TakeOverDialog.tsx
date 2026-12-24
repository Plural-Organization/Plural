// The host's seat is offered to this person. Saying yes starts a host on this computer, through the
// Plural program that runs here, which fetches the whole session from the old host; then this view
// becomes the new host's. Without Plural on this computer the person sets it up, or takes the seat
// from a terminal with the command shown.
import { ArrowLeftRightIcon } from "lucide-react";
import { useEffect, useState } from "react";
import { DaemonError, daemonMessage, label, takeoverCommand, type Command, type HandoverView, type SessionState, type StartedRoom } from "@plural/client";
import { t } from "~/i18n";
import { heard } from "~/i18n/heard";
import { daemon, reason, shell } from "~/platform";
import { useSetupContext } from "~/state/context";
import { notReady } from "~/state/setup";
import { Button } from "./ui/button";
import { Dialog, DialogPopup } from "./ui/dialog";
import { Spinner } from "./ui/spinner";
import { CopyBox } from "./setup/CopyBox";

export type Phase = "checking" | "ready" | "absent" | "unlinked";
export type Step = "asking" | "folder" | "moving";

export function TakeOverDialog({
  offer,
  state,
  address,
  send,
  onTakenOver,
  onSetup,
}: {
  offer: HandoverView;
  state: SessionState;
  /** This person's own address of the room with their token, for the host that takes it over. */
  address: () => string | null;
  send: (command: Command) => void;
  /** The host is here now: the view swaps its connection for it. */
  onTakenOver: (room: StartedRoom) => void;
  /** Where a browser without Plural on this computer goes to set it up. */
  onSetup?: () => void;
}) {
  const host = Object.values(state.participants).find((person) => person.role === "host");
  const who = host === undefined ? t("The host") : label(state, host);
  const setup = useSetupContext();
  const engine = setup?.engine ?? null;
  const phase: Phase = setup === null || setup.loading ? "checking" : !notReady(engine) ? "ready" : engine !== null && engine.installed ? "unlinked" : "absent";
  const [step, setStep] = useState<Step>("asking");
  const [problem, setProblem] = useState<string | null>(null);
  const link = address();

  useEffect(() => {
    // The offer is gone while nothing was started: the dialog goes with it (the parent unmounts it).
    if (step === "moving" && state.handover === null) setProblem(t("The host called the handover off."));
  }, [state.handover, step]);

  const fail = (error: unknown) => {
    setProblem(error instanceof DaemonError ? heard(daemonMessage(error, setup?.account?.email ?? null)) : error instanceof Error ? reason(error) : t("Something went wrong. Try again."));
    if (error instanceof DaemonError && (error.code === "unreachable" || error.code === "not_linked")) void setup?.refresh();
  };

  const take = async () => {
    setProblem(null);
    if (link === null) return setProblem(t("This page is not in the room yet. Try again in a moment."));
    setStep("folder");
    let folder;
    try {
      folder = await shell().pickFolder();
    } catch (error) {
      setStep("asking");
      return fail(error);
    }
    if (folder === null) return setStep("asking");
    setStep("moving");
    try {
      onTakenOver(await daemon().takeOverRoom(folder.folder, link));
    } catch (error) {
      setStep("asking");
      fail(error);
    }
  };

  return (
    <Dialog open onOpenChange={() => undefined}>
      <DialogPopup className="max-w-md" showCloseButton={false} aria-label={t("The host is offered to you")}>
        <TakeOverCard
          who={who}
          phase={phase}
          stuck={setup?.stuck ?? false}
          command={link === null ? null : takeoverCommand(link)}
          accepted={offer.accepted}
          step={step}
          problem={problem}
          onDecline={() => send({ type: "host.handover_answer", accept: false })}
          onTake={() => void take()}
          {...(onSetup === undefined ? {} : { onSetup })}
        />
      </DialogPopup>
    </Dialog>
  );
}

export interface CardProps {
  who: string;
  phase: Phase;
  stuck: boolean;
  /** The command that takes the host over from a terminal on this computer, with this person's own link. */
  command: string | null;
  /** The same person is already taking it over from another window. */
  accepted: boolean;
  step: Step;
  problem: string | null;
  onDecline: () => void;
  onTake: () => void;
  onSetup?: () => void;
}

// What the dialog says, apart from the modal (its parts need the dialog's root) so it can be read and tested on its own.
export function TakeOverCard({ who, phase, stuck, command, accepted, step, problem, onDecline, onTake, onSetup }: CardProps) {
  const busy = step !== "asking";
  const ready = phase === "ready" && !accepted;
  return (
    <>
      <h2 className="flex items-center gap-2 px-6 pt-6 text-lg font-semibold">
        <ArrowLeftRightIcon className="size-5" />
        {t("{who} wants to hand you the host", { who })}
      </h2>
      <div className="flex flex-col gap-3 px-6 py-4">
        <p className="text-sm leading-relaxed text-muted-foreground">
          {t("The whole session moves to this computer: the conversation, the files and the room link stay as they are, and you carry on from here. The agent then works in a folder you choose, with your model key, and what it runs, it runs here. {who} stays in the room as a participant.", { who })}
        </p>
        {phase === "checking" ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner size="sm" tone="muted" />
            {stuck ? t("Your browser may be asking to reach the local network: choose Allow.") : t("Looking for Plural on this computer…")}
          </p>
        ) : phase === "ready" ? null : (
          <div className="flex flex-col gap-2 rounded-xl border bg-card p-3">
            <p className="text-sm">{phase === "unlinked" ? t("Plural runs on this computer but is not signed in.") : t("Plural is not running on this computer yet.")}</p>
            {onSetup ? (
              <Button size="sm" variant="outline" className="self-start" onClick={onSetup}>
                {t("Set up Plural")}
              </Button>
            ) : null}
          </div>
        )}
        {command !== null && phase !== "ready" && step === "asking" ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-xs text-muted-foreground">{t("Or take it from a terminal on this computer, in the folder the agent should work in. The command carries your own access to the room, so do not share it.")}</p>
            <CopyBox text={command} label="Copy the command" />
          </div>
        ) : null}
        {accepted && step === "asking" ? <p className="text-sm text-muted-foreground">{t("You are already taking this over from another window.")}</p> : null}
        {step === "folder" ? <p className="text-sm text-muted-foreground">{t("Choose the folder with this project on this computer, in the window that opened.")}</p> : null}
        {step === "moving" ? (
          <p className="flex items-center gap-2 text-sm text-muted-foreground">
            <Spinner size="sm" tone="muted" />
            {t("Moving the session here. {who}'s agent finishes what it is doing first, so this can take a moment.", { who })}
          </p>
        ) : null}
        {problem === null ? null : (
          <p className="text-sm text-destructive-foreground" role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 px-6 pb-6">
        <Button variant="ghost" disabled={step === "moving"} onClick={onDecline}>
          {t("No, thanks")}
        </Button>
        <Button disabled={!ready || busy} onClick={onTake}>
          {busy ? <Spinner size="sm" /> : null}
          {t("Yes, take over the host")}
        </Button>
      </div>
    </>
  );
}
