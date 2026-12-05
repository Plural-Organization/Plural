// Watches selections inside [data-quotable] and offers to quote them in the composer.
import { useEffect, useState } from "react";
import { QuoteIcon } from "lucide-react";
import { t } from "~/i18n";

interface Spot {
  text: string;
  top: number;
  left: number;
}

const MAX_CHARS = 4000;

export function QuoteButton({ enabled, onQuote }: { enabled: boolean; onQuote: (text: string) => void }) {
  const [spot, setSpot] = useState<Spot | null>(null);

  useEffect(() => {
    const update = () => {
      const selection = window.getSelection();
      const text = selection?.toString() ?? "";
      if (!selection || selection.isCollapsed || selection.rangeCount === 0 || text.trim() === "") return setSpot(null);
      const range = selection.getRangeAt(0);
      const node = range.commonAncestorContainer;
      const element = node instanceof Element ? node : node.parentElement;
      if (!element?.closest("[data-quotable]")) return setSpot(null);
      const rect = range.getBoundingClientRect();
      if (rect.bottom < 0 || rect.top > window.innerHeight) return setSpot(null);
      setSpot({ text: text.slice(0, MAX_CHARS), top: Math.max(8, rect.top - 40), left: Math.min(Math.max(8, rect.left + rect.width / 2), window.innerWidth - 8) });
    };
    // Scrolling moves the selection, so the button follows it instead of vanishing.
    document.addEventListener("selectionchange", update);
    window.addEventListener("scroll", update, true);
    window.addEventListener("resize", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      window.removeEventListener("scroll", update, true);
      window.removeEventListener("resize", update);
    };
  }, []);

  if (spot === null || !enabled) return null;
  const quote = () => {
    onQuote(spot.text);
    window.getSelection()?.removeAllRanges();
    setSpot(null);
  };
  return (
    <button
      type="button"
      className="fixed z-50 flex -translate-x-1/2 items-center gap-1.5 rounded-full bg-foreground px-3.5 py-1.5 text-xs font-medium whitespace-nowrap text-background shadow-lg transition-colors hover:bg-foreground/85"
      style={{ top: spot.top, left: spot.left }}
      // Quote on press, before the click can move focus or clear the selection; a keyboard click still works.
      onMouseDown={(event) => {
        if (event.button !== 0) return;
        event.preventDefault();
        quote();
      }}
      onClick={quote}
    >
      <QuoteIcon className="size-3" /> {t("Quote")}
    </button>
  );
}
