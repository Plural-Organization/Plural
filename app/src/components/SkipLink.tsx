// The first stop of the Tab key: it takes the keyboard past the sidebar, which holds dozens of stops.
import { useEffect, useRef } from "react";
import { t } from "~/i18n";
import { shell } from "~/platform";

export function SkipLink() {
  const tabbing = useRef(false);
  useEffect(() => {
    const down = (event: KeyboardEvent) => (tabbing.current = event.key === "Tab" && !event.metaKey && !event.ctrlKey && !event.altKey);
    const done = () => (tabbing.current = false);
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", done, true);
    window.addEventListener("blur", done);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", done, true);
      window.removeEventListener("blur", done);
    };
  }, []);
  return (
    <a
      href="#main"
      // Below the title bar, where a Mac draws the window's buttons over the page.
      className="sr-only z-[200] rounded-lg bg-popover text-sm text-popover-foreground shadow-lg focus:not-sr-only focus:fixed focus:start-3 focus:top-12 focus:px-3 focus:py-2 focus:outline-2 focus:outline-primary"
      onFocus={(event) => {
        // The window can give the page the keyboard by focusing its first stop, which is this one, though nobody pressed
        // Tab: seen when docked developer tools closed. In a browser Tab can come from the address bar, unseen by the page.
        if (shell().kind !== "desktop" || tabbing.current) return;
        const before = event.relatedTarget;
        if (before instanceof HTMLElement) before.focus({ preventScroll: true });
        else event.currentTarget.blur();
      }}
      onClick={(event) => {
        event.preventDefault();
        // The open session's box when there is one, else the page itself.
        const main = document.getElementById("main");
        const box = [...(main?.querySelectorAll<HTMLElement>("textarea, [contenteditable=true]") ?? [])].find((item) => item.offsetParent !== null && item.closest("[inert]") === null);
        (box ?? main)?.focus();
      }}
    >
      {t("Skip to main content")}
    </a>
  );
}
