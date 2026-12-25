// Follows the pull requests of the team's tasks this computer works on, while the app is open (ADR 0058). A failed
// check goes back to the session that wrote the code, and a repair is sent; a remark only waits for the person; a
// merged pull request closes the task.
// shortcut: two windows of the app on one computer may both look; what was dealt with is kept for both, and read just before it is acted on.
import { DaemonError, type PullStanding } from "@plural/client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { t } from "~/i18n";
import { beep } from "~/lib/alert";
import { daemon, reason } from "~/platform";
import { hub } from "./hub";
import { inRoom, runIn } from "./inboxRun";
import { linkOf, missionCards } from "./mission";
import { notify, preferences } from "./preferences";
import { shareStory } from "./story";
import { afterChecks, fixPrompt, fixTitle, mayBeSent, newRemarks, nextStep, NOTHING_YET, type Followed } from "./taskFollow";

const POLL_MS = 60_000;
/** After a repair was sent: GitHub takes a moment to show it. */
const SOON_MS = 5_000;
/** For a task that is no longer this person's: it may be again. */
const RARELY_MS = 10 * 60_000;
const KEY = "plural.desktop.tasks.followed";
const KEPT = 100;

let pulls: Readonly<Record<string, PullStanding>> = {};
const listeners = new Set<() => void>();

function show(room: string, pull: PullStanding | null): void {
  const { [room]: _, ...rest } = pulls;
  pulls = pull === null ? rest : { ...rest, [room]: pull };
  listeners.forEach((listener) => listener());
}

/** The pull requests by the room that works on them. */
export function usePulls(): Readonly<Record<string, PullStanding>> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => pulls,
    () => pulls,
  );
}

function kept(): Record<string, Followed> {
  try {
    return (JSON.parse(localStorage.getItem(KEY) ?? "null") as Record<string, Followed> | null) ?? {};
  } catch {
    return {};
  }
}

function keep(url: string, done: Followed): void {
  try {
    const { [url]: _, ...rest } = kept();
    localStorage.setItem(KEY, JSON.stringify(Object.fromEntries([...Object.entries(rest), [url, done]].slice(-KEPT))));
  } catch {
    // Then a restart of the app may try once more.
  }
}

const cardOf = (room: string) => missionCards().find((card) => card.room === room);
/** Somebody else who could have changed what the session's folder holds. */
const othersIn = (room: string): boolean => cardOf(room)?.people.some((person) => person.connected && person.role !== "host" && person.role !== "viewer") ?? true;

/** The checks' output to the agent, and what it repaired to the pull request; what it says is a line for the person, or null when all went by itself. */
export async function repair(room: string, pull: PullStanding): Promise<string | null> {
  const link = linkOf(room);
  if (link === null) return null;
  const [failures, before] = await Promise.all([daemon().pullRequestFailures(room), daemon().outgoingTask(room)]);
  if (failures.length === 0) return null;
  // The output is not the person's own words, and in the danger zone nothing would ask before it is acted on.
  if ((await inRoom(link, "tasks", (client) => Promise.resolve(client.projection.state.permission_mode))) === "danger") {
    keep(pull.url, { ...(kept()[pull.url] ?? NOTHING_YET), head: pull.head });
    return t("Checks failed. The session is in the danger zone, so they are not given to the agent by themselves.");
  }
  // Before it is sent, so nothing that goes wrong later makes it start over.
  keep(pull.url, { head: pull.head, tries: (kept()[pull.url]?.tries ?? 0) + 1 });
  const others = othersIn(room);
  await runIn(link, "tasks", { type: "prompt.submit", text: fixPrompt(failures), delivery: "now", client_request_id: crypto.randomUUID() });
  const after = await daemon().outgoingTask(room);
  if (after.uncommitted.length === 0 && after.commits.length === before.commits.length) return t("The checks failed, and the agent changed nothing. See what it says.");
  if (!mayBeSent(before, after, others || othersIn(room))) return t("The agent repaired a failed check. Look at the change and send it.");
  const sent = await daemon().sendTask(room, { title: fixTitle(failures), text: "", files: after.files });
  await shareStory(room, sent.task.id);
  return null;
}

export function useTaskFollow(rooms: readonly string[], onRoom: (room: string) => void): void {
  const open = useRef(onRoom);
  open.current = onRoom;
  const key = [...rooms].sort().join(",");
  useEffect(() => {
    let alive = true;
    const timers = new Map<string, ReturnType<typeof setTimeout>>();
    const tell = (room: string, title: string, body: string) => {
      if (preferences().notify === "off") return;
      beep();
      notify(title, body, () => open.current(room), true);
    };

    const look = async (room: string): Promise<number> => {
      let pull: PullStanding;
      try {
        pull = await daemon().pullRequest(room);
      } catch (error) {
        const refused = error instanceof DaemonError && (error.status === 404 || error.status === 409);
        // Without an answer it stays as last seen.
        if (refused) show(room, null);
        return error instanceof DaemonError && (error.status === 404 || error.code === "not_yours") ? RARELY_MS : POLL_MS;
      }
      if (!alive) return POLL_MS;
      const title = pull.task.title;
      const [remark] = newRemarks(pulls[room], pull);
      show(room, pull);
      if (remark !== undefined) tell(room, t("{name} left a remark on “{title}”", { name: remark.author, title }), remark.text.slice(0, 200));
      const was = kept()[pull.url] ?? NOTHING_YET;
      const done = afterChecks(pull, was);
      if (done !== was) keep(pull.url, done);
      const step = nextStep(pull, done, { idle: cardOf(room)?.status === "idle", fixes: preferences().fixChecks });
      if (step === "close") {
        await hub().actOnTask(pull.task.id, { verb: "done" }, crypto.randomUUID());
        show(room, null);
        notify(t("“{title}” is merged"), t("The task is done."), () => open.current(room), true);
        return RARELY_MS;
      }
      if (step === "fix") {
        const says = await repair(room, pull).catch((error: unknown) => t("The failed checks are not repaired: {reason}", { reason: t(reason(error)) }));
        if (says !== null) tell(room, title, says);
        return SOON_MS;
      }
      return POLL_MS;
    };
    const again = (room: string, wait: number): void => {
      timers.set(room, setTimeout(() => void look(room).catch(() => POLL_MS).then((next) => alive && again(room, next)), wait));
    };
    for (const room of key === "" ? [] : key.split(",")) again(room, 0);
    for (const room of Object.keys(pulls)) if (!key.split(",").includes(room)) show(room, null);
    return () => {
      alive = false;
      timers.forEach((timer) => clearTimeout(timer));
    };
  }, [key]);
}
