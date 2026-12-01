import { useState } from "react";
import { parseLink, type JoinLink } from "@plural/client";
import { DaemonError, daemonMessage, pickFolder, resumeSession, startRoom, type StartedRoom } from "../lib/daemon";
import type { Thread } from "../lib/projects";

// What is being started or opened, so its button or row can say so.
export type StarterBusy = { kind: "folder" } | { kind: "project"; id: string } | { kind: "thread"; room: string } | null;

export interface Starter {
  busy: StarterBusy;
  problem: string | null;
  setProblem: (problem: string | null) => void;
  /** A new session in a folder this computer knows, with its own agent and relay and no team. */
  startIn: (project: string) => void;
  /** The system's folder dialog, then a new session there. */
  openFolder: () => void;
  /** A session that runs opens; one that stopped is continued. */
  openThread: (thread: Thread) => void;
}

// Starting and opening sessions on this computer, the way the desktop app does: each ends in the session, open as a
// chat, as its host. `email` names the account in a message about the wrong one; `onDone` is told of every room.
export function useStarter(hostName: string, email: string | null, open: (link: JoinLink, name: string) => void, onDone: () => void = () => undefined, onAway: () => void = () => undefined): Starter {
  const [busy, setBusy] = useState<StarterBusy>(null);
  const [problem, setProblem] = useState<string | null>(null);

  const failed = (error: unknown) => {
    setProblem(error instanceof DaemonError ? daemonMessage(error, email) : "Something went wrong. Try again.");
    if (error instanceof DaemonError && (error.code === "unreachable" || error.code === "not_linked")) onAway();
  };
  const opened = (room: StartedRoom) => {
    setProblem(null);
    open(parseLink(room.host_link), hostName);
    onDone();
  };

  const startIn = (project: string) => {
    setProblem(null);
    setBusy({ kind: "project", id: project });
    startRoom(project, "")
      .then(opened)
      .catch(failed)
      .finally(() => setBusy(null));
  };

  const openFolder = () => {
    setProblem(null);
    setBusy({ kind: "folder" });
    pickFolder()
      .then((picked) => {
        if (picked === null) return;
        setBusy({ kind: "project", id: picked.folder });
        return startRoom(picked.folder, "").then(opened);
      })
      .catch(failed)
      .finally(() => setBusy(null));
  };

  const openThread = (thread: Thread) => {
    setProblem(null);
    if (thread.hostLink !== null) {
      open(parseLink(thread.hostLink), hostName);
      return;
    }
    setBusy({ kind: "thread", room: thread.room });
    resumeSession(thread.room)
      .then(opened)
      .catch(failed)
      .finally(() => setBusy(null));
  };

  return { busy, problem, setProblem, startIn, openFolder, openThread };
}
