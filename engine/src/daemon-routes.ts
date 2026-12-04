// What a page of the desktop app may ask of the daemon, through the main process (ADR 0022). A route
// is listed here or it is refused: a new daemon route does not open itself to the page.
//
// Left out on purpose: `POST /v1/folders` names a folder by its path, which only the main process may
// do (after its own dialog), the daemon's own folder dialog (the app has a native one), and remote
// access (the app does not offer it yet).

export type RouteMethod = "GET" | "POST" | "PUT" | "DELETE";

export interface Route {
  method: RouteMethod;
  pattern: RegExp;
  /** How long the daemon may take: starting a room or installing an agent waits on programs. */
  timeoutMs: number;
}

const SECONDS = 1000;
const MINUTES = 60 * SECONDS;
// One path segment: an id, as the daemon makes them, possibly percent-encoded.
const ID = "([A-Za-z0-9_.~%-]+)";

const route = (method: RouteMethod, path: string, timeoutMs = 30 * SECONDS): Route => ({ method, pattern: new RegExp(`^${path.replace("{id}", ID).replace("{id2}", ID)}$`), timeoutMs });

export const ROUTES: readonly Route[] = [
  route("GET", "/v1/status", 5 * SECONDS),
  route("GET", "/v1/account"),
  route("GET", "/v1/settings"),
  route("GET", "/v1/teams", 60 * SECONDS),
  route("POST", "/v1/hub/channels/{id}/rooms/{id2}/pass"),
  route("GET", "/v1/rooms"),
  route("POST", "/v1/rooms", 3 * MINUTES),
  // It waits for the old host's agent to be idle (the daemon allows it fifteen minutes).
  route("POST", "/v1/rooms/takeover", 16 * MINUTES),
  route("DELETE", "/v1/rooms/{id}"),
  route("PUT", "/v1/rooms/{id}/agent", 3 * MINUTES),
  route("GET", "/v1/sessions"),
  route("DELETE", "/v1/sessions/{id}"),
  route("POST", "/v1/sessions/{id}/resume", 3 * MINUTES),
  route("GET", "/v1/agent", 60 * SECONDS),
  route("PUT", "/v1/agent"),
  route("PUT", "/v1/agent/key"),
  route("DELETE", "/v1/agent/key/{id}"),
  route("POST", "/v1/agent/test", 3 * MINUTES),
  route("POST", "/v1/agent/install", 15 * MINUTES),
  route("POST", "/v1/agent/sign-in"),
  route("GET", "/v1/bridges"),
  route("PUT", "/v1/bridges/{id}"),
  route("DELETE", "/v1/bridges/{id}"),
  route("POST", "/v1/bridges/{id}/test", 60 * SECONDS),
  route("POST", "/v1/bridges/{id}/pairing"),
  route("DELETE", "/v1/bridges/{id}/owners/{id2}"),
];

/** The route a request names, or null when the page may not ask for it. */
export function routeOf(method: string, path: string): Route | null {
  // No query and no fragment: nothing the page asks for takes one.
  if (path.includes("?") || path.includes("#") || path.includes("\\")) return null;
  for (const candidate of ROUTES) {
    if (candidate.method !== method) continue;
    const match = candidate.pattern.exec(path);
    if (match === null) continue;
    // A segment that decodes to a slash, a dot or a control character is a way round the list.
    for (const segment of match.slice(1)) {
      let decoded: string;
      try {
        decoded = decodeURIComponent(segment ?? "");
      } catch {
        return null;
      }
      if (decoded === "" || decoded === "." || decoded === ".." || /[/\\\u0000-\u001f]/.test(decoded)) return null;
    }
    return candidate;
  }
  return null;
}
