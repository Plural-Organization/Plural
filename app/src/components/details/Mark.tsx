// A connector's mark: its own icon, or the first letter of its name on its colour.
import type { Connector } from "~/lib/connectors";
import { cn } from "~/lib/utils";

export function Mark({ connector, size = 40 }: { connector: Connector; size?: number }) {
  const style = { width: size, height: size };
  if (connector.icon) {
    const dark = Number.parseInt(connector.icon.hex, 16) < 0x333333;
    return (
      <span className={cn("inline-flex shrink-0 items-center justify-center rounded-[26%] ring-1 ring-black/5 shadow-[inset_0_1px_1px_rgb(255_255_255/60%)]", dark ? "bg-white text-black" : "bg-white")} style={style}>
        <svg viewBox="0 0 24 24" width={size * 0.55} height={size * 0.55} fill={dark ? "currentColor" : `#${connector.icon.hex}`} aria-hidden>
          <path d={connector.icon.path} />
        </svg>
      </span>
    );
  }
  return (
    <span className="inline-flex shrink-0 items-center justify-center rounded-[26%] font-display font-bold text-black ring-1 ring-black/5" style={{ ...style, background: connector.colour, fontSize: size * 0.42 }}>
      {connector.name.slice(0, 1)}
    </span>
  );
}
