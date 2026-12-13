import { Popover } from "@base-ui/react/popover";
import { useState } from "react";

/** The reactions offered on a message. */
export const QUICK = ["👍", "❤️", "😂", "🎉", "👀", "🔥", "✅", "🙏", "😮", "😢", "🚀", "💯"];

/** The emoji offered for a custom status: what people are doing, then how they feel. */
export const STATUS_EMOJI = [
  "💬", "🎯", "🧠", "💻", "🛠️", "🐛", "🚀", "🔥",
  "📅", "🗣️", "🎧", "📚", "✍️", "🔍", "🧪", "📦",
  "☕", "🍔", "🏠", "🚗", "✈️", "🏝️", "🤒", "😴",
  "🙂", "😎", "🤔", "🥳", "😤", "🫠", "🙏", "❤️",
];

export function EmojiPicker({ onPick, children, emojis = QUICK, columns = 6, side = "top" }: { onPick: (emoji: string) => void; children: React.ReactElement; emojis?: readonly string[]; columns?: number; side?: "top" | "bottom" }) {
  const [open, setOpen] = useState(false);
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger render={children} />
      <Popover.Portal>
        <Popover.Positioner side={side} align="end" sideOffset={6} className="z-[130]">
          <Popover.Popup className="dropdown-glass grid gap-0.5 rounded-xl p-1.5 shadow-[0_18px_44px_-18px_rgb(0_0_0/80%)] outline-none" style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}>
            {emojis.map((emoji) => (
              <button
                key={emoji}
                type="button"
                className="flex size-8 items-center justify-center rounded-lg text-lg outline-none hover:bg-accent focus-visible:bg-accent"
                onClick={() => {
                  setOpen(false);
                  onPick(emoji);
                }}
              >
                {emoji}
              </button>
            ))}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}
