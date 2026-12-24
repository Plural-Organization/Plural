// The inbox is heard (ADR 0026): a sound and a system alert when something arrives, a task offered to this person (ADR 0057) among it. The Alerts setting turns both off.
import { useEffect, useRef } from "react";
import { t } from "~/i18n";
import { beep } from "~/lib/alert";
import type { Inbox } from "./hub";
import { arrivals, newOffers } from "./inbox";
import { notify, preferences } from "./preferences";

export function useInboxAlerts(inbox: Inbox | null, onOpen: () => void, onTask: (id: string) => void): void {
  const before = useRef<Set<string> | null>(null);
  const offered = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (inbox === null) {
      before.current = null;
      offered.current = null;
      return;
    }
    const { fresh, ids } = arrivals(before.current, inbox.items, Date.now());
    before.current = ids;
    const tasks = newOffers(offered.current, inbox.offers);
    offered.current = new Set(inbox.offers.map((task) => task.id));
    const count = fresh.length + tasks.length;
    if (count === 0 || preferences().notify === "off") return;
    // One sound however many came, and heard with the window in front too, where no system alert shows.
    beep();
    const nameOf = (organization: string, account: string) => inbox.members[organization]?.find((member) => member.account_id === account)?.name ?? account;
    const [item] = fresh;
    const [task] = tasks;
    if (count > 1) notify("Plural", t("{count} new in your inbox", { count: String(count) }), onOpen, true);
    else if (item !== undefined) notify(nameOf(item.organization_id, item.from_account), item.text.slice(0, 200), onOpen, true);
    else if (task !== undefined) {
      const channel = inbox.channels[task.channel_id];
      notify(t("{name}: a new task for you", { name: nameOf(task.organization_id, task.offered_by ?? task.created_by) }), channel === undefined ? task.title : `${task.title}\n#${channel}`, () => onTask(task.id), true);
    }
  }, [inbox]);
}
