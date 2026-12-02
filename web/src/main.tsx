import "./styles/app.css";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { campaignOf, startAnalytics, track } from "./lib/analytics";
import { takePairing } from "./lib/computers";
import { entryOf } from "./lib/links";

// Read before the app takes what it needs out of the address.
const entry = entryOf(window.location);
// The landing's utm_ tags, passed on by hand: the app soon drops the query, and every recorded address loses it.
const campaign = campaignOf(window.location);
// A pairing secret leaves the address before anything else looks at it.
takePairing(window.location, window.history);
// Analytics must never keep the page from starting.
try {
  startAnalytics();
  track("app_opened", { entry, ...campaign });
} catch (error) {
  console.warn("Analytics did not start", error);
}

createRoot(document.getElementById("root")!).render(<App />);
