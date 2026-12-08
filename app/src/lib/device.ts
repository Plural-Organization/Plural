// What the page is on. A phone or tablet runs no engine; a phone-sized browser window gets one screen at a
// time. The `phone` class on <html> is the one place that says so: CSS reads it as the `phone:` variant.
import { useEffect, useRef, useSyncExternalStore } from "react";

export const PHONE_QUERY = "(max-width: 767px), (pointer: coarse) and (max-height: 500px)";

/** A phone or tablet: Plural's engine does not run on it, and its keyboard's Enter is a new line. */
export function handheld(device: Pick<Navigator, "userAgent" | "maxTouchPoints"> = navigator): boolean {
  // An iPad says it is a Mac; a Mac has no touch screen.
  return /Android|iPhone|iPad|iPod/.test(device.userAgent) || (/Macintosh/.test(device.userAgent) && device.maxTouchPoints > 1);
}

const phoneListeners = new Set<() => void>();
const isPhone = () => document.documentElement.classList.contains("phone");

/** Called once before the first render, in a browser only: the desktop app's narrow window keeps its layout. */
export function watchPhone(): void {
  const query = window.matchMedia(PHONE_QUERY);
  const view = window.visualViewport;
  // iOS puts its keyboard over the page instead of resizing it, so the app takes the height still seen.
  const fit = () => {
    const root = document.documentElement;
    // A pinch zoom also shrinks the visual viewport; the layout must not follow that.
    if (!isPhone() || view === null || view.scale > 1) return void root.style.removeProperty("--phone-height");
    root.style.setProperty("--phone-height", `${view.height}px`);
    window.scrollTo(0, 0);
  };
  const apply = () => {
    document.documentElement.classList.toggle("phone", query.matches);
    fit();
    phoneListeners.forEach((listener) => listener());
  };
  query.addEventListener("change", apply);
  view?.addEventListener("resize", fit);
  apply();
}

const subscribe = (listener: () => void) => {
  phoneListeners.add(listener);
  return () => void phoneListeners.delete(listener);
};

export function usePhone(): boolean {
  return useSyncExternalStore(subscribe, isPhone);
}

const SCREEN = "plural-screen";

/** What lies over the first screen, topmost last, and the one history entry that catches back for all of it. */
export function backStack(history: Pick<History, "state" | "pushState">) {
  const layers: (() => void)[] = [];
  const arm = () => {
    if (layers.length > 0 && history.state !== SCREEN) history.pushState(SCREEN, "");
  };
  return {
    // "bottom" is for the screen itself: effects run child first, so what is on it may register before it.
    add(close: () => void, place: "top" | "bottom" = "top") {
      if (place === "top") layers.push(close);
      else layers.unshift(close);
      arm();
      // Armed again on removal: back used up the entry, and what is still open needs another.
      // shortcut: closed by anything else, it leaves the entry, so one back press then does nothing.
      return () => {
        layers.splice(layers.indexOf(close), 1);
        arm();
      };
    },
    pop: () => layers.at(-1)?.(),
  };
}

let screens: ReturnType<typeof backStack> | null = null;
function phoneScreens() {
  if (screens === null) {
    screens = backStack(window.history);
    window.addEventListener("popstate", screens.pop);
  }
  return screens;
}

/**
 * On a phone, makes the system's back (Android's button, a swipe) close what is on top instead of leaving the
 * page. Returns the same for an on-screen back button.
 */
export function usePhoneBack(shown: boolean, close: () => void, place?: "bottom"): () => void {
  const phone = usePhone();
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => (phone && shown ? phoneScreens().add(() => latest.current(), place) : undefined), [phone, shown]);
  return () => (window.history.state === SCREEN ? window.history.back() : latest.current());
}
