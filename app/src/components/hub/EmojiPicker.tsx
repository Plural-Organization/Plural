import { Popover } from "@base-ui/react/popover";
import { useEffect, useMemo, useState } from "react";
import { t } from "~/i18n";
import { findEmoji, loadEmoji, recentEmoji, usedEmoji, type EmojiGroup } from "~/lib/emoji";
import { STICKERS, type Sticker as StickerData } from "~/lib/stickers";
import { cn } from "~/lib/utils";
import { Sticker } from "./Sticker";

/** The reactions offered on a message. */
export const QUICK = ["👍", "❤️", "😂", "🎉", "👀", "🔥", "✅", "🙏", "😮", "😢", "🚀", "💯"];

/** The emoji offered for a custom status: what people are doing, then how they feel. */
export const STATUS_EMOJI = [
  "💬", "🎯", "🧠", "💻", "🛠️", "🐛", "🚀", "🔥",
  "📅", "🗣️", "🎧", "📚", "✍️", "🔍", "🧪", "📦",
  "☕", "🍔", "🏠", "🚗", "✈️", "🏝️", "🤒", "😴",
  "🙂", "😎", "🤔", "🥳", "😤", "🫠", "🙏", "❤️",
];

const GROUP_NAMES: Record<string, string> = {
  people: "Smileys and people",
  nature: "Animals and nature",
  foods: "Food and drink",
  activity: "Activity",
  places: "Travel and places",
  objects: "Objects",
  symbols: "Symbols",
  flags: "Flags",
};

const CELL = "flex size-8 items-center justify-center rounded-lg text-lg outline-none hover:bg-accent focus-visible:bg-accent";

/** A short list of emoji in a grid: the status picker's own set. */
export function EmojiPicker({ onPick, children, emojis, columns = 6, side = "top", onSticker, returnTo }: { onPick: (emoji: string) => void; children: React.ReactElement; emojis?: readonly string[]; columns?: number; side?: "top" | "bottom"; /** Offers the stickers beside the emoji, and is told the one picked. */ onSticker?: (sticker: StickerData) => void; /** Where the caret goes when it closes; the button that opened it otherwise. */ returnTo?: React.RefObject<HTMLElement | null> }) {
  const [open, setOpen] = useState(false);
  const pick = (emoji: string) => {
    setOpen(false);
    onPick(emoji);
  };
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger render={children} />
      <Popover.Portal>
        <Popover.Positioner side={side} align="end" sideOffset={6} className="z-[130]">
          {emojis ? (
            <Popover.Popup className="dropdown-glass grid gap-0.5 rounded-xl p-1.5 shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)] outline-none" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
              {emojis.map((emoji) => (
                <button key={emoji} type="button" className={CELL} onClick={() => pick(emoji)}>
                  {emoji}
                </button>
              ))}
            </Popover.Popup>
          ) : (
            <Popover.Popup {...(returnTo ? { finalFocus: returnTo } : {})} className="dropdown-glass w-[19.5rem] rounded-xl shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)] outline-none">
              {open ? (
                <Everything
                  onPick={pick}
                  onSticker={
                    onSticker
                      ? (sticker) => {
                          setOpen(false);
                          onSticker(sticker);
                        }
                      : undefined
                  }
                />
              ) : null}
            </Popover.Popup>
          )}
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

/** Every emoji, found by typing, with the ones used lately first; and the stickers, where offered. */
function Everything({ onPick, onSticker }: { onPick: (emoji: string) => void; onSticker?: ((sticker: StickerData) => void) | undefined }) {
  const [groups, setGroups] = useState<EmojiGroup[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<"emoji" | "stickers">("emoji");
  const [recent] = useState(recentEmoji);
  useEffect(() => {
    let alive = true;
    loadEmoji().then(
      (loaded) => alive && setGroups(loaded),
      () => alive && setFailed(true),
    );
    return () => {
      alive = false;
    };
  }, []);
  const found = useMemo(() => (groups && query.trim() !== "" ? findEmoji(groups, query) : null), [groups, query]);
  const pick = (emoji: string) => {
    usedEmoji(emoji);
    onPick(emoji);
  };
  const grid = (items: readonly string[], prefix: string) => (
    <div className="grid grid-cols-8 gap-0.5">
      {items.map((emoji) => (
        <button key={`${prefix}${emoji}`} type="button" className={CELL} onClick={() => pick(emoji)}>
          {emoji}
        </button>
      ))}
    </div>
  );
  return (
    <div className="flex max-h-[22rem] flex-col">
      {onSticker ? (
        <div className="flex gap-1 border-b p-1.5" role="tablist">
          {(["emoji", "stickers"] as const).map((item) => (
            <button key={item} type="button" role="tab" aria-selected={tab === item} onClick={() => setTab(item)} className={cn("h-7 rounded-lg px-2.5 text-xs font-medium outline-none focus-visible:ring-2 focus-visible:ring-ring/50", tab === item ? "bg-accent text-foreground" : "text-muted-foreground hover:text-foreground")}>
              {item === "emoji" ? t("Emoji") : t("Stickers")}
            </button>
          ))}
        </div>
      ) : null}
      {tab === "stickers" && onSticker ? (
        <div className="grid grid-cols-2 gap-1 overflow-y-auto p-1.5">
          {STICKERS.map((sticker) => (
            <button key={sticker.id} type="button" title={sticker.word} onClick={() => onSticker(sticker)} className="flex h-16 items-center justify-center rounded-lg outline-none hover:bg-accent focus-visible:bg-accent">
              <Sticker sticker={sticker} height={44} />
            </button>
          ))}
        </div>
      ) : (
        <>
          <div className="p-1.5 pb-0">
            {/* The first thing in the popup, so typing finds an emoji at once. */}
            <input autoFocus value={query} onChange={(event) => setQuery(event.target.value)} placeholder={t("Find an emoji")} aria-label={t("Find an emoji")} className="h-8 w-full rounded-lg border bg-muted/40 px-2.5 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring/40" />
          </div>
          <div className="min-h-0 flex-1 overflow-y-auto p-1.5">
            {found !== null ? (
              found.length > 0 ? (
                grid(found.map((item) => item.native), "f")
              ) : (
                <p className="px-1 py-6 text-center text-xs text-muted-foreground">{t("No emoji by that name. The search knows English names.")}</p>
              )
            ) : (
              <>
                <Heading>{recent.length > 0 ? t("Used lately") : t("Often used")}</Heading>
                {grid(recent.length > 0 ? recent : QUICK, "r")}
                {groups === null ? (
                  <p className="px-1 py-4 text-center text-xs text-muted-foreground">{failed ? t("The rest of the emoji did not load.") : t("Loading the rest…")}</p>
                ) : (
                  groups.map((group) => (
                    <div key={group.id}>
                      <Heading>{t(GROUP_NAMES[group.id] ?? group.id)}</Heading>
                      {grid(group.items.map((item) => item.native), group.id)}
                    </div>
                  ))
                )}
              </>
            )}
          </div>
        </>
      )}
    </div>
  );
}

function Heading({ children }: { children: React.ReactNode }) {
  return <p className="px-1 pt-2 pb-1 text-2xs font-semibold text-muted-foreground">{children}</p>;
}
