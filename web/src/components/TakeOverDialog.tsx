import { Button, Modal, Spinner } from "@heroui/react";
import { ArrowsLeftRight } from "@phosphor-icons/react";
import { useEffect, useState } from "react";
import { label, type Command, type HandoverView, type SessionState } from "@plural/client";
import { useDaemon, type DaemonPhase } from "../hooks/useDaemon";
import { DaemonError, daemonMessage, pickFolder, takeOverRoom, type StartedRoom } from "../lib/daemon";
import { takeoverCommand } from "../lib/takeover";
import { CopyBox } from "./CopyBox";
import { Setup } from "./StartRoom";

interface TakeOverDialogProps {
  offer: HandoverView;
  state: SessionState;
  /** This person's own address of the room with their token, for the host that takes it over. */
  address: () => string | null;
  /** The email this page is signed in as; null when it is not signed in. */
  email: string | null;
  send: (command: Command) => void;
  /** The host is here now: the page swaps its connection for it. */
  onTakenOver: (room: StartedRoom) => void;
}

type Step = "asking" | "folder" | "moving";

// The host of the room is offered to this person. Saying yes starts a host on this computer, through the Plural
// program that runs here, which fetches the whole session from the old host; then this page becomes the new host's.
export function TakeOverDialog({ offer, state, address, email, send, onTakenOver }: TakeOverDialogProps) {
  const host = Object.values(state.participants).find((person) => person.role === "host");
  const who = host === undefined ? "The host" : label(state, host);
  const { phase, stuck, check } = useDaemon(true);
  const [step, setStep] = useState<Step>("asking");
  const [problem, setProblem] = useState<string | null>(null);
  // The same person may already be taking it over from another client of theirs: not twice.
  const ready = email !== null && phase === "ready" && !offer.accepted;

  useEffect(() => {
    // The offer is gone while nothing was started: the dialog goes with it (the parent unmounts it).
    if (step === "moving" && state.handover === null) setProblem("The host called the handover off.");
  }, [state.handover, step]);

  const fail = (error: unknown) => {
    setProblem(error instanceof DaemonError ? daemonMessage(error, email) : error instanceof Error ? error.message : "Something went wrong. Try again.");
    if (error instanceof DaemonError && (error.code === "unreachable" || error.code === "not_linked")) check();
  };

  const take = async () => {
    setProblem(null);
    const link = address();
    if (link === null) return setProblem("This page is not in the room yet. Try again in a moment.");
    setStep("folder");
    let folder;
    try {
      folder = await pickFolder();
    } catch (error) {
      setStep("asking");
      return fail(error);
    }
    if (folder === null) return setStep("asking");
    setStep("moving");
    try {
      onTakenOver(await takeOverRoom(folder.folder, link));
    } catch (error) {
      setStep("asking");
      fail(error);
    }
  };

  return (
    <Modal.Backdrop isOpen isDismissable={false} isKeyboardDismissDisabled>
      <Modal.Container>
        <Modal.Dialog className="sm:max-w-[30rem]" aria-label="The host is offered to you">
          <TakeOverCard command={address() === null ? null : takeoverCommand(address() as string)} who={who} email={email} phase={phase} stuck={stuck} offer={offer} step={step} problem={problem} ready={ready} onDecline={() => send({ type: "host.handover_answer", accept: false })} onTake={() => void take()} />
        </Modal.Dialog>
      </Modal.Container>
    </Modal.Backdrop>
  );
}

interface CardProps {
  /** The command that takes the host over from a terminal on this computer, with this person's own link. */
  command: string | null;
  who: string;
  email: string | null;
  phase: DaemonPhase;
  stuck: boolean;
  offer: HandoverView;
  step: Step;
  problem: string | null;
  ready: boolean;
  onDecline: () => void;
  onTake: () => void;
}

// What the dialog says. Apart from the modal, so it can be read and tested without a browser's portals.
export function TakeOverCard({ command, who, email, phase, stuck, offer, step, problem, ready, onDecline, onTake }: CardProps) {
  const busy = step !== "asking";
  return (
    <>
      <div className="flex items-center gap-2.5 px-6 pt-6 font-display text-2xl font-medium tracking-[-0.02em]">
        <ArrowsLeftRight size={24} weight="bold" />
        <h2>{who} wants to hand you the host</h2>
      </div>
      <div className="flex flex-col gap-3 px-6 py-4">
        <p className="text-[15px] leading-relaxed text-muted">
          The whole session moves to this computer: the conversation, the files and the room link stay as they are, and you carry on from here. The agent then works in a folder you choose, with your model key, and what it runs, it
          runs here. {who} stays in the room as a participant.
        </p>
        {email === null ? (
          <p className="text-sm text-danger">Sign in on this page first: the host runs on this computer as your account.</p>
        ) : phase === "checking" ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Spinner size="sm" color="current" />
            {stuck ? "Your browser may be asking to reach the local network: choose Allow." : "Looking for Plural on this computer…"}
          </p>
        ) : phase === "ready" ? null : (
          <Setup unlinked={phase === "unlinked"} />
        )}
        {command !== null && phase !== "ready" && step === "asking" ? (
          <div className="flex flex-col gap-1.5">
            <p className="text-sm text-muted">Or take it from a terminal on this computer, in the folder the agent should work in. The command carries your own access to the room, so do not share it.</p>
            <CopyBox text={command} label="Copy the command" />
          </div>
        ) : null}
        {offer.accepted && step === "asking" ? <p className="text-sm text-muted">You are already taking this over from another window.</p> : null}
        {step === "folder" ? <p className="text-sm text-muted">Choose the folder with this project on this computer, in the window that opened.</p> : null}
        {step === "moving" ? (
          <p className="flex items-center gap-2 text-sm text-muted">
            <Spinner size="sm" color="current" />
            Moving the session here. {who}&apos;s agent finishes what it is doing first, so this can take a moment.
          </p>
        ) : null}
        {problem === null ? null : (
          <p className="text-sm text-danger" role="alert">
            {problem}
          </p>
        )}
      </div>
      <div className="flex justify-end gap-2 px-6 pb-6">
        <Button variant="tertiary" isDisabled={step === "moving"} onPress={onDecline}>
          No, thanks
        </Button>
        <Button variant="primary" isDisabled={!ready || busy} onPress={onTake}>
          {busy ? <Spinner size="sm" color="current" /> : null}
          Yes, take over the host
        </Button>
      </div>
    </>
  );
}
