import type { SyntaxStyle } from "@opentui/core";
import { useRenderer } from "@opentui/react";
import { memo, useMemo, type ReactNode } from "react";
import { codeBlockRenderer } from "../code";
import type { FeedItem, Tone } from "../feed";
import { bodyLines, displayName, kindOf, lastLine, metaOf, oneLine } from "../lib/tools";
import { truncate } from "../lib/wrap";
import { colorFor, theme } from "@plural/engine/theme";
import { collapseText } from "@plural/client";
import type { Run } from "../steps";
import { DiffView } from "./DiffView";
import { Spinner, useElapsed } from "./Spinner";

// Read at draw time: the palette changes when the theme does.
const tones = (): Record<Tone, { color: string; mark: string }> => ({
  dim: { color: theme.dim, mark: "·" },
  ok: { color: theme.ok, mark: "✓" },
  warn: { color: theme.warn, mark: "!" },
  danger: { color: theme.danger, mark: "✗" },
  accent: { color: theme.accent, mark: "◆" },
});

// A dotted bar marks what people say to each other; a solid one marks what goes to the agent.
const DOTTED = { topLeft: "┊", topRight: "┊", bottomLeft: "┊", bottomRight: "┊", horizontal: "┊", vertical: "┊", topT: "┊", bottomT: "┊", leftT: "┊", rightT: "┊", cross: "┊" };

const table = () => ({ widthMode: "content", cellPaddingY: 0, borderStyle: "rounded", borderColor: theme.line }) as const;

function BannerSection({ title, children }: { title: string; children: ReactNode }) {
  return (
    <box flexDirection="column" marginBottom={1}>
      <text fg={theme.dim}>{title.toUpperCase()}</text>
      {children}
    </box>
  );
}

function BannerRow({ label, children }: { label: string; children: ReactNode }) {
  return (
    <box flexDirection="row">
      <box width={9} flexShrink={0}>
        <text fg={theme.text}>{label}</text>
      </box>
      <box flexGrow={1} flexShrink={1}>
        {children}
      </box>
    </box>
  );
}

const KEYS: readonly (readonly [string, string])[] = [
  ["/help", "commands"],
  ["esc", "stop the agent"],
  ["ctrl+o", "tool details"],
  ["ctrl+c", "twice to quit"],
];

export function Banner({ item, compact }: { item: Extract<FeedItem, { kind: "banner" }>; compact: boolean }) {
  if (compact) {
    return (
      <box marginBottom={1}>
        <text fg={theme.dim}>
          Plural v{item.version}
          {item.guestLink || item.teamLink ? " · /invite shows the link" : ""} · /help
        </text>
      </box>
    );
  }
  return (
    <box flexDirection="column" border borderStyle="rounded" borderColor={theme.line} title={` Plural  v${item.version} `} titleColor={theme.text} backgroundColor={theme.panel} paddingX={2} paddingY={1} marginBottom={1}>
      {item.guestLink || item.teamLink ? (
        <BannerSection title="invite">
          {item.guestLink ? (
            <BannerRow label="room">
              <text fg={theme.text} wrapMode="char">
                plural join "{item.guestLink}"
              </text>
            </BannerRow>
          ) : null}
          {item.teamLink ? (
            <BannerRow label="team">
              <text fg={theme.text} wrapMode="char">
                {item.teamLink}
              </text>
            </BannerRow>
          ) : null}
        </BannerSection>
      ) : null}
      <BannerSection title="keys">
        {KEYS.map(([key, what]) => (
          <BannerRow key={key} label={key}>
            <text fg={theme.muted}>{what}</text>
          </BannerRow>
        ))}
      </BannerSection>
    </box>
  );
}

export const pinId = (id: string): string => `user-${id}`;
export const feedId = (id: string): string => `feed-${id}`;

export function PinnedPrompt({ item, width, onJump }: { item: Extract<FeedItem, { kind: "user" }>; width: number; onJump: () => void }) {
  const color = colorFor(item.participantId);
  const first = item.text.split("\n")[0] ?? "";
  const room = Math.max(10, width - item.name.length - item.role.length - 16);
  return (
    <box position="absolute" top={1} left={0} width="100%" zIndex={10} paddingX={1} border={["left"]} borderStyle="heavy" borderColor={color} backgroundColor={theme.bubble} onMouseDown={onJump}>
      <text wrapMode="none">
        <span fg={color}>
          <b>{item.name}</b>
        </span>
        <span fg={theme.dim}> {item.role} · </span>
        <span fg={theme.text}>{truncate(first, room)}</span>
        <span fg={theme.dim}>{"  ↑ jump"}</span>
      </text>
    </box>
  );
}

const BRIEFING_LINES = 30;

export function BriefingCard({ item, expanded, onToggle, onCopy, onGive }: { item: Extract<FeedItem, { kind: "briefing" }>; expanded: boolean; onToggle: () => void; onCopy: (text: string) => void; onGive: () => void }) {
  const long = item.text.split("\n").length > BRIEFING_LINES;
  const view = long && !expanded ? collapseText(item.text, BRIEFING_LINES) : { text: item.text, hidden: 0 };
  return (
    <box flexDirection="column" marginBottom={1} border={["left"]} borderStyle="heavy" borderColor={theme.info} backgroundColor={theme.bubble} paddingX={1} paddingY={1}>
      <text>
        <span fg={theme.info}>
          <b>✉ answer from {item.from}</b>
        </span>
        <span fg={theme.dim}>
          {item.update ? " · update" : ""} · as of event {item.asOf}
        </span>
      </text>
      <text fg={theme.text} wrapMode="word">
        {view.text}
      </text>
      {long ? (
        <box onMouseDown={() => onToggle()}>
          <text fg={theme.accent}>{expanded ? "▴ show less" : `▾ ${view.hidden} more lines · click or ctrl+o to expand`}</text>
        </box>
      ) : null}
      <box flexDirection="row">
        <box onMouseDown={() => onCopy(item.text)}>
          <text fg={theme.accent}>copy</text>
        </box>
        <text fg={theme.dim}>  ·  </text>
        <box onMouseDown={onGive}>
          <text fg={theme.accent}>give to my agent</text>
        </box>
        <text fg={theme.dim}>  ·  /ask @{item.from} --update refreshes it</text>
      </box>
    </box>
  );
}

export function ShownCard({ item, expanded, onToggle, onCopy }: { item: Extract<FeedItem, { kind: "shown" }>; expanded: boolean; onToggle: () => void; onCopy: (text: string) => void }) {
  const long = item.text.split("\n").length > BRIEFING_LINES;
  const view = long && !expanded ? collapseText(item.text, BRIEFING_LINES) : { text: item.text, hidden: 0 };
  return (
    <box flexDirection="column" marginBottom={1} border={["left"]} borderStyle="heavy" borderColor={theme.accent} backgroundColor={theme.panel} paddingX={1} paddingY={1}>
      <text>
        <span fg={theme.accent}>
          <b>◆ {item.title}</b>
        </span>
        <span fg={theme.dim}> · from /{item.command} · only you see this</span>
      </text>
      <text fg={theme.text} wrapMode="word">
        {view.text}
      </text>
      {long ? (
        <box onMouseDown={() => onToggle()}>
          <text fg={theme.accent}>{expanded ? "▴ show less" : `▾ ${view.hidden} more lines · click or ctrl+o to expand`}</text>
        </box>
      ) : null}
      <box onMouseDown={() => onCopy(item.text)}>
        <text fg={theme.accent}>copy</text>
      </box>
    </box>
  );
}

const SOLO: Run = { startId: "", first: true, last: true, count: 1, added: 0, removed: 0, failed: 0, hidden: false, earlier: 0 };

export type Queued = "steer" | "follow_up" | null;

export function UserCard({ item, queued, expanded, onToggle }: { item: Extract<FeedItem, { kind: "user" }>; queued: Queued; expanded: boolean; onToggle: () => void }) {
  const color = colorFor(item.participantId);
  return (
    <box id={pinId(item.id)} flexDirection="column" marginBottom={1} border={["left"]} borderStyle="heavy" borderColor={color} backgroundColor={theme.bubble} paddingX={1} paddingY={1}>
      <text>
        <span fg={color}>
          <b>{item.name}</b>
        </span>
        <span fg={theme.dim}>
          {"  "}
          {item.role} · to agent
          {item.via ? ` · via /${item.via}` : ""}
          {item.viaProposal ? " · approved by host" : ""}
        </span>
      </text>
      <text fg={theme.text} wrapMode="word">{item.text}</text>
      {item.full ? (
        <box flexDirection="column" onMouseDown={onToggle}>
          <text fg={theme.accent}>{expanded ? "▴ hide what the agent got" : `▸ the agent got the full text from /${item.via ?? "plugin"} · click or ctrl+o`}</text>
          {expanded ? <text fg={theme.dim} wrapMode="word">{item.full}</text> : null}
        </box>
      ) : null}
      {queued ? (
        <text fg={theme.warn}>
          ⧗ queued · <span fg={theme.dim}>{queued === "steer" ? "the agent reads it after its current step" : "sent when the run ends"}</span>
        </text>
      ) : null}
    </box>
  );
}

export function ChatCard({ item }: { item: Extract<FeedItem, { kind: "chat" }> }) {
  const color = colorFor(item.authorId);
  const direct = item.to !== null;
  const head = direct
    ? item.mine
      ? `you → ${item.toName ?? "someone"}`
      : `${item.name} → you`
    : item.mine
      ? "you · to the room"
      : `${item.name} · to the room`;
  const forYou = (direct && !item.mine) || item.mentioned;
  const mark = item.mentioned ? theme.accent : direct ? theme.warn : color;
  return (
    <box flexDirection="column" marginBottom={1} border={["left"]} customBorderChars={DOTTED} borderColor={mark} backgroundColor={forYou ? theme.you : theme.bubble} paddingX={1} paddingY={1}>
      <text>
        <span fg={mark}>✉ </span>
        <span fg={direct ? theme.warn : color}>
          <b>{head}</b>
        </span>
        <span fg={theme.dim}>
          {direct ? " · private, the agent does not see it" : item.agentSees ? " · the agent reads it" : " · the agent does not see it"}
          {item.mentioned && !direct ? " · mentions you" : ""}
        </span>
      </text>
      <text fg={theme.text} wrapMode="word">{item.text}</text>
    </box>
  );
}

const REPLY_LINES = 40;

interface AssistantProps {
  item: Extract<FeedItem, { kind: "assistant" }>;
  syntax: SyntaxStyle;
  expanded: boolean;
  onToggle: () => void;
}

export function AssistantCard({ item, syntax, expanded, onToggle }: AssistantProps) {
  const renderer = useRenderer();
  const renderNode = useMemo(() => codeBlockRenderer(renderer), [renderer]);
  if (item.streaming && item.text.trim() === "") {
    return null;
  }
  const long = !item.streaming && item.text.split("\n").length > REPLY_LINES;
  const view = long && !expanded ? collapseText(item.text, REPLY_LINES) : { text: item.text, hidden: 0 };
  return (
    <box flexDirection="row" marginBottom={1}>
      {/* A box that cannot shrink: a margin on the text is squeezed away when the first line is longer than the row. */}
      <box width={2} flexShrink={0}>
        <text fg={theme.text}>⏺</text>
      </box>
      <box flexDirection="column" flexGrow={1} flexShrink={1}>
        <markdown content={view.text} syntaxStyle={syntax} streaming={item.streaming} renderNode={renderNode} tableOptions={table()} />
        {long ? (
          <box onMouseDown={() => onToggle()}>
            <text fg={theme.accent}>{expanded ? "▴ show less" : `▾ ${view.hidden} more lines · click or ctrl+o to expand`}</text>
          </box>
        ) : null}
      </box>
    </box>
  );
}

const EXPANDED_LINES = 40;
const LIVE_LINES = 15;
const DIFF_LINES = 60;
const DIFF_PREVIEW = 14;

function trimLines(lines: string[], limit: number): { shown: string; more: number } {
  return { shown: lines.slice(0, limit).join("\n"), more: Math.max(0, lines.length - limit) };
}

function Body({ item, onCopy, limit, expanded }: { item: Extract<FeedItem, { kind: "tool" }>; onCopy: (text: string) => void; limit: number; expanded: boolean }) {
  const kind = kindOf(item.call.name);
  const failed = item.status === "failed";
  const running = item.status === "running";
  if (item.diff !== null && !running && (kind === "edit" || kind === "write")) {
    return (
      <box flexDirection="column">
        <DiffView diff={item.diff} path={item.call.subject} limit={limit} />
        {expanded ? (
          <box alignSelf="flex-end" onMouseDown={() => onCopy(item.diff ?? "")}>
            <text fg={theme.dim}>copy</text>
          </box>
        ) : null}
      </box>
    );
  }
  const lines = running ? bodyLines(item.live).slice(-LIVE_LINES) : bodyLines(item.output);
  const trimmed = running ? { shown: lines.join("\n"), more: 0 } : trimLines(lines, EXPANDED_LINES);
  return (
    <box flexDirection="column">
      {kind === "bash" ? <text fg={theme.accent}>$ {item.call.subject}</text> : null}
      {trimmed.shown !== "" ? (
        <text fg={failed ? theme.danger : theme.muted} wrapMode="char">
          {trimmed.shown}
        </text>
      ) : (
        <text fg={theme.dim}>{running ? "waiting for output…" : "no output"}</text>
      )}
      {trimmed.more > 0 ? <text fg={theme.dim}>… +{trimmed.more} more lines</text> : null}
      {!running && lines.length > 0 ? (
        <box alignSelf="flex-end" onMouseDown={() => onCopy(`${kind === "bash" ? `$ ${item.call.subject}\n` : ""}${lines.join("\n")}`)}>
          <text fg={theme.dim}>copy</text>
        </box>
      ) : null}
    </box>
  );
}

interface ToolCardProps {
  item: Extract<FeedItem, { kind: "tool" }>;
  expanded: boolean;
  onToggle: () => void;
  onRun: () => void;
  onCopy: (text: string) => void;
  width: number;
  run: Run;
}

function summary(run: Run): string {
  const parts = [`${run.count} steps`];
  if (run.added + run.removed > 0) {
    parts.push(`+${run.added} −${run.removed}`);
  }
  if (run.failed > 0) {
    parts.push(`${run.failed} failed`);
  }
  return parts.join(" · ");
}

const ERROR_LINES = 4;

export function ToolCard({ item, expanded, onToggle, onRun, onCopy, width, run }: ToolCardProps) {
  const running = item.status === "running";
  const failed = item.status === "failed";
  const elapsed = useElapsed(running);
  if (run.hidden) {
    return null;
  }
  const name = displayName(item.call.name);
  const kind = kindOf(item.call.name);
  const meta = running
    ? `${elapsed}s`
    : metaOf({ name, tool: item.call.name, status: item.status, subject: item.call.subject, output: item.output, diff: item.diff, live: item.live });
  const peek = running ? lastLine(item.live) : "";
  const inner = width - 2;
  const fixed = name.length + meta.length + 12;
  const subject = truncate(oneLine(item.call.subject), Math.max(0, inner - fixed - (peek ? 24 : 0)));
  const room = Math.max(0, inner - fixed - subject.length - 3);
  const diffShown = !running && item.diff !== null && (kind === "edit" || kind === "write");
  const errorTail = failed && !expanded && !diffShown ? bodyLines(item.output).slice(-ERROR_LINES) : [];
  return (
    <box flexDirection="column" backgroundColor={theme.panel} paddingX={1} marginBottom={run.last ? 1 : 0}>
      {run.earlier > 0 ? (
        <box onMouseDown={() => onRun()}>
          <text fg={theme.accent}>▸ {run.earlier} earlier steps · click to show</text>
        </box>
      ) : null}
      <box flexDirection="row" onMouseDown={() => onToggle()}>
        <text wrapMode="none">
          {running ? <Spinner color={theme.info} /> : <span fg={failed ? theme.danger : theme.ok}>⏺</span>}
          <span> </span>
          <span fg={theme.text}>
            <b>{name}</b>
          </span>
          <span fg={theme.dim}>(</span>
          <span fg={theme.muted}>{subject}</span>
          <span fg={theme.dim}>)</span>
          {meta ? <span fg={failed ? theme.danger : theme.dim}> · {meta}</span> : null}
          {peek && room > 8 ? <span fg={theme.dim}> · {truncate(peek, room)}</span> : null}
        </text>
      </box>
      {expanded || diffShown ? (
        <box flexDirection="row" marginLeft={2} marginBottom={diffShown && !expanded ? 0 : 1} onMouseDown={() => onToggle()}>
          <text fg={theme.dim}>⎿ </text>
          <box flexDirection="column" flexGrow={1} flexShrink={1}>
            <Body item={item} onCopy={onCopy} limit={expanded ? DIFF_LINES : DIFF_PREVIEW} expanded={expanded} />
          </box>
        </box>
      ) : errorTail.length > 0 ? (
        <box flexDirection="row" marginLeft={2} onMouseDown={() => onToggle()}>
          <text fg={theme.dim}>⎿ </text>
          <text fg={theme.danger} wrapMode="char">
            {errorTail.join("\n")}
          </text>
        </box>
      ) : null}
      {run.last && run.count > 1 ? <text fg={theme.dim}>{summary(run)}</text> : null}
    </box>
  );
}

export function NoticeCard({ item }: { item: Extract<FeedItem, { kind: "notice" }> }) {
  if (item.action === "done") {
    return (
      <box marginBottom={1}>
        <text fg={theme.dim}>✻ {item.text}</text>
      </box>
    );
  }
  const tone = tones()[item.tone];
  return (
    <box flexDirection="row" marginBottom={item.text.includes("\n") ? 1 : 0}>
      <text fg={tone.color}>{tone.mark} </text>
      <text fg={item.tone === "dim" ? theme.dim : theme.text}>{item.text}</text>
    </box>
  );
}

interface ViewProps {
  item: FeedItem;
  syntax: SyntaxStyle;
  width: number;
  expanded: boolean;
  queued?: Queued;
  run?: Run;
  started: boolean;
  onToggle: (id: string) => void;
  onCopy: (text: string) => void;
  onGive: (item: Extract<FeedItem, { kind: "briefing" }>) => void;
}

export function FeedItemView({ item, syntax, width, expanded, queued = null, run = SOLO, started, onToggle, onCopy, onGive }: ViewProps) {
  switch (item.kind) {
    case "banner":
      return <Banner item={item} compact={started} />;
    case "user":
      return <UserCard item={item} queued={queued} expanded={expanded} onToggle={() => onToggle(item.id)} />;
    case "chat":
      return <ChatCard item={item} />;
    case "assistant":
      return <AssistantCard item={item} syntax={syntax} expanded={expanded} onToggle={() => onToggle(item.id)} />;
    case "tool":
      return <ToolCard item={item} expanded={expanded} onToggle={() => onToggle(item.id)} onRun={() => onToggle(`run:${run.startId}`)} onCopy={onCopy} width={width} run={run} />;
    case "notice":
      return <NoticeCard item={item} />;
    case "briefing":
      return <BriefingCard item={item} expanded={expanded} onToggle={() => onToggle(item.id)} onCopy={onCopy} onGive={() => onGive(item)} />;
    case "shown":
      return <ShownCard item={item} expanded={expanded} onToggle={() => onToggle(item.id)} onCopy={onCopy} />;
  }
}

interface RowProps extends ViewProps {
  /** A blank line above: the entry follows a one-line notice, which leaves none below itself. */
  gap: boolean;
  /** A search hit; `active` is the hit the search stands on. */
  marked: boolean;
  active: boolean;
}

function sameRun(a: Run | undefined, b: Run | undefined): boolean {
  return a === b || (a !== undefined && b !== undefined && (Object.keys(a) as (keyof Run)[]).every((key) => a[key] === b[key]));
}

// One entry of the conversation. Drawn again only when something it shows changed, so a streaming reply
// does not redraw the whole history on every frame.
export const FeedRow = memo(
  function FeedRow({ marked, active, gap, ...view }: RowProps) {
    return (
      <box
        id={feedId(view.item.id)}
        flexDirection="column"
        flexShrink={0}
        marginTop={gap ? 1 : 0}
        paddingLeft={marked ? 0 : 1}
        {...(marked ? { border: ["left"] as ["left"], borderStyle: active ? ("heavy" as const) : ("single" as const), borderColor: active ? theme.warn : theme.line } : {})}
      >
        <FeedItemView {...view} />
      </box>
    );
  },
  (before, after) =>
    sameRun(before.run, after.run) &&
    (Object.keys(after) as (keyof RowProps)[]).every((key) => key === "run" || before[key] === after[key]),
);
