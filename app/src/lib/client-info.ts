// How this page introduces itself to a host (`ClientInfo`, free text on the wire). The desktop app says
// "desktop", the browser build says "web", the name the web client has always used.
import type { ClientInfo } from "@plural/client";

export function clientFor(shell: "desktop" | "browser", version: string): ClientInfo {
  return { kind: shell === "browser" ? "web" : "desktop", version };
}
