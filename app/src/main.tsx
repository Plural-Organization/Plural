import "./lib/storage";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { DeviceScreen } from "./components/DeviceScreen";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { Problems } from "./components/Problems";
import { ReportDialog } from "./components/ReportDialog";
import { deviceCode } from "./shell/accounts";
import { takeInvite } from "./lib/orgInvite";
import { takePairing } from "./shell/computers";
import { watchPhone } from "./lib/device";
import { watchActive } from "./lib/analytics";
import { shell } from "./platform";
import { adoptWebSettings } from "./shell/webSettings";
import { applyAppearance } from "./state/appearance";
import { watchCrashes } from "./state/problems";
import { t } from "./i18n";
import "./index.css";

// Before the first render reads them.
adoptWebSettings(window.localStorage);
applyAppearance();
// Loops pause while the window is not in front (index.css). Focus that moves into a frame (the preview)
// still counts as in front, so the check waits for the move to settle.
const markFocus = () => setTimeout(() => document.documentElement.toggleAttribute("data-unfocused", !document.hasFocus()));
window.addEventListener("focus", markFocus);
window.addEventListener("blur", markFocus);
markFocus();
if (shell().kind === "browser") watchPhone();
watchCrashes(window, (reason) => t("Something went wrong: {reason}", { reason }));
// A pairing link carries the computer's key in its fragment: keep it for this tab, then take it out of the address.
takePairing(window.location, window.history);
// An invite to an organization does the same: it stays for this tab, signing in included.
takeInvite(window.location, window.history);
// Before the app drops the rest of the address: how the page was opened is told from it.
watchActive();

// A tab opened before a release asks for a chunk the new build no longer has, and the page would go blank:
// it loads the new build instead, once in a while, so a chunk that is really gone does not reload forever.
window.addEventListener("vite:preloadError", (event) => {
  const last = Number(sessionStorage.getItem("plural.reloaded") ?? 0);
  if (Date.now() - last < 30_000) return;
  sessionStorage.setItem("plural.reloaded", String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

// `plural login` opens this page with `?device=` so the person can confirm which computer is asking.
const device = deviceCode(window.location.search);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <ErrorBoundary>{device !== null ? <DeviceScreen code={device} /> : <App />}</ErrorBoundary>
    <Problems />
    <ReportDialog />
  </StrictMode>,
);
