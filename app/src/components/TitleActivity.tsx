// The right end of the title bar: what waits for this person, and the sessions at work or with someone
// else in them, from wherever one is. Nothing is answered here: an approval is allowed where the whole
// command can be read.
import { InboxIcon, UsersIcon } from "lucide-react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";
import { activeSessions, isWorking, type Card } from "~/state/mission";
import { waitingItems } from "~/state/missionBridge";
import { Button } from "./ui/button";
import { Menu, MenuGroup, MenuGroupLabel, MenuItem, MenuPopup, MenuTrigger } from "./ui/menu";
import "./mission.css";

const ROW = "flex-col items-start gap-0.5 py-1.5 sm:text-xs";

export function TitleActivity({ cards, onOpen }: { cards: Card[]; onOpen: (card: Card) => void }) {
  const active = activeSessions(cards);
  const running = active.filter(({ card }) => isWorking(card)).length;
  const connected = active.reduce((sum, { guests }) => sum + guests.length, 0);
  const waiting = waitingItems(cards);
  const waitingLabel = waiting.length === 0 ? t("Nothing waiting for you") : t("{count} waiting for you", { count: String(waiting.length) });
  return (
    <div className="flex items-center gap-1">
      {active.length > 0 ? (
        <Menu>
          <MenuTrigger render={<Button size="xs" variant="ghost-muted" />}>
            {running > 0 ? (
              <>
                <span aria-hidden className="mission-pulse size-1.5 rounded-full bg-success" />
                {t("{count} running", { count: String(running) })}
              </>
            ) : null}
            {connected > 0 ? (
              <span className="flex items-center gap-1" title={t("{count} connected to this computer", { count: String(connected) })}>
                <UsersIcon aria-hidden className="size-3.5" />
                <span aria-hidden>{connected}</span>
                <span className="sr-only">{t("{count} connected to this computer", { count: String(connected) })}</span>
              </span>
            ) : null}
          </MenuTrigger>
          <MenuPopup align="end" className="w-72">
            <MenuGroup>
              <MenuGroupLabel>{t("Active now")}</MenuGroupLabel>
              {active.map(({ card, guests }) => (
                <MenuItem key={card.room} className={ROW} onClick={() => onOpen(card)}>
                  <span className="w-full truncate font-medium">{card.title}</span>
                  <span className="w-full truncate text-muted-foreground">
                    {[
                      card.doing === null ? null : t(card.doing.text, { thing: card.doing.thing }),
                      guests.length > 0 ? t("Connected: {names}", { names: guests.map((person) => person.name).join(", ") }) : null,
                      card.kind === "joined" && card.place ? t("Hosted by {name}", { name: card.place }) : null,
                    ]
                      .filter(Boolean)
                      .join(" · ")}
                  </span>
                </MenuItem>
              ))}
            </MenuGroup>
          </MenuPopup>
        </Menu>
      ) : null}
      <Menu>
        <MenuTrigger
          render={<Button size="xs" variant="ghost-muted" className={cn(waiting.length > 0 && "bg-warning/15 text-warning-foreground")} />}
          title={waitingLabel}
          aria-label={waitingLabel}
        >
          <InboxIcon />
          {waiting.length > 0 ? waitingLabel : null}
        </MenuTrigger>
        <MenuPopup align="end" className="w-80">
          <MenuGroup>
            <MenuGroupLabel>{waiting.length === 0 ? waitingLabel : t("Waiting for you")}</MenuGroupLabel>
            {waiting.map((item) => (
              <MenuItem
                key={item.id}
                className={ROW}
                onClick={() => {
                  const card = cards.find((entry) => entry.room === item.room);
                  if (card) onOpen(card);
                }}
              >
                <span className="line-clamp-3 w-full break-words">{item.label}</span>
              </MenuItem>
            ))}
          </MenuGroup>
        </MenuPopup>
      </Menu>
    </div>
  );
}
