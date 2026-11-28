import type { Command, HandoverView, SessionState } from "@plural/client";
import { useState } from "react";
import { copyText } from "../../lib/clipboard";
import { cx } from "../../lib/cx";
import { takeoverCommand } from "../../lib/takeover";
import { Action } from "./Action";
import styles from "./Inbox.module.css";

interface HandoverCardProps {
  offer: HandoverView;
  state: SessionState;
  /** The room's address with this person's own token; null before they are in. */
  address: string | null;
  send: (command: Command) => void;
}

// The host's seat is offered to this person. A browser cannot run the host (the agent runs on a computer), and the offer is
// to this browser's seat, so the card hands out the command that takes it from here, with this seat's own link.
export function HandoverCard({ offer, state, address, send }: HandoverCardProps) {
  const [copied, setCopied] = useState<boolean | null>(null);
  const host = Object.values(state.participants).find((person) => person.role === "host");
  const command = address === null ? null : takeoverCommand(address);
  return (
    <div className={cx(styles.card, styles.join)}>
      <div className={styles.head}>
        <span>
          <b>{host?.name ?? "The host"}</b> offers you the host of this room
        </span>
      </div>
      <p className={styles.why}>
        The conversation and the room link stay as they are; the agent would then work on your computer, with your model key. To take it, run the copied command in a terminal, in the folder the agent should work in. Then open the host link it prints: this tab is signed out. The command carries your own access to the room, so do not share it.
      </p>
      {copied === false && command !== null ? <p className={styles.subject}>{command}</p> : null}
      <div className={styles.actions}>
        {command === null ? null : (
          <Action tone="primary" onPress={() => void copyText(command).then(setCopied)}>
            {copied ? "copied" : "copy command"}
          </Action>
        )}
        <Action hint="n" onPress={() => send({ type: "host.handover_answer", accept: false })}>decline</Action>
      </div>
    </div>
  );
}
