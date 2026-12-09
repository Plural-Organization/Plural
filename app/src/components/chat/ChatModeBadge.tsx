// The composer's note on who the agent answers. The host can switch it for this session here;
// everyone else just sees "@plrl" when plain messages are team chat.
import { AGENT_MENTION, inMentionMode, type Command, type SessionState } from "@plural/client";
import { cn, sentenceCase } from "~/lib/utils";
import { AtSignIcon, MessagesSquareIcon } from "lucide-react";
import { t } from "~/i18n";
import { Button } from "../ui/button";
import { Tip } from "../ui/tip";
import { Menu, MenuGroup, MenuGroupLabel, MenuPopup, MenuRadioGroup, MenuRadioItem, MenuTrigger } from "../ui/menu";

export function ChatModeBadge({ state, isHost, send }: { state: SessionState; isHost: boolean; send: (command: Command) => void }) {
  const mention = inMentionMode(state);
  const tag = `@${AGENT_MENTION.label}`;
  const title = mention ? t("Only messages with {tag} go to the agent; the rest is team chat", { tag }) : t("Every message goes to the agent");
  // The label drops out when the composer is narrow; the icon and the tooltip still say it.
  const face = mention ? (
    <>
      <AtSignIcon className="size-3 -me-0.5" />
      {AGENT_MENTION.label}
    </>
  ) : (
    <>
      <MessagesSquareIcon className="size-3" />
      <span className="hidden truncate @2xl/composer:inline">{sentenceCase(t("every message"))}</span>
    </>
  );
  if (!isHost)
    return mention ? (
      <Tip label={title} side="top">
        <span className="inline-flex shrink-0 items-center gap-0.5 px-1">{face}</span>
      </Tip>
    ) : null;
  return (
    <Menu>
      <Tip label={title} side="top">
        <MenuTrigger render={<Button size="xs" variant="ghost-muted" className={cn("min-w-0 shrink-[3] gap-1", !mention && "max-@2xl/composer:w-6 max-@2xl/composer:px-0")} aria-label={t("Who the agent answers")} />}>{face}</MenuTrigger>
      </Tip>
      <MenuPopup align="start">
        <MenuGroup>
          <MenuGroupLabel>{t("Who the agent answers here")}</MenuGroupLabel>
          <MenuRadioGroup value={state.chat_mode} onValueChange={(value) => send({ type: "session.set_chat_mode", mode: value as "mention" | "all" })}>
            <MenuRadioItem value="all" closeOnClick>{t("Every message")}</MenuRadioItem>
            <MenuRadioItem value="mention" closeOnClick>{t("Only messages with {tag}", { tag })}</MenuRadioItem>
          </MenuRadioGroup>
        </MenuGroup>
      </MenuPopup>
    </Menu>
  );
}
