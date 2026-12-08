import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { DeviceScreen } from "./components/DeviceScreen";
import { deviceCode } from "./shell/accounts";
import { takePairing } from "./shell/computers";
import { watchPhone } from "./lib/device";
import { shell } from "./platform";
import { adoptWebSettings } from "./shell/webSettings";
import { applyAppearance } from "./state/appearance";
import "./index.css";

// Before the first render reads them.
adoptWebSettings(window.localStorage);
applyAppearance();
if (shell().kind === "browser") watchPhone();
// A pairing link carries the computer's key in its fragment: keep it for this tab, then take it out of the address.
takePairing(window.location, window.history);

// `plural login` opens this page with `?device=` so the person can confirm which computer is asking.
const device = deviceCode(window.location.search);

createRoot(document.getElementById("root")!).render(<StrictMode>{device !== null ? <DeviceScreen code={device} /> : <App />}</StrictMode>);
