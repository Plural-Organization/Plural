// Other people's selections, drawn over the text they selected, with their name above the first line.
// Draws over the anchors inside the parent, which must be positioned.
import { rangeOf, type TextSelection } from "@plural/client";
import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import { colorFor } from "~/lib/colors";

export interface Selector {
  id: string;
  name: string;
  selection: TextSelection;
}

interface Box {
  key: string;
  id: string;
  name: string | null;
  top: number;
  left: number;
  width: number;
  height: number;
}

export function SelectionLayer({ selectors, version }: { selectors: Selector[]; version: unknown }) {
  const layer = useRef<HTMLDivElement>(null);
  const [boxes, setBoxes] = useState<Box[]>([]);
  const [tick, setTick] = useState(0);

  useLayoutEffect(() => {
    const host = layer.current?.parentElement;
    if (!host) return;
    const remeasure = () => setTick((value) => value + 1);
    const observer = new ResizeObserver(remeasure);
    observer.observe(host);
    // A code block scrolls sideways inside the host, which moves the text under the boxes.
    host.addEventListener("scroll", remeasure, true);
    return () => {
      observer.disconnect();
      host.removeEventListener("scroll", remeasure, true);
    };
  }, []);

  useLayoutEffect(() => {
    const host = layer.current?.parentElement;
    if (!host) return;
    if (selectors.length === 0) {
      setBoxes((current) => (current.length === 0 ? current : []));
      return;
    }
    const origin = host.getBoundingClientRect();
    const next: Box[] = [];
    for (const selector of selectors) {
      const anchor = host.querySelector<HTMLElement>(`[data-anchor="${CSS.escape(selector.selection.anchor)}"]`);
      const range = anchor ? rangeOf(anchor, selector.selection.start, selector.selection.end) : null;
      if (range === null) continue;
      [...range.getClientRects()]
        .filter((rect) => rect.width > 0 && rect.height > 0)
        .forEach((rect, index) => {
          next.push({ key: `${selector.id}:${index}`, id: selector.id, name: index === 0 ? selector.name : null, top: rect.top - origin.top + host.scrollTop, left: rect.left - origin.left + host.scrollLeft, width: rect.width, height: rect.height });
        });
    }
    setBoxes(next);
  }, [selectors, version, tick]);

  return (
    <div ref={layer} className="pointer-events-none absolute start-0 top-0 z-[1] size-0 select-none" aria-hidden="true">
      {boxes.map((box) => (
        <div key={box.key} className="absolute rounded-[2px] bg-[color-mix(in_srgb,var(--who)_26%,transparent)]" style={{ top: box.top, left: box.left, width: box.width, height: box.height, "--who": colorFor(box.id) } as CSSProperties}>
          {box.name ? <span className="absolute -start-px bottom-full mb-px rounded-[4px_4px_4px_0] bg-(--who) px-[5px] text-[10px] leading-[1.4] font-semibold whitespace-nowrap text-[#14141a]">{box.name}</span> : null}
        </div>
      ))}
    </div>
  );
}
