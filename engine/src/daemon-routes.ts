// What a page of the desktop app may ask of the daemon, through the main process (ADR 0022). A route
// is listed here or it is refused: a new daemon route does not open itself to the page.
//
// Left out on purpose: `POST /v1/folders` names a folder by its path, which only the main process may
// do (after its own dialog), and the daemon's own folder dialog (the app has a native one). The remote
// routes are here: turning remote access on, sharing a folder and pairing each ask at the computer.

export type RouteMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

export interface Route {
  method: RouteMethod;
  pattern: RegExp;
  /** How long the daemon may take: starting a room or installing an agent waits on programs. */
  timeoutMs: number;
  /** The query it takes, whole (`?cursor=…` for a collection of the hub); none when absent. */
  query?: RegExp;
  /** The largest body it takes, when larger than the usual 64 KB. */
  maxBytes?: number;
}

const SECONDS = 1000;
const MINUTES = 60 * SECONDS;
// One path segment: an id, as the daemon makes them, possibly percent-encoded.
const ID = "([A-Za-z0-9_.~%-]+)";

const route = (method: RouteMethod, path: string, timeoutMs = 30 * SECONDS): Route => ({ method, pattern: new RegExp(`^${path.replace("{id}", ID).replace("{id2}", ID).replace("{id3}", ID)}$`), timeoutMs });

// Where a page of the hub begins: the hub's own text, which only it reads.
const CURSOR = /^\?cursor=[A-Za-z0-9_.~%-]{1,1024}$/;
const BEFORE = /^\?before=[A-Za-z0-9_.~%-]{1,1024}$/;
// A hub collection, read a page at a time.
const paged = (path: string): Route => ({ ...route("GET", path), query: CURSOR });
// A chat, read back from the newest: `?before=` names where the older page ends.
const history = (path: string): Route => ({ ...route("GET", path), query: BEFORE });
const CONTEXT_STATUS = /^\?status=(active|proposed|archived)$/;

// One list of a channel's tasks or a search through all of them, then who, which repository and which page.
const TASKS = /^\?(q=[A-Za-z0-9_.~%!*'()+-]{1,1200}|list=(now|later|done|archived))(&mine=1)?(&repo=[A-Za-z0-9_.~%-]{1,900})?(&cursor=[0-9]{1,12})?(&limit=[0-9]{1,3})?$/;

// Words of the name, then who made it and which page.
const FILES = /^\?(q=[A-Za-z0-9_.~%!*'()+-]{1,1200}&)?(made_by=(person|agent)&)?(cursor=[A-Za-z0-9_.%:-]{1,512}&)?limit=[0-9]{1,3}$/;

export const ROUTES: readonly Route[] = [
  route("GET", "/v1/status", 5 * SECONDS),
  route("GET", "/v1/account"),
  // Remote control and the devices with host rights on this computer (ADR 0020, 0039). Turning it on and sharing a
  // folder wait for the person to answer the computer's own dialog.
  route("GET", "/v1/remote"),
  route("PUT", "/v1/remote", 3 * MINUTES),
  route("POST", "/v1/remote/projects", 3 * MINUTES),
  route("DELETE", "/v1/remote/projects/{id}"),
  route("POST", "/v1/remote/pair"),
  route("DELETE", "/v1/remote/devices/{id}"),
  // The hub, as this computer's account (the daemon's own list is in `daemon/hub.py`).
  paged("/v1/hub/orgs"),
  route("POST", "/v1/hub/orgs"),
  route("PATCH", "/v1/hub/orgs/{id}"),
  route("DELETE", "/v1/hub/orgs/{id}"),
  route("GET", "/v1/hub/orgs/{id}/billing"),
  route("POST", "/v1/hub/orgs/{id}/billing/checkout"),
  route("POST", "/v1/hub/orgs/{id}/billing/portal"),
  paged("/v1/hub/orgs/{id}/members"),
  route("PATCH", "/v1/hub/orgs/{id}/members/{id2}"),
  route("DELETE", "/v1/hub/orgs/{id}/members/{id2}"),
  paged("/v1/hub/orgs/{id}/channels"),
  route("POST", "/v1/hub/orgs/{id}/channels"),
  route("PATCH", "/v1/hub/orgs/{id}/channels/{id2}"),
  route("DELETE", "/v1/hub/orgs/{id}/channels/{id2}"),
  paged("/v1/hub/orgs/{id}/invites"),
  route("POST", "/v1/hub/orgs/{id}/invites"),
  route("DELETE", "/v1/hub/orgs/{id}/invites/{id2}"),
  route("GET", "/v1/hub/invites/{id}"),
  route("POST", "/v1/hub/invites/{id}/accept"),
  // The inbox between colleagues (ADR 0026).
  paged("/v1/hub/inbox"),
  paged("/v1/hub/inbox/sent"),
  route("POST", "/v1/hub/inbox/items"),
  route("POST", "/v1/hub/inbox/items/{id}/actions"),
  paged("/v1/hub/channels/{id}/rooms"),
  route("PATCH", "/v1/hub/channels/{id}/rooms/{id2}"),
  route("DELETE", "/v1/hub/channels/{id}/rooms/{id2}"),
  route("POST", "/v1/hub/channels/{id}/rooms/{id2}/pass"),
  // Private rooms: asking in, and the owner's answer (plan stage 2).
  route("POST", "/v1/hub/channels/{id}/rooms/{id2}/requests"),
  route("GET", "/v1/hub/channels/{id}/rooms/{id2}/requests"),
  route("PUT", "/v1/hub/channels/{id}/rooms/{id2}/people/{id3}"),
  route("DELETE", "/v1/hub/channels/{id}/rooms/{id2}/people/{id3}"),
  route("GET", "/v1/hub/orgs/{id}/room-requests"),
  // Profiles, presence, chat and topics (ADR 0026).
  route("GET", "/v1/hub/me/profile"),
  // A profile carries its pictures: the avatar and the banner.
  { ...route("PATCH", "/v1/hub/me/profile"), maxBytes: 1024 * 1024 },
  route("PUT", "/v1/hub/me/presence"),
  paged("/v1/hub/orgs/{id}/profiles"),
  { ...route("PATCH", "/v1/hub/orgs/{id}/me/profile"), maxBytes: 512 * 1024 },
  // A picture, a voice message or a file: at most 5 MB, sent as base64.
  { ...route("POST", "/v1/hub/channels/{id}/attachments", 2 * MINUTES), maxBytes: 7 * 1024 * 1024 + 64 * 1024 },
  { ...route("GET", "/v1/hub/attachments/{id}", 2 * MINUTES), query: /^\?latest=1$/ },
  // The hub holds this open for up to 30 seconds while nothing happens.
  { ...route("GET", "/v1/hub/orgs/{id}/events", 45 * SECONDS), query: /^\?after=[0-9]{1,12}(&wait=[0-9]{1,2})?$/ },
  history("/v1/hub/channels/{id}/messages"),
  route("POST", "/v1/hub/channels/{id}/messages"),
  route("POST", "/v1/hub/channels/{id}/typing"),
  route("GET", "/v1/hub/channels/{id}/topics"),
  route("POST", "/v1/hub/channels/{id}/topics"),
  route("PATCH", "/v1/hub/topics/{id}"),
  route("DELETE", "/v1/hub/topics/{id}"),
  history("/v1/hub/topics/{id}/messages"),
  route("POST", "/v1/hub/topics/{id}/messages"),
  route("PATCH", "/v1/hub/messages/{id}"),
  route("DELETE", "/v1/hub/messages/{id}"),
  route("POST", "/v1/hub/messages/{id}/reactions"),
  // Tasks of a channel (ADR 0057).
  { ...route("GET", "/v1/hub/channels/{id}/tasks"), query: TASKS },
  route("POST", "/v1/hub/channels/{id}/tasks"),
  // What waits for this person's answer.
  route("GET", "/v1/hub/tasks/inbox"),
  route("GET", "/v1/hub/tasks/{id}"),
  route("PATCH", "/v1/hub/tasks/{id}"),
  route("GET", "/v1/hub/channels/{id}/watches"),
  route("PUT", "/v1/hub/channels/{id}/watches"),
  route("DELETE", "/v1/hub/watches/{id}"),
  route("PATCH", "/v1/hub/tasks/{id}/links"),
  route("POST", "/v1/hub/tasks/{id}/actions"),
  route("GET", "/v1/hub/tasks/{id}/story"),
  // Eight chapters of words, which JSON may escape.
  { ...route("PUT", "/v1/hub/tasks/{id}/story"), maxBytes: 256 * 1024 },
  route("POST", "/v1/hub/tasks/{id}/files"),
  route("DELETE", "/v1/hub/tasks/{id}/files/{id2}"),
  // The files of a channel (ADR 0062).
  { ...route("GET", "/v1/hub/channels/{id}/files"), query: FILES },
  route("POST", "/v1/hub/channels/{id}/files"),
  route("GET", "/v1/hub/files/{id}"),
  route("DELETE", "/v1/hub/files/{id}"),
  route("POST", "/v1/hub/files/{id}/versions"),
  route("POST", "/v1/hub/files/{id}/notes"),
  route("PATCH", "/v1/hub/files/{id}/notes/{id2}"),
  route("DELETE", "/v1/hub/files/{id}/notes/{id2}"),
  // Direct messages (plan stage 2): their chat uses the channel routes with their id.
  route("GET", "/v1/hub/orgs/{id}/conversations"),
  route("POST", "/v1/hub/orgs/{id}/conversations"),
  // Connectors (ADR 0030).
  route("GET", "/v1/hub/orgs/{id}/connectors"),
  route("POST", "/v1/hub/orgs/{id}/connectors"),
  route("DELETE", "/v1/hub/connectors/{id}"),
  route("PATCH", "/v1/hub/connectors/{id}"),
  route("GET", "/v1/hub/channels/{id}/connectors"),
  route("PUT", "/v1/hub/channels/{id}/connectors/{id2}"),
  route("DELETE", "/v1/hub/channels/{id}/connectors/{id2}"),
  paged("/v1/hub/orgs/{id}/connector-calls"),
  route("GET", "/v1/hub/orgs/{id}/connector-consents"),
  route("PUT", "/v1/hub/connector-consents/{id}"),
  route("DELETE", "/v1/hub/connector-consents/{id}"),
  // Plural in the chat (ADR 0033).
  route("GET", "/v1/hub/orgs/{id}/assistant"),
  route("PATCH", "/v1/hub/orgs/{id}/assistant"),
  // Team skills (ADR 0031).
  route("GET", "/v1/hub/orgs/{id}/skills"),
  route("POST", "/v1/hub/orgs/{id}/skills"),
  route("GET", "/v1/hub/channels/{id}/skills"),
  route("POST", "/v1/hub/channels/{id}/skills"),
  route("GET", "/v1/hub/channels/{id}/rooms/{id2}/skills"),
  route("POST", "/v1/hub/channels/{id}/rooms/{id2}/skills"),
  route("PUT", "/v1/hub/channels/{id}/rooms/{id2}/skills-off/{id3}"),
  route("DELETE", "/v1/hub/channels/{id}/rooms/{id2}/skills-off/{id3}"),
  route("PATCH", "/v1/hub/skills/{id}"),
  route("DELETE", "/v1/hub/skills/{id}"),
  // Context of the organization and its channels (ADR 0027).
  { ...route("GET", "/v1/hub/orgs/{id}/context"), query: CONTEXT_STATUS },
  route("POST", "/v1/hub/orgs/{id}/context"),
  { ...route("GET", "/v1/hub/orgs/{id}/context/search"), query: /^\?q=[A-Za-z0-9_.~%!*'()-]{1,1200}(&channel=[A-Za-z0-9_]{3,64})?$/ },
  { ...route("GET", "/v1/hub/channels/{id}/context"), query: CONTEXT_STATUS },
  route("POST", "/v1/hub/channels/{id}/context"),
  route("PATCH", "/v1/hub/context/{id}"),
  route("DELETE", "/v1/hub/context/{id}"),
  route("GET", "/v1/hub/context/{id}/history"),
  route("GET", "/v1/github/repos", 2 * MINUTES),
  // git clone waits on the network (the daemon allows it ten minutes).
  route("POST", "/v1/github/clone", 11 * MINUTES),
  route("GET", "/v1/rooms"),
  route("POST", "/v1/rooms", 3 * MINUTES),
  // Taking a team's task fetches from its remote, writes out a worktree and starts a host (ADR 0058).
  route("POST", "/v1/tasks/{id}/take", 6 * MINUTES),
  // The work of a colleague, to read: only fetched. What is said about it goes to its pull request (ADR 0060).
  route("POST", "/v1/tasks/{id}/change", 6 * MINUTES),
  route("POST", "/v1/tasks/{id}/remarks", 60 * SECONDS),
  // Which events suggest tasks (ADR 0061): the hub keeps it, then `gh` tells GitHub.
  route("PUT", "/v1/channels/{id}/watches", 2 * MINUTES),
  route("DELETE", "/v1/channels/{id}/watches/{id2}", 2 * MINUTES),
  // It waits for the old host's agent to be idle (the daemon allows it fifteen minutes).
  route("POST", "/v1/rooms/takeover", 16 * MINUTES),
  route("DELETE", "/v1/rooms/{id}"),
  route("PUT", "/v1/rooms/{id}/agent", 3 * MINUTES),
  route("PUT", "/v1/rooms/{id}/relay"),
  route("DELETE", "/v1/rooms/{id}/relay"),
  route("GET", "/v1/sessions"),
  route("DELETE", "/v1/sessions/{id}"),
  route("POST", "/v1/sessions/{id}/resume", 3 * MINUTES),
  // A session's worktree: how far it is from its base, merged into it, or discarded (ADR 0044).
  route("GET", "/v1/sessions/{id}/worktree"),
  route("POST", "/v1/sessions/{id}/worktree", 2 * MINUTES),
  route("DELETE", "/v1/sessions/{id}/worktree", 2 * MINUTES),
  // A team's task: what would be sent for review; sending it fetches, pushes and opens a pull request (ADR 0058).
  route("GET", "/v1/sessions/{id}/review", 60 * SECONDS),
  route("POST", "/v1/sessions/{id}/review", 6 * MINUTES),
  // Its work so far goes to a colleague with a note (ADR 0063).
  route("POST", "/v1/sessions/{id}/task-handover", 6 * MINUTES),
  // How that pull request stands, and the logs of its failed checks: asked of GitHub with the person's `gh`.
  route("GET", "/v1/sessions/{id}/pull-request", 60 * SECONDS),
  route("GET", "/v1/sessions/{id}/pull-request/failures", 3 * MINUTES),
  // `?path=` a file of the session's folder; the daemon refuses one outside it.
  { ...route("GET", "/v1/sessions/{id}/file"), query: /^\?path=[A-Za-z0-9_.~%!*'()-]{1,2048}$/ },
  // The file back after its host changed it: at most 512 KB is shown to change, and JSON escapes add to that.
  { ...route("PUT", "/v1/sessions/{id}/file"), maxBytes: 2 * 1024 * 1024 },
  // `?folder=` names a folder chosen here by its id, for all the sessions that worked in it; `?session=` is one by its id.
  { ...route("GET", "/v1/imports", 60 * SECONDS), query: /^\?(folder=f_[A-Za-z0-9_-]{1,32}|session=(claude-code|codex|pi)%3A[A-Za-z0-9_.-]{1,100})$/ },
  route("POST", "/v1/imports/{id}/open", 3 * MINUTES),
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
  // No fragment, and no query but the one a route takes.
  if (path.includes("#") || path.includes("\\")) return null;
  const asked = path.indexOf("?");
  const bare = asked === -1 ? path : path.slice(0, asked);
  for (const candidate of ROUTES) {
    if (candidate.method !== method) continue;
    if (asked !== -1 && (candidate.query === undefined || !candidate.query.test(path.slice(asked)))) continue;
    const match = candidate.pattern.exec(bare);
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
