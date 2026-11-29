import type { Command, PeerRequestView } from "@plural/client";
import { cx } from "../../lib/cx";
import { Action } from "./Action";
import styles from "./Inbox.module.css";

interface PeerAskProps {
  request: PeerRequestView;
  send: (command: Command) => void;
}

// Another session of the team asks this one's agent. Letting it in runs the ask here, under this
// session's rules, and sends the answer back.
export function PeerAsk({ request, send }: PeerAskProps) {
  const decide = (allow: boolean) => send({ type: "peer.decide", request_id: request.id, allow });
  return (
    <div className={cx(styles.card, styles.question)}>
      <div className={styles.head}>
        <span>
          <b>{request.name}</b>'s session{request.from_repo ? <> on <b>{request.from_repo}</b></> : null} asks your agent
        </span>
        <span className="muted">it answers from this repo</span>
      </div>
      <div className={styles.body}>
        <div className={styles.text}>{request.text}</div>
      </div>
      <div className={styles.actions}>
        <Action hint="y" tone="primary" onPress={() => decide(true)}>let it in</Action>
        <Action hint="n" onPress={() => decide(false)}>not now</Action>
      </div>
    </div>
  );
}
