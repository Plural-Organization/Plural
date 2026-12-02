// Chat apps a session can be reached from, and where the agent's own tools (MCP) live.
// Telegram works today; the others are on the way.
import { siDiscord, siTelegram } from "simple-icons";
import { PlugIcon } from "lucide-react";
import { useState } from "react";
import { t } from "~/i18n";
import type { TelegramStatus } from "~/platform";
import { TelegramDialog } from "../TelegramDialog";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import { Skeleton } from "../ui/skeleton";
import { Page, Row, Section } from "./SettingsKit";

function SlackMark({ size }: { size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size * 0.58} height={size * 0.58} aria-hidden>
      <path fill="#E01E5A" d="M5.04 15.17a2.52 2.52 0 1 1-2.52-2.52h2.52v2.52zm1.27 0a2.52 2.52 0 1 1 5.04 0v6.31a2.52 2.52 0 1 1-5.04 0v-6.31z" />
      <path fill="#36C5F0" d="M8.83 5.04a2.52 2.52 0 1 1 2.52-2.52v2.52H8.83zm0 1.27a2.52 2.52 0 1 1 0 5.04H2.52a2.52 2.52 0 1 1 0-5.04h6.31z" />
      <path fill="#2EB67D" d="M18.96 8.83a2.52 2.52 0 1 1 2.52 2.52h-2.52V8.83zm-1.27 0a2.52 2.52 0 1 1-5.04 0V2.52a2.52 2.52 0 1 1 5.04 0v6.31z" />
      <path fill="#ECB22E" d="M15.17 18.96a2.52 2.52 0 1 1-2.52 2.52v-2.52h2.52zm0-1.27a2.52 2.52 0 1 1 0-5.04h6.31a2.52 2.52 0 1 1 0 5.04h-6.31z" />
    </svg>
  );
}

function Mark({ path, colour, size }: { path: string; colour: string; size: number }) {
  return (
    <svg viewBox="0 0 24 24" width={size * 0.58} height={size * 0.58} fill={colour} aria-hidden>
      <path d={path} />
    </svg>
  );
}

function Tile({ size, children }: { size: number; children: React.ReactNode }) {
  return (
    <span className="inline-flex shrink-0 items-center justify-center rounded-[22%] bg-white ring-1 ring-black/5 dark:ring-white/10" style={{ width: size, height: size }}>
      {children}
    </span>
  );
}

export function telegramSummary(status: TelegramStatus | null): { label: string; tone: "success" | "warning" | "error" | "secondary" } {
  if (status === null || status.state === "off") return { label: status?.hasToken ? "Off" : "Not connected", tone: "secondary" };
  if (status.state === "starting") return { label: "Starting…", tone: "warning" };
  if (status.state === "error") return { label: "Problem", tone: "error" };
  if (status.owners.length === 0) return { label: "Waiting to pair", tone: "warning" };
  return { label: `@${status.bot}`, tone: "success" };
}

/** What the Telegram row says under its name, for each state of the bridge. */
function telegramNote(status: TelegramStatus | null): string {
  if (status === null) return t("Checking the bridge…");
  if (status.state === "error") return status.error ? t("The bot stopped: {reason}", { reason: status.error }) : t("The bot stopped. Open it to reconnect.");
  if (status.state === "starting") return t("Connecting to Telegram…");
  if (status.state === "on" && status.owners.length === 0) return t("Connected. Pair your Telegram account to finish.");
  if (status.state === "on") return status.chats > 0 ? t("{count} chats follow a session. Mention the bot to prompt it; approve with a tap.", { count: status.chats }) : t("Paired. Send /link in a chat to follow a session.");
  return t("Mention the bot in a group to prompt a session; approve the agent with a tap.");
}

export function Connectors({ telegram }: { telegram: TelegramStatus | null }) {
  const [open, setOpen] = useState(false);
  const summary = telegramSummary(telegram);
  const on = telegram?.state === "on";
  return (
    <Page title="Connectors" note="Reach your sessions from the chat apps your team already uses.">
      <Section title="Chat apps">
        <Row
          media={
            <Tile size={36}>
              <Mark path={siTelegram.path} colour={`#${siTelegram.hex}`} size={36} />
            </Tile>
          }
          title="Telegram"
          badge={
            telegram === null ? (
              <Skeleton className="h-5 w-16 rounded-full" />
            ) : (
              <Badge variant={summary.tone} size="sm">
                {summary.label.startsWith("@") ? summary.label : t(summary.label)}
              </Badge>
            )
          }
          note={telegramNote(telegram)}
        >
          <Button size="sm" variant={on || telegram?.state === "error" ? "outline" : "default"} onClick={() => setOpen(true)}>
            {on ? t("Manage") : telegram?.state === "error" ? t("Fix") : telegram?.hasToken ? t("Turn on") : t("Connect")}
          </Button>
        </Row>
        <Row
          dim
          media={
            <Tile size={36}>
              <SlackMark size={36} />
            </Tile>
          }
          title="Slack"
          badge={
            <Badge variant="outline" size="sm">
              {t("Soon")}
            </Badge>
          }
          note="Threads that follow a session, in your workspace."
        />
        <Row
          dim
          media={
            <Tile size={36}>
              <Mark path={siDiscord.path} colour={`#${siDiscord.hex}`} size={36} />
            </Tile>
          }
          title="Discord"
          badge={
            <Badge variant="outline" size="sm">
              {t("Soon")}
            </Badge>
          }
          note="A channel per session for open-source teams."
        />
      </Section>
      <Section title="Tools for the agent">
        <Row
          media={
            <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-foreground/[0.05] text-muted-foreground ring-1 ring-foreground/8">
              <PlugIcon className="size-4" />
            </span>
          }
          title="MCP servers"
          note="Each session keeps its own. Open a session, then MCP in its side panel, to add servers from the store."
        />
      </Section>
      <TelegramDialog open={open} onOpenChange={setOpen} status={telegram} />
    </Page>
  );
}
