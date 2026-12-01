import { Alert, Button, Spinner } from "@heroui/react";
import { FolderPlus, LinkSimple } from "@phosphor-icons/react";
import type { DaemonPhase } from "../hooks/useDaemon";
import { Searching, Setup } from "./StartRoom";

interface WelcomeProps {
  phase: DaemonPhase;
  stuck: boolean;
  /** Opening the folder dialog, or starting the room in the folder chosen. */
  busy: boolean;
  problem: string | null;
  onOpenFolder: () => void;
  onJoin: () => void;
  /** The form with every option: a name, the team, the relay. */
  onOptions: () => void;
}

// The page with no session open, as the desktop app greets: open a folder and the session opens as a chat.
export function Welcome({ phase, stuck, busy, problem, onOpenFolder, onJoin, onOptions }: WelcomeProps) {
  return (
    <div className="relative isolate flex h-full flex-col justify-center overflow-y-auto p-6 text-left sm:p-10">
      <div className="pixel-grid" aria-hidden="true" />
      <div className="enter mx-auto w-full max-w-[34rem]">
        <h2 className="text-4xl font-medium leading-[1.05] tracking-[-0.022em] sm:text-5xl">
          What are we
          <br />
          <span className="tone-2">building today?</span>
        </h2>
        <p className="mt-4 max-w-[46ch] text-[15px] leading-relaxed text-muted text-pretty">
          Open a project to host a session, or join one with the link a teammate sent. Everyone prompts the same agent.
        </p>
        {phase === "ready" ? (
          <>
            <div className="mt-7 flex flex-wrap gap-2">
              <Button size="lg" onPress={onOpenFolder} isDisabled={busy}>
                {busy ? <Spinner size="sm" color="current" /> : <FolderPlus size={18} />}
                {busy ? "Starting…" : "Open a project folder"}
              </Button>
              <Button size="lg" variant="secondary" onPress={onJoin}>
                <LinkSimple size={18} />
                Join with a link
              </Button>
            </div>
            <button type="button" className="link-button mt-4" onClick={onOptions}>
              Start with options: a name, a team, another relay
            </button>
          </>
        ) : (
          <div className="mt-7">
            {phase === "checking" ? <Searching stuck={stuck} /> : <Setup unlinked={phase === "unlinked"} />}
            <Button className="mt-4" variant="secondary" onPress={onJoin}>
              <LinkSimple size={16} />
              Join with a link
            </Button>
          </div>
        )}
        {problem === null ? null : (
          <Alert status="danger" className="mt-5">
            <Alert.Indicator />
            <Alert.Content>
              <Alert.Description>{problem}</Alert.Description>
            </Alert.Content>
          </Alert>
        )}
      </div>
    </div>
  );
}
