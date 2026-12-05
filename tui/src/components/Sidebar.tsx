import { label, participantName, type Participant, type Projection } from "@plural/client";
import { useState, type ReactNode } from "react";
import { colorFor, theme } from "@plural/engine/theme";
import { briefAgent } from "../lib/agent";
import { truncate } from "../lib/wrap";
import type { SpaceRow } from "../spaces";
import type { InboxItem } from "./Inbox";
import { Spinner, useElapsed } from "./Spinner";
import { UpdateDot } from "./UpdateDot";
import type { UpdateState } from "../update";

export const SIDEBAR_WIDTH = 30;

function Section({ title, count, children }: { title: string; count?: number; children?: ReactNode }) {
  return (
    <box flexDirection="column" marginBottom={1}>
      <text selectable={false} fg={theme.muted}>
        <b>{title.toUpperCase()}</b>
        <span fg={theme.dim}>{count !== undefined ? `  ${count}` : ""}</span>
      </text>
      {children}
    </box>
  );
}

function ParticipantRow({ participant, name, me, typing }: { participant: Participant; name: string; me: boolean; typing: boolean }) {
  const online = participant.connected;
  return (
    <box flexDirection="row">
      <text selectable={false} fg={online ? colorFor(participant.id) : theme.dim}>{online ? "● " : "○ "}</text>
      <text selectable={false} fg={online ? theme.text : theme.dim}>{me ? <b>{name}</b> : name}</text>
      <text selectable={false} fg={theme.dim}>
        {me ? " (you)" : ""}
        {participant.role === "host" ? "  host" : participant.role === "viewer" ? "  view" : ""}
      </text>
      {typing ? <text selectable={false} fg={theme.accent}>  typing…</text> : null}
    </box>
  );
}

const STATUS_MARK = { running: "●", waiting: "◆", idle: "○" } as const;

function SpacesSection({ rows, name, error, onOpen, onShare, onLeave }: { rows: SpaceRow[]; name: string; error: string | null; onOpen?: (id: string) => void; onShare?: () => void; onLeave?: { label: string; press: () => void } }) {
  return (
    <box flexDirection="column" flexGrow={1} minHeight={0}>
      <text selectable={false} fg={theme.muted} flexShrink={0} marginLeft={1}>
        <b>{`spaces · ${truncate(name, 12)}`.toUpperCase()}</b>
        <span fg={theme.dim}>{`  ${rows.length}`}</span>
      </text>
      {/* The list takes the room that is left and scrolls; the session on screen carries the accent bar. */}
      <scrollbox flexGrow={1} flexShrink={1} minHeight={0} scrollbarOptions={{ showArrows: false, trackOptions: { foregroundColor: theme.line, backgroundColor: theme.panel } }}>
      {rows.map((row) => {
        const color = row.offline ? theme.line : row.status === "running" ? theme.ok : row.status === "waiting" ? theme.warn : theme.dim;
        return (
          <box
            key={row.id}
            flexDirection="column"
            flexShrink={0}
            border={["left"]}
            borderStyle="heavy"
            borderColor={row.active ? theme.accent : theme.panel}
            backgroundColor={row.active ? theme.bubble : undefined}
            onMouseDown={() => onOpen?.(row.id)}
          >
            <text selectable={false}>
              <span fg={color}>{STATUS_MARK[row.status]} </span>
              <span fg={row.mine || row.active ? theme.text : colorFor(row.title)}>
                <b>{truncate(row.title, 14)}</b>
              </span>
              <span fg={theme.dim}>{row.mine ? " (you)" : ""}</span>
              <span fg={color}>{row.status === "idle" ? "" : `  ${row.status}`}</span>
              <span fg={theme.dim}>{row.viewers > 0 ? `  👁 ${row.viewers}` : ""}</span>
              <span fg={theme.warn}>{row.clash ? "  ⚠" : ""}</span>
            </text>
            <text selectable={false} fg={row.active ? theme.muted : theme.dim}>  {truncate(row.detail, SIDEBAR_WIDTH - 9)}</text>
            {row.warning !== null ? (
              <text selectable={false} fg={theme.warn} wrapMode="word">
                {"  ⚠ "}
                {row.warning}
              </text>
            ) : null}
          </box>
        );
      })}
      </scrollbox>
      <box flexDirection="column" flexShrink={0} paddingLeft={1}>
        {onShare ? <PanelButton onPress={onShare}>{(hover) => (hover ? "▸ share my host" : "+ share my host")}</PanelButton> : null}
        {rows.length <= 1 && error === null ? <text selectable={false} fg={theme.dim}>nobody else is sharing a session yet</text> : null}
        {error !== null ? (
          <text selectable={false} fg={theme.warn} wrapMode="word">
            team offline: {error}
          </text>
        ) : null}
        {onLeave ? <PanelButton onPress={onLeave.press}>{(hover) => (hover ? `▸ ${onLeave.label}` : `× ${onLeave.label}`)}</PanelButton> : null}
      </box>
    </box>
  );
}

interface SidebarProps {
  spaces?: SpaceRow[];
  teamName?: string | null;
  teamError?: string | null;
  onOpenSpace?: (id: string) => void;
  onSettings: () => void;
  onInvite?: () => void;
  onShare?: () => void;
  onLeaveTeam?: { label: string; press: () => void };
  update?: UpdateState | null;
  projection: Projection;
  room: string;
  inbox: InboxItem[];
  running: boolean;
  status: string;
}

function Divider() {
  return (
    <text selectable={false} fg={theme.line} flexShrink={0} wrapMode="none">
      {"─".repeat(SIDEBAR_WIDTH - 1)}
    </text>
  );
}

function PanelButton({ onPress, children }: { onPress: () => void; children: (hover: boolean) => ReactNode }) {
  const [hover, setHover] = useState(false);
  return (
    <box onMouseDown={onPress} onMouseOver={() => setHover(true)} onMouseOut={() => setHover(false)}>
      <text selectable={false} fg={hover ? theme.accent : theme.muted}>{children(hover)}</text>
    </box>
  );
}

function ActionRow({ onInvite, onSettings, update }: { onInvite?: () => void; onSettings: () => void; update?: UpdateState | null }) {
  return (
    <box flexDirection="row" justifyContent="space-between" flexShrink={0}>
      {onInvite ? <PanelButton onPress={onInvite}>{() => "+ invite"}</PanelButton> : <text selectable={false}> </text>}
      <PanelButton onPress={onSettings}>
        {() => (
          <>
            {update?.phase === "ready" ? (
              <>
                <UpdateDot />{" "}
              </>
            ) : null}
            menu
          </>
        )}
      </PanelButton>
    </box>
  );
}

export function Sidebar({ projection, room: _room, inbox, running, status, spaces, teamName, teamError, onOpenSpace, onSettings, onInvite, onShare, onLeaveTeam, update }: SidebarProps) {
  const state = projection.state;
  const elapsed = useElapsed(running);
  const rank = (participant: Participant): number =>
    participant.id === projection.meId ? 0 : participant.role === "host" ? 1 : participant.connected ? 2 : 3;
  const people = Object.values(state.participants).sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
  const online = people.filter((participant) => participant.connected).length;
  const inTeam = Boolean(teamName);
  const isHost = projection.me?.role === "host";
  return (
    <box width={SIDEBAR_WIDTH} flexShrink={0} flexDirection="column" backgroundColor={theme.panel} border={["left"]} borderColor={theme.line}>
      <box flexGrow={1} flexBasis={0} minHeight={0} flexDirection="column" paddingX={2} paddingY={1}>
        {/* People, the agent, the inbox and the queue scroll together when the panel is short; the buttons stay put. */}
        <scrollbox flexGrow={1} flexShrink={1} minHeight={0} scrollbarOptions={{ showArrows: false, trackOptions: { foregroundColor: theme.line, backgroundColor: theme.panel } }}>
        <Section title="participants" count={online}>
          {people.map((participant) => (
            <ParticipantRow
              key={participant.id}
              participant={participant}
              name={label(state, participant)}
              me={participant.id === projection.meId}
              typing={projection.typing.has(participant.id) && participant.id !== projection.meId}
            />
          ))}
        </Section>
        <Section title="agent">
          <text selectable={false} fg={theme.text}>{truncate(briefAgent(projection.agentLabel || "agent"), SIDEBAR_WIDTH - 4)}</text>
          <text selectable={false}>
            {running ? <Spinner color={theme.accent} /> : <span fg={theme.dim}>○</span>}
            <span fg={running ? theme.accent : theme.dim}>{running ? ` working ${elapsed}s` : " idle"}</span>
          </text>
          {running ? <text selectable={false} fg={brief(status) === "needs approval" ? theme.warn : theme.muted}>{truncate(brief(status), SIDEBAR_WIDTH - 4)}</text> : null}
          {state.mcp.length > 0 ? (
            <text selectable={false} fg={theme.dim}>
              mcp{" "}
              <span fg={state.mcp.some((server) => server.status === "failed") ? theme.warn : theme.text}>
                {state.mcp.filter((server) => server.status === "ready").length}/{state.mcp.length}
              </span>
              {` · ${state.mcp.reduce((sum, server) => sum + server.tools, 0)} tools`}
            </text>
          ) : null}
          {state.plugin_lines.map((line) => (
            <text selectable={false} key={line.plugin} fg={theme.dim}>
              {truncate(line.plugin, 10)} <span fg={theme.text}>{truncate(line.text, SIDEBAR_WIDTH - 15)}</span>
            </text>
          ))}
        </Section>
        {inbox.length > 0 ? (
          <Section title="needs you" count={inbox.length}>
            {inbox.slice(0, 4).map((item) =>
              item.kind === "join" ? (
                <box key={item.id} flexDirection="column">
                  <text selectable={false} fg={theme.warn}>+ {truncate(item.request.name, SIDEBAR_WIDTH - 8)}</text>
                  <text selectable={false} fg={theme.dim}>  wants to join</text>
                </box>
              ) : item.kind === "briefing" ? (
                <box key={item.id} flexDirection="column">
                  <text selectable={false} fg={theme.warn}>✉ {truncate(item.request.name, SIDEBAR_WIDTH - 8)}</text>
                  <text selectable={false} fg={theme.dim}>  wants a briefing</text>
                </box>
              ) : item.kind === "access" ? (
                <box key={item.id} flexDirection="column">
                  <text selectable={false} fg={theme.warn}>✎ {truncate(item.request.name, SIDEBAR_WIDTH - 8)}</text>
                  <text selectable={false} fg={theme.dim}>  wants to write</text>
                </box>
              ) : item.kind === "approval" ? (
                <box key={item.id} flexDirection="column">
                  <text selectable={false} fg={theme.warn}>! {truncate(`${item.approval.call.name} ${item.approval.call.subject}`, SIDEBAR_WIDTH - 8)}</text>
                  <text selectable={false} fg={theme.dim}>  from {nameOf(projection, item.approval.provenance.initiator_id)}</text>
                </box>
              ) : item.kind === "peer" ? (
                <box key={item.id} flexDirection="column">
                  <text selectable={false} fg={theme.warn}>? {item.request.name}'s session asks</text>
                  <text selectable={false} fg={theme.dim}>  {truncate(item.request.text, SIDEBAR_WIDTH - 8)}</text>
                </box>
              ) : item.kind === "plan" ? (
                <text selectable={false} key={item.id} fg={theme.info}>
                  ⏸ the plan is ready to start
                </text>
              ) : item.kind === "handover" ? (
                <box key={item.id} flexDirection="column">
                  <text selectable={false} fg={theme.warn}>⇄ the host is offered to you</text>
                  <text selectable={false} fg={theme.dim}>  y takes it, n declines</text>
                </box>
              ) : (
                <box key={item.id} flexDirection="column">
                  <text selectable={false} fg={theme.warn}>? {nameOf(projection, item.proposal.author_id)} proposes</text>
                  <text selectable={false} fg={theme.dim}>  {truncate(item.proposal.text, SIDEBAR_WIDTH - 8)}</text>
                </box>
              ),
            )}
          </Section>
        ) : null}
        {state.queue.length > 0 ? (
          <Section title="queue" count={state.queue.length}>
            {state.queue.slice(0, 3).map((entry, index) => (
              <box key={entry.prompt_id} flexDirection="column">
                <text selectable={false}>
                  <span fg={theme.dim}>{index + 1} </span>
                  <span fg={colorFor(entry.author_id)}>{truncate(nameOf(projection, entry.author_id), 14)}</span>
                  {entry.delivery === "follow_up" ? <span fg={theme.dim}>  after</span> : null}
                </text>
                <text selectable={false} fg={theme.text}>  {truncate(entry.text.replace(/\s+/g, " "), SIDEBAR_WIDTH - 8)}</text>
              </box>
            ))}
            {state.queue.length > 3 ? <text selectable={false} fg={theme.dim}>  +{state.queue.length - 3} more</text> : null}
          </Section>
        ) : null}
        </scrollbox>
        {update?.phase === "ready" ? <text selectable={false} fg={theme.accent}>update {update.version} ready</text> : null}
        <ActionRow onInvite={isHost ? onInvite : undefined} onSettings={onSettings} update={update} />
      </box>
      {inTeam ? (
        <>
          <Divider />
          <box flexGrow={1} flexBasis={0} minHeight={0} flexDirection="column" paddingLeft={1} paddingRight={2} paddingY={1}>
            <SpacesSection rows={spaces ?? []} name={teamName ?? ""} error={teamError ?? null} onOpen={onOpenSpace} onShare={onShare} onLeave={onLeaveTeam} />
          </box>
        </>
      ) : null}
    </box>
  );
}

function nameOf(projection: Projection, participantId: string): string {
  return participantName(projection.state, participantId);
}

function brief(status: string): string {
  const text = status.replace(/^…\s*/, "");
  return text === "waiting for host approval" ? "needs approval" : text;
}
