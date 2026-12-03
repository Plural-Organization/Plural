import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App";
import { DeviceScreen } from "./components/DeviceScreen";
import { deviceCode } from "./shell/accounts";
import { applyAppearance } from "./state/appearance";
import "./index.css";

applyAppearance();

// `plural login` opens this page with `?device=` so the person can confirm which computer is asking.
const device = deviceCode(window.location.search);

createRoot(document.getElementById("root")!).render(<StrictMode>{device !== null ? <DeviceScreen code={device} /> : <App />}</StrictMode>);
