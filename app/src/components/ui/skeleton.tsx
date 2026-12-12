// Placeholders for what is still loading: one look for all of them, quiet in light and dark, and
// still when the person asked for less motion. They show only after a short wait and stay a moment
// once shown, so a quick answer never flashes one.
import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { cn } from "~/lib/utils";
import { t } from "~/i18n";

/** One grey block, sized by its classes (or `style`). Decorative: the region around it speaks. */
export function Skeleton({ className, style }: { className?: string; style?: CSSProperties }) {
  return <div aria-hidden className={cn("skeleton", className)} style={style} />;
}

/**
 * Whether a placeholder should be on screen for `loading`: not before `delay` ms of waiting, and
 * once shown, for at least `minimum` ms, so it does not blink.
 */
export function useLoadingVisible(loading: boolean, delay = 120, minimum = 300): boolean {
  const [shownAt, setShownAt] = useState<number | null>(null);
  const [visible, setVisible] = useState(false);
  useEffect(() => {
    if (loading) {
      if (visible) return;
      const timer = setTimeout(() => {
        setShownAt(Date.now());
        setVisible(true);
      }, delay);
      return () => clearTimeout(timer);
    }
    if (!visible) return;
    const left = Math.max(0, minimum - (Date.now() - (shownAt ?? 0)));
    const timer = setTimeout(() => setVisible(false), left);
    return () => clearTimeout(timer);
  }, [loading, visible, delay, minimum, shownAt]);
  return visible;
}

/** The region that is loading: `aria-busy`, and the words for a screen reader. */
export function LoadingRegion({ loading, children, className, label }: { loading: boolean; children: ReactNode; className?: string; label?: string }) {
  return (
    <div aria-busy={loading} className={className}>
      {loading ? <span className="sr-only" role="status">{label ?? t("Loading…")}</span> : null}
      {children}
    </div>
  );
}

/** Shows `placeholder` while `loading` (after the delay), else `children`. */
export function WhenLoaded({ loading, placeholder, children, delay, minimum }: { loading: boolean; placeholder: ReactNode; children: ReactNode; delay?: number; minimum?: number }) {
  const visible = useLoadingVisible(loading, delay, minimum);
  return <>{loading || visible ? (visible ? placeholder : null) : children}</>;
}

/** Rows of text lines and avatars, the shape of a conversation that is not here yet. */
export function FeedSkeleton({ rows = 4, className }: { rows?: number; className?: string }) {
  return (
    <div className={cn("mx-auto flex w-full max-w-(--chat-content-max-width) flex-col gap-5 px-(--workspace-gutter) pt-5 pb-6", className)} aria-busy="true">
      <span className="sr-only" role="status">{t("Loading…")}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className={cn("flex flex-col gap-2", index % 2 === 0 ? "items-end" : "items-start")}>
          {index % 2 === 0 ? (
            <Skeleton className="h-9 w-[46%] rounded-2xl" />
          ) : (
            <>
              <Skeleton className="h-3.5 w-[88%] rounded-full" />
              <Skeleton className="h-3.5 w-[72%] rounded-full" />
              <Skeleton className="h-3.5 w-[54%] rounded-full" />
            </>
          )}
        </div>
      ))}
    </div>
  );
}

/** Rows of a list that is not here yet: an icon or avatar and a line or two beside it. */
export function ListSkeleton({ rows = 4, avatar = false, lines = 2, className, label }: { rows?: number; avatar?: boolean; lines?: 1 | 2; className?: string; label?: string }) {
  return (
    <div className={cn("flex flex-col gap-1", className)} aria-busy="true">
      <span className="sr-only" role="status">{label ?? t("Loading…")}</span>
      {Array.from({ length: rows }, (_, index) => (
        <div key={index} className="flex items-center gap-2.5 px-2 py-1.5">
          <Skeleton className={cn("shrink-0", avatar ? "size-7 rounded-full" : "size-4 rounded-md")} />
          <div className="flex min-w-0 flex-1 flex-col gap-1.5">
            <Skeleton className="h-3 rounded-full" style={{ width: `${72 - ((index * 17) % 30)}%` }} />
            {lines === 2 ? <Skeleton className="h-2.5 rounded-full" style={{ width: `${44 - ((index * 11) % 18)}%` }} /> : null}
          </div>
        </div>
      ))}
    </div>
  );
}
