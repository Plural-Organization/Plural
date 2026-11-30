import { Button, Chip, Dropdown, Label } from "@heroui/react";
import { ArrowsLeftRight, DotsThree, Link as LinkIcon, UserPlus } from "@phosphor-icons/react";
import { label, type Command, type Participant, type Projection } from "@plural/client";
import { cx } from "../../lib/cx";
import { PersonAvatar } from "../PersonAvatar";
import { Section } from "./Section";
import styles from "./Sidebar.module.css";

interface PeopleProps {
  projection: Projection;
  isHost: boolean;
  send: (command: Command) => void;
  onInvite: (role: "participant" | "viewer") => void;
  /** The host chose to hand its seat to this person. */
  onHandover: (person: Participant) => void;
}

function order(a: Participant, b: Participant): number {
  return Number(b.role === "host") - Number(a.role === "host") || Number(b.connected) - Number(a.connected) || a.name.localeCompare(b.name);
}

// What the host can do with one person. It opens from their picture or from the dots beside their name.
function PersonMenu({ person, canHandOver, send, onHandover, children }: { person: Participant; canHandOver: boolean; send: (command: Command) => void; onHandover: (person: Participant) => void; children: React.ReactNode }) {
  return (
    <Dropdown>
      {children}
      <Dropdown.Popover>
        <Dropdown.Menu
          onAction={(key) => {
            if (key === "handover") {
              onHandover(person);
              return;
            }
            send(key === "remove" ? { type: "participant.revoke", participant_id: person.id } : { type: "participant.set_role", participant_id: person.id, role: person.role === "viewer" ? "participant" : "viewer" });
          }}
        >
          {canHandOver ? (
            <Dropdown.Item id="handover" textValue="Hand over the host">
              <ArrowsLeftRight size={16} />
              <Label>Hand over the host</Label>
            </Dropdown.Item>
          ) : null}
          <Dropdown.Item id="role" textValue="Change role">
            <Label>{person.role === "viewer" ? "Let them prompt" : "Make a viewer"}</Label>
          </Dropdown.Item>
          <Dropdown.Item id="remove" textValue="Remove" variant="danger">
            <Label>Remove from the room</Label>
          </Dropdown.Item>
        </Dropdown.Menu>
      </Dropdown.Popover>
    </Dropdown>
  );
}

export function People({ projection, isHost, send, onInvite, onHandover }: PeopleProps) {
  const state = projection.state;
  // The seat can go to someone who is here and may write, while no other offer stands.
  const canHandOver = (person: Participant) => isHost && state.handover === null && person.role === "participant" && person.connected;
  return (
    <Section title="in the room" tour="people">
      <ul className={styles.people}>
        {Object.values(state.participants)
          .sort(order)
          .map((person) => {
            const typing = projection.typing.has(person.id) && person.id !== projection.meId;
            return (
              <li key={person.id} className={cx(styles.person, !person.connected && styles.away)}>
                {isHost && person.role !== "host" ? (
                  <PersonMenu person={person} canHandOver={canHandOver(person)} send={send} onHandover={onHandover}>
                    <Button isIconOnly size="sm" variant="ghost" className="rounded-full p-0" aria-label={`${person.name}: hand over the host, change the role, remove`}>
                      <PersonAvatar seed={person.name} />
                    </Button>
                  </PersonMenu>
                ) : (
                  <PersonAvatar seed={person.name} />
                )}
                <span className={styles.name}>
                  {label(state, person)}
                  {person.id === projection.meId ? <span className="muted"> (you)</span> : null}
                  {state.helpers?.[person.id] ? (
                    <span className={styles.lends} title="The agent can hand them a task; it runs on their computer">
                      lends {state.helpers[person.id]!.agent}
                      {Object.values(state.delegations ?? {}).some((task) => task.to === person.id && task.status === "working") ? " · on a task" : ""}
                    </span>
                  ) : null}
                </span>
                {typing ? (
                  <span className={styles.typing}>typing…</span>
                ) : person.role === "host" ? (
                  <Chip size="sm" variant="soft" color="accent">
                    <Chip.Label>Host</Chip.Label>
                  </Chip>
                ) : (
                  <span className={cx(styles.role, "cap")}>{person.role}</span>
                )}
                {isHost && person.role !== "host" ? (
                  <PersonMenu person={person} canHandOver={canHandOver(person)} send={send} onHandover={onHandover}>
                    <Button isIconOnly size="sm" variant="ghost" aria-label={`Manage ${person.name}`}>
                      <DotsThree size={18} weight="bold" />
                    </Button>
                  </PersonMenu>
                ) : null}
              </li>
            );
          })}
      </ul>
      {isHost ? (
        <div className={styles.actions}>
          <Button size="sm" variant="tertiary" onPress={() => onInvite("participant")}>
            <LinkIcon size={15} />
            Room link
          </Button>
          <Button size="sm" variant="ghost" onPress={() => onInvite("viewer")}>
            <UserPlus size={15} />
            Viewer invite
          </Button>
        </div>
      ) : null}
    </Section>
  );
}
