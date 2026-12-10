// An edge to drag a panel wider or narrower: invisible until the pointer finds it, then a thin bar,
// as in Plural's web client. The width is remembered per panel.
import { useCallback, useEffect, useRef, useState } from "react";
import { t } from "~/i18n";
import { cn } from "~/lib/utils";

export function useStoredWidth(key: string, initial: number, min: number, max: number): [number, (width: number) => void] {
  const [width, setWidth] = useState(() => {
    try {
      const saved = Number(localStorage.getItem(key));
      return saved >= min && saved <= max ? saved : initial;
    } catch {
      return initial;
    }
  });
  const set = useCallback(
    (next: number) => {
      const clamped = Math.round(Math.min(max, Math.max(min, next)));
      setWidth(clamped);
      try {
        localStorage.setItem(key, String(clamped));
      } catch {
        // The width still applies until the window closes.
      }
    },
    [key, min, max],
  );
  return [width, set];
}

/** `side` is where the panel is: a handle on a left panel's right edge grows it to the right. */
export function ResizeHandle({ side, width, onWidth, className }: { side: "left" | "right"; width: number; onWidth: (width: number) => void; className?: string }) {
  const start = useRef<{ x: number; width: number } | null>(null);
  const [dragging, setDragging] = useState(false);

  useEffect(() => {
    if (!dragging) return;
    const move = (event: PointerEvent) => {
      if (start.current === null) return;
      const delta = event.clientX - start.current.x;
      onWidth(start.current.width + (side === "left" ? delta : -delta));
    };
    const up = () => {
      start.current = null;
      setDragging(false);
      document.documentElement.removeAttribute("data-resizing");
    };
    window.addEventListener("pointermove", move);
    window.addEventListener("pointerup", up);
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerup", up);
    };
  }, [dragging, onWidth, side]);

  return (
    <div
      role="separator"
      // Named for a screen reader; the arrow keys move it.
      aria-label={side === "left" ? t("Resize the sidebar") : t("Resize the side panel")}
      aria-orientation="vertical"
      aria-valuenow={width}
      tabIndex={0}
      onPointerDown={(event) => {
        event.preventDefault();
        start.current = { x: event.clientX, width };
        setDragging(true);
        document.documentElement.setAttribute("data-resizing", "");
      }}
      onDoubleClick={() => onWidth(side === "left" ? 256 : 304)}
      onKeyDown={(event) => {
        if (event.key === "ArrowLeft") onWidth(width + (side === "left" ? -16 : 16));
        if (event.key === "ArrowRight") onWidth(width + (side === "left" ? 16 : -16));
      }}
      className={cn("group/resize absolute inset-y-0 z-20 w-2 cursor-col-resize touch-none outline-none phone:hidden [-webkit-app-region:no-drag]", side === "left" ? "-end-1" : "-start-1", className)}
    >
      <span
        className={cn(
          "absolute inset-y-0 start-1/2 w-px -translate-x-1/2 bg-primary opacity-0 transition-opacity duration-200 group-hover/resize:opacity-60 group-focus-visible/resize:opacity-100",
          dragging && "opacity-100",
        )}
      />
    </div>
  );
}
