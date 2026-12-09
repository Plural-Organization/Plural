// The inbox is heard (ADR 0026): a sound and a system alert when something arrives. The Alerts setting turns both off.
import { useEffect, useRef } from "react";
import { t } from "~/i18n";
import { beep } from "~/lib/alert";
import type { Inbox } from "./hub";
import { arrivals } from "./inbox";
import { notify, preferences } from "./preferences";

export function useInboxAlerts(inbox: Inbox | null, onOpen: () => void): void {
  const before = useRef<Set<string> | null>(null);
  useEffect(() => {
    if (inbox === null) {
      before.current = null;
      return;
    }
    const { fresh, ids } = arrivals(before.current, inbox.items, Date.now());
    before.current = ids;
    const [first] = fresh;
    if (first === undefined || preferences().notify === "off") return;
    // One sound however many came, and heard with the window in front too, where no system alert shows.
    beep();
    const from = inbox.members[first.organization_id]?.find((member) => member.account_id === first.from_account)?.name ?? first.from_account;
    if (fresh.length === 1) notify(from, first.text.slice(0, 200), onOpen, true);
    else notify("Plural", t("{count} new in your inbox", { count: String(fresh.length) }), onOpen, true);
  }, [inbox]);
}
