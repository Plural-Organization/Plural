// A sun and light swooshes across the sky, the way a 2000s desktop drew them. The swooshes are blurred, so a canvas with a
// quarter of the window's points shows all there is to see. As moving layers under a blur they took some
// 300 MB of graphics memory on a Retina screen, and the blur was made anew for every frame.
import { useEffect, useRef } from "react";
import { cn } from "~/lib/utils";

const SCALE = 1 / 4;
const BLUR_PX = 14;
// The drawing's own size; it covers the window as a background picture does.
const WIDTH = 1600;
const HEIGHT = 1000;

type Ink = 1 | 2 | 3;

interface Ribbon {
  path: string;
  /** Its colour in the middle and at its right end, where it is clear already; it begins clear too. */
  inks: [from: Ink, middle: Ink, to: Ink];
  middle: number;
  opacity: number;
  /** Seconds one way; it goes there and back. */
  seconds: number;
  back: boolean;
}

const RIBBONS: Ribbon[] = [
  { path: "M-200 620 C 250 380, 620 760, 1000 520 S 1650 300, 1900 460 L1900 560 C 1600 420, 1300 640, 1000 640 S 300 520, -200 760 Z", inks: [1, 1, 2], middle: 0.45, opacity: 1, seconds: 26, back: false },
  { path: "M-200 780 C 300 600, 700 900, 1100 700 S 1700 560, 1900 660 L1900 730 C 1650 660, 1350 800, 1100 790 S 350 720, -200 880 Z", inks: [2, 3, 1], middle: 0.55, opacity: 1, seconds: 34, back: true },
  { path: "M-200 380 C 200 240, 560 460, 900 330 S 1500 150, 1900 280 L1900 320 C 1550 220, 1200 400, 900 390 S 250 330, -200 450 Z", inks: [1, 1, 2], middle: 0.45, opacity: 0.7, seconds: 41, back: false },
];

// The sun breathes: a little larger and brighter, and back.
const BREATH = { seconds: 14, back: false };

/** Where a ribbon is on its way, 0 to 1, `seconds` after the start. */
export function along({ seconds: way, back }: Pick<Ribbon, "seconds" | "back">, seconds: number): number {
  const trip = (seconds / way) % 2;
  const part = trip < 1 ? trip : 2 - trip;
  const eased = (1 - Math.cos(Math.PI * part)) / 2;
  return back ? 1 - eased : eased;
}

export function Ribbons({ still }: { still: boolean }) {
  const ref = useRef<HTMLDivElement>(null);
  const sun = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const box = ref.current;
    const canvas = document.createElement("canvas");
    const context = canvas.getContext("2d");
    if (box === null || context === null) return;
    canvas.className = "absolute inset-0 size-full";
    // Held still they are the box's own picture: a canvas on the page is a layer, and lifts all above it into more.
    if (!still) box.append(canvas);
    // Safari has no blur inside a canvas: there the page blurs the small picture.
    const blurs = "filter" in context;
    if (!blurs) box.style.filter = `blur(${BLUR_PX}px)`;
    const paths = RIBBONS.map((ribbon) => new Path2D(ribbon.path));
    let fills: CanvasGradient[] = [];
    const colours = () => {
      const style = getComputedStyle(box);
      // Read back from the canvas a colour is always #rrggbb, however short the stylesheet wrote it.
      const ink = (number: Ink) => {
        context.fillStyle = "#ffffff";
        context.fillStyle = style.getPropertyValue(`--live-ribbon-${number}`).trim();
        return String(context.fillStyle);
      };
      fills = RIBBONS.map(({ inks: [from, middle, to], middle: at }) => {
        // Across the ribbon's own box, which reaches from -200 to 1900.
        const fill = context.createLinearGradient(-200, 0, 1900, 0);
        fill.addColorStop(0, `${ink(from)}00`);
        fill.addColorStop(at, ink(middle));
        fill.addColorStop(1, `${ink(to)}00`);
        return fill;
      });
    };
    const draw = (seconds: number) => {
      const cover = Math.max(canvas.width / WIDTH, canvas.height / HEIGHT);
      context.setTransform(1, 0, 0, 1, 0, 0);
      context.clearRect(0, 0, canvas.width, canvas.height);
      if (blurs) context.filter = `blur(${BLUR_PX * SCALE}px)`;
      RIBBONS.forEach((ribbon, index) => {
        const way = along(ribbon, seconds);
        const mix = (from: number, to: number) => from + (to - from) * way;
        context.setTransform(cover, 0, 0, cover, (canvas.width - WIDTH * cover) / 2, (canvas.height - HEIGHT * cover) / 2);
        context.transform(1, Math.tan((mix(-1.5, 1.5) * Math.PI) / 180), 0, 1, mix(-0.04, 0.04) * WIDTH, mix(0.02, -0.03) * HEIGHT);
        context.globalAlpha = ribbon.opacity;
        context.fillStyle = fills[index]!;
        context.fill(paths[index]!);
      });
      if (still) {
        box.style.backgroundImage = `url(${canvas.toDataURL()})`;
        return;
      }
      // Moved here and not by the stylesheet, whose animation would have the window drawn 120 times a second.
      // A frame may still come after the page was left.
      const flare = sun.current;
      if (flare === null) return;
      const breath = along(BREATH, seconds);
      flare.style.transform = `scale(${0.94 + 0.12 * breath})`;
      flare.style.opacity = String(0.8 + 0.2 * breath);
    };

    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let seconds = 0;
    let frame = 0;
    let last = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stop = () => {
      clearTimeout(timer);
      cancelAnimationFrame(frame);
    };
    const loop = (stamp: number) => {
      // A few points a second is how fast they drift: twenty frames show all of it. A timer between them, since
      // asking for each of the screen's frames keeps the window awake for all of them.
      timer = setTimeout(() => (frame = requestAnimationFrame(loop)), 45);
      // Stopped for a while, they go on from where they were.
      seconds += Math.min(stamp - last, 100) / 1000;
      last = stamp;
      draw(seconds);
    };
    const sync = () => {
      stop();
      colours();
      draw(seconds);
      // Nothing moves behind a chat, or while the window is not in front.
      if (!motion.matches && !still && !document.hidden && !document.documentElement.hasAttribute("data-unfocused")) frame = requestAnimationFrame(loop);
    };
    // Held still it is one picture for any window, sized to cover it: a new one for each step of a resize
    // would pile up in graphics memory.
    canvas.width = WIDTH * SCALE;
    canvas.height = HEIGHT * SCALE;
    const resize = new ResizeObserver(() => {
      canvas.width = Math.max(1, Math.round(box.clientWidth * SCALE));
      canvas.height = Math.max(1, Math.round(box.clientHeight * SCALE));
      draw(seconds);
    });
    // The theme and the window's focus are written on the root element.
    const root = new MutationObserver(sync);
    root.observe(document.documentElement, { attributes: true, attributeFilter: ["class", "data-unfocused"] });
    document.addEventListener("visibilitychange", sync);
    motion.addEventListener("change", sync);
    sync();
    if (!still) resize.observe(box);
    return () => {
      stop();
      resize.disconnect();
      root.disconnect();
      document.removeEventListener("visibilitychange", sync);
      motion.removeEventListener("change", sync);
      canvas.remove();
      box.style.backgroundImage = "";
    };
  }, [still]);
  return (
    <>
      <div ref={sun} className={cn("live-flare absolute", !still && "will-change-[transform,opacity]")} aria-hidden />
      <div ref={ref} className="live-ribbons absolute inset-0 bg-cover bg-center" aria-hidden />
    </>
  );
}
