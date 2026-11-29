import { Alert, Button, Spinner } from "@heroui/react";
import type { Command, HandoverView } from "@plural/client";

interface HandoverStatusProps {
  offer: HandoverView;
  send: (command: Command) => void;
}

// What the host sees while it has offered its seat: who it waits for, and a way to take the offer back.
export function HandoverStatus({ offer, send }: HandoverStatusProps) {
  return (
    <Alert status="warning" className="mx-auto my-2 w-full max-w-[44rem]">
      <Alert.Indicator>{offer.accepted ? <Spinner size="sm" color="current" /> : undefined}</Alert.Indicator>
      <Alert.Content>
        <Alert.Title>{offer.accepted ? `${offer.name} is taking the host over` : `Waiting for ${offer.name} to take the host over`}</Alert.Title>
        <Alert.Description>
          {offer.accepted
            ? "The session is moving to their computer. Nothing new starts here until it is done, and you stay in the room as a participant."
            : "They have to say yes on their computer. Until then nothing changes, and the offer lapses by itself after five minutes."}
        </Alert.Description>
      </Alert.Content>
      {offer.accepted ? null : (
        <Button size="sm" variant="tertiary" onPress={() => send({ type: "host.handover_cancel" })}>
          Cancel the offer
        </Button>
      )}
    </Alert>
  );
}
