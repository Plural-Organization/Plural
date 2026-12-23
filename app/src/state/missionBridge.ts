// Ties the app's lists of sessions to the mission store, and the store to the menu bar icon.
import { callText, displayName, parseLink, type JoinLink } from "@plural/client";
import { useEffect, useMemo } from "react";
import { t, useLang } from "~/i18n";
import { warningsOf } from "~/lib/approvals";
import { shell, folderName, type Hosted, type SavedSession, type TrayItem } from "~/platform";
import { connectLink, type Joined } from "./joined";
import { joinedTitle } from "./joinedTitle";
import { setTargets, useMission, type Card, type Target } from "./mission";

function titleOf(sessions: SavedSession[], room: string): string {
  const raw = sessions.find((entry) => entry.room === room)?.title ?? "";
  return !raw || raw.startsWith("(no prompt") ? t("New session") : raw;
}

/** A joined room is watched only with a pass: an invite may work only once, and the room's link rings at the host's door. */
export function watchLink(entry: Joined): JoinLink | null {
  const { back, ...link } = connectLink(entry);
  const token = back ?? link.token;
  return token === null ? null : { ...link, token, invite: null, join: null };
}

/** One line for each approval, question and knock that waits for this person: the tray's and the title bar's. */
export function waitingItems(cards: Card[]): TrayItem[] {
  return cards.flatMap((card): TrayItem[] => [
    ...card.approvals.map((approval): TrayItem => {
      const [line = "", ...more] = approval.folder ? [approval.folder.folder] : callText(approval.call).split("\n");
      const asks = approval.folder
        ? t("{who} wants to open {folder}", { who: card.title, folder: line })
        : t("{who} wants to run {what}", { who: card.title, what: `${displayName(approval.call.name)}: ${line}${more.length > 0 ? " …" : ""}`.replace(/: $/, "") });
      const label = approval.askedBy === null ? asks : `${asks} · ${t("{who}'s prompt started this run", { who: approval.askedBy })}`;
      return { room: card.room, id: approval.id, kind: "approval", label, folder: approval.folder !== null, whole: more.length === 0 && warningsOf(approval).length === 0 };
    }),
    ...card.questions.map((question): TrayItem => ({ room: card.room, id: question.id, kind: "question", label: t("{who} asks: {question}", { who: card.title, question: question.items[0].question }), folder: false, whole: true })),
    ...card.joins.map((request): TrayItem => ({ room: card.room, id: request.id, kind: "join", label: t("{name} wants to join {who}", { name: request.name, who: card.title }), folder: false, whole: true })),
  ]);
}

export function useMissionTargets({ hosted, joined, sessions, me }: { hosted: Hosted[]; joined: Joined[]; sessions: SavedSession[]; me: string }): Card[] {
  const language = useLang();
  const targets = useMemo<Target[]>(() => {
    const updated = (room: string) => {
      const iso = sessions.find((entry) => entry.room === room)?.updated_at;
      return iso ? new Date(iso).getTime() : 0;
    };
    const mine = hosted.flatMap((entry): Target[] => {
      try {
        const link = parseLink(entry.hostLink);
        return [{ room: entry.room, kind: "hosted", link: () => link, name: me || "host", title: titleOf(sessions, entry.room), place: folderName(entry.folder), updatedAt: updated(entry.room) }];
      } catch {
        return [];
      }
    });
    const theirs = joined
      .filter((entry) => !hosted.some((item) => item.room === entry.room))
      .map((entry): Target => ({
        room: entry.room,
        kind: "joined",
        link: () => watchLink(entry),
        name: entry.name || me || "guest",
        title: joinedTitle(entry),
        place: entry.host ?? "",
        updatedAt: entry.seenAt,
      }));
    return [...mine, ...theirs];
  }, [hosted, joined, sessions, me, language]);
  useEffect(() => setTargets(targets), [targets]);

  const cards = useMission();
  const payload = useMemo(() => {
    const items = waitingItems(cards);
    return {
      items,
      strings: {
        allow: t("Allow once"),
        allowRead: t("Allow reading"),
        reject: t("Reject"),
        open: t("Open the session"),
        openPlural: t("Open Plural"),
        mission: t("Mission control"),
        quick: t("Quick prompt"),
        nothing: t("Nothing waiting for you"),
        waiting: items.length === 1 ? t("1 thing waits for you") : t("{count} things wait for you", { count: String(items.length) }),
        quit: t("Quit Plural"),
      },
    };
  }, [cards, language]);
  const key = JSON.stringify(payload);
  useEffect(() => {
    try {
      shell().setTray(payload);
    } catch {
      // Outside the app there is no tray.
    }
  }, [key]);
  return cards;
}
