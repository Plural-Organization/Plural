import { LOGO_ROWS } from "~/lib/logo-grid";

// Plural's pixel logo as one bare mark in the current text colour; each row's runs merge into one rect.
const RUNS = LOGO_ROWS.flatMap((row, y) => [...row.matchAll(/#+/g)].map((m) => `M${m.index} ${y}h${m[0].length}v1h-${m[0].length}z`)).join("");
const W = Math.max(...LOGO_ROWS.map((row) => row.length));
const H = LOGO_ROWS.length;

export function LogoMark({ className = "" }: { className?: string }) {
  return (
    <svg viewBox={`0 0 ${W} ${H}`} aria-hidden="true" shapeRendering="crispEdges" className={className}>
      <path d={RUNS} fill="currentColor" />
    </svg>
  );
}
