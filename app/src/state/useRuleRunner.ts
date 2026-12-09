// The rules a person made for their colleagues' questions, carried out while the app is open on a computer that hosts
// sessions (ADR 0026). A rule only queues the question or has the person's own agent read and draft: nothing is sent.
import { useEffect, useRef } from "react";
import { t } from "~/i18n";
import { hub, type Inbox } from "./hub";
import { keepDraft } from "./inboxDrafts";
import { due, markHandled, useInboxRules, type RuleRoom } from "./inboxRules";
import { startCommand } from "./inbox";
import { draftIn, sendOnce } from "./inboxRun";
import { linkOf, useMission } from "./mission";
import { notify } from "./preferences";

export function useRuleRunner(inbox: Inbox | null, onOpen: () => void): void {
  const rules = useInboxRules();
  const cards = useMission();
  const busy = useRef(new Set<string>());
  useEffect(() => {
    if (inbox === null || rules.length === 0) return;
    // Only sessions this computer hosts and is connected to: a rule never starts one, nor stops one.
    const rooms: RuleRoom[] = cards
      .filter((card) => card.kind === "hosted" && linkOf(card.room) !== null && (card.status === "idle" || card.status === "running"))
      .map((card) => ({ room: card.room, idle: card.status === "idle", lastActivity: card.lastActivity }));
    for (const job of due(inbox.items, rules, rooms, busy.current)) {
      const { item, room, does } = job;
      const link = linkOf(room);
      if (link === null) continue;
      busy.current.add(item.id);
      markHandled(item.id);
      const from = inbox.members[item.organization_id]?.find((member) => member.account_id === item.from_account)?.name ?? item.from_account;
      const work =
        does === "queue"
          ? // The hub's accept is the claim: a second computer with the same rule is refused and does nothing.
            hub()
              .actOnInboxItem(item.id, { verb: "accept" }, crypto.randomUUID())
              .then(() => sendOnce(link, "inbox", startCommand(item, from, "follow_up")))
          : // shortcut: a draft makes no claim on the hub, so two computers with the same rule may both draft; the last kept wins.
            draftIn(link, "inbox", startCommand(item, from, "follow_up", "draft")).then((text) => {
              keepDraft(item.id, text);
              notify(from, t("A draft reply is ready"), onOpen, true);
            });
      void work.catch(() => undefined).finally(() => busy.current.delete(item.id));
    }
  }, [inbox, rules, cards]);
}
