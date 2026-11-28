import { ToggleButton, ToggleButtonGroup, type Key } from "@heroui/react";
import type { Command, GuestAgent as Mode } from "@plural/client";
import { Section } from "./Section";

// Whose AI answers a guest: the host's agent, or the one the guest lends from their computer.
export function GuestAgent({ mode, isHost, lenders, send }: { mode: Mode; isHost: boolean; lenders: number; send: (command: Command) => void }) {
  return (
    <Section title="whose agent">
      {isHost ? (
        <ToggleButtonGroup
          size="sm"
          selectionMode="single"
          disallowEmptySelection
          aria-label="Whose agent answers guests"
          selectedKeys={new Set<Key>([mode])}
          onSelectionChange={(keys) => {
            const next = [...keys][0] as Mode | undefined;
            if (next !== undefined && next !== mode) send({ type: "session.set_guest_agent", mode: next });
          }}
        >
          <ToggleButton id="host">Host's</ToggleButton>
          <ToggleButton id="own">
            <ToggleButtonGroup.Separator />
            Their own
          </ToggleButton>
        </ToggleButtonGroup>
      ) : null}
      <p className="muted">
        <span className="cap">
          {mode === "host" ? "guests' prompts run on the host's agent" : `guests who lend an agent use their own${lenders === 0 ? "; nobody lends one yet" : ""}`}
        </span>
      </p>
    </Section>
  );
}
