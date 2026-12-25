// Organizations, channels and shared rooms, as the hub tells them (ADR 0021, 0025). The page asks, and
// asks again while it is looked at; the last answers are kept for the page's life, so going back to
// something shows it at once while it is asked again. Of all this the desktop app writes down only which
// organizations there are, for its next start.
import { useCallback, useEffect, useState } from "react";
import { base64url, createHub, HubError, hubProof, parseLink, type HubChannel, type HubInboxItem, type JoinLink, type Organization, type OrganizationView, type OrgBilling, type OrgMember, type SharedRoom, type TeamTask, type TeamTaskInbox } from "@plural/client";
import { trackTeam } from "~/lib/analytics";
import { remember, remembered } from "~/lib/remembered";
import { reason, shell, type Hosted, type SavedSession } from "~/platform";
import { report, resolve } from "./problems";
import { signingKey } from "~/shell/keystore";
import { noteHomes } from "./roomHomes";

export const hub = () => {
  const transport = shell().hubTransport();
  return createHub({
    send: async (request) => {
      const reply = await transport.send(request);
      trackTeam(request, reply.status);
      return reply;
    },
  });
};

const POLL_MS = 15_000;
// A hub that says this account is not signed in, or that this Plural has none, is not asked every few seconds.
const RETRY_MS = 5 * 60_000;

export interface Polled<T> {
  /** The last answer for `key`; null until the hub has answered once. */
  data: T | null;
  /** Why the last ask failed, with the answer before it kept. */
  error: Error | null;
  refresh: () => void;
}

// The last answer for each thing asked, by `name:key`.
const answers = new Map<string, unknown>();
// What was last said of each organization's plan, by its id: apart from the rest, which is also kept on this computer.
const billings = new Map<string, OrgBilling | null>();

// What is asked without an answer now: the hub is back when all of it has one, not when any other ask gets through.
const failing = new Set<string>();
export function hubAnswers(asked: string, answers: boolean): void {
  if (!answers) failing.add(asked);
  else failing.delete(asked);
  if (failing.size === 0) resolve("hub");
}

/** `load` once, then again every little while the page is looked at (`unseen`: also while it is not); `key` null asks nothing.
 * Until the first answer for `key`, the last one this page had for it shows. The hub not answering is
 * reported (state/problems); any other refusal only when `tells`, as most are expected (a member asking
 * for the plan). */
function usePolled<T>(name: string, key: string | null, load: () => Promise<T>, unseen = false, tells = false): Polled<T> {
  const [state, setState] = useState<{ key: string | null; data: T | null; error: Error | null }>({ key, data: null, error: null });
  const [asked, setAsked] = useState(0);
  const refresh = useCallback(() => setAsked((count) => count + 1), []);
  useEffect(() => {
    if (key === null) return;
    let alive = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // The first ask goes out even from a covered window, which would otherwise show a skeleton until uncovered.
    let asking = true;
    const run = async (): Promise<void> => {
      let wait = POLL_MS;
      if (asking || unseen || !document.hidden) {
        asking = false;
        try {
          const data = await load();
          answers.set(`${name}:${key}`, data);
          if (alive) setState({ key, data, error: null });
          hubAnswers(`${name}:${key}`, true);
          resolve(`${name}:${key}`);
        } catch (error) {
          const status = (error as { status?: number }).status;
          // The hub not answering is one problem however many asks fail, shown until one gets through.
          const away = status === undefined || status === 0 || status >= 500;
          if (alive) hubAnswers(`${name}:${key}`, !away);
          if (away) report(reason(error), { key: "hub", sticky: true });
          else if (tells) report(reason(error), { key: `${name}:${key}` });
          if (status === 401 || status === 404) wait = RETRY_MS;
          if (alive) setState((before) => ({ key, data: before.key === key ? before.data : null, error: error instanceof Error ? error : new Error(String(error)) }));
        }
      }
      if (alive) timer = setTimeout(() => void run(), wait);
    };
    void run();
    return () => {
      alive = false;
      clearTimeout(timer);
      // Nobody waits for this one any more; the next answer to anything else says whether the hub is back.
      failing.delete(`${name}:${key}`);
    };
    // `load` is made anew on every render; `key` says when it asks for something else.
  }, [key, asked]);
  const current = state.key === key;
  const kept = key === null ? null : ((answers.get(`${name}:${key}`) as T | undefined) ?? null);
  return { data: current && state.data !== null ? state.data : kept, error: current ? state.error : null, refresh };
}

/** The organizations of this account. `who` changes with the sign-in; null while there is none. */
export function useOrganizations(who: string | null): Polled<OrganizationView[]> {
  if (who !== null && answers.size === 0) {
    const last = remembered<{ who: string; list: OrganizationView[] }>("organizations");
    if (last?.who === who) answers.set(`organizations:${who}`, last.list);
  }
  return usePolled("organizations", who, async () => {
    const found = await hub().organizations();
    remember("organizations", { who, list: found });
    // Each organization is read once in the background, so switching to it shows it at once.
    for (const { organization } of found) {
      if (!answers.has(`organization:${organization.id}`)) void loadOrganization(organization.id).then((data) => answers.set(`organization:${organization.id}`, data), () => undefined);
    }
    return found;
  });
}

export interface Inbox {
  items: HubInboxItem[];
  /** The members of each organization an item came from or went to, to name its people. */
  members: Record<string, OrgMember[]>;
  /** What this account sent and is still open, to follow; null from a hub that cannot list it. */
  sent: HubInboxItem[] | null;
  /** The tasks offered to this account and not answered yet (ADR 0057): the tasks themselves, so one that is taken by somebody else is gone from here too. */
  offers: TeamTask[];
  /** Work this account was asked to look at, until it says that it did. */
  reviews: TeamTask[];
  /** What others did lately with tasks of this account's. Nothing waits for an answer here. */
  news: TeamTask[];
  /** The names of the channels those are in. */
  channels: Record<string, string>;
}

// Accounts whose hub cannot list what was sent (404/405): not asked again while the app runs.
const noSentList = new Set<string>();

/** What this account sent and is still followed, or null. A failed call hides it for this poll only. */
export async function sentList(found: { sentInbox(): Promise<HubInboxItem[] | null> }, who: string): Promise<HubInboxItem[] | null> {
  if (noSentList.has(who)) return null;
  try {
    const sent = await found.sentInbox();
    if (sent === null) noSentList.add(who);
    return sent;
  } catch {
    return null;
  }
}

// Accounts whose hub has no tasks: as above.
const noTasks = new Set<string>();
const NO_TASKS: TeamTaskInbox = { offered: [], reviews: [], news: [] };

/** What waits for this account in tasks, and the news of them; empty from a hub without tasks. A failed call fails the whole read: an offer that went and came back would be told of twice. */
export async function tasksOf(found: { taskInbox(): Promise<TeamTaskInbox | null> }, who: string): Promise<TeamTaskInbox> {
  if (noTasks.has(who)) return NO_TASKS;
  const tasks = await found.taskInbox();
  if (tasks === null) noTasks.add(who);
  return tasks ?? NO_TASKS;
}

/** What colleagues sent this account, in every organization. A hub without an inbox leaves `data` null. */
export function useInbox(who: string | null): Polled<Inbox> {
  return usePolled("inbox", who, async () => {
    const found = hub();
    const [items, sent, { offered: offers, reviews, news }] = await Promise.all([found.inbox(), sentList(found, who ?? ""), tasksOf(found, who ?? "")]);
    const tasks = [...offers, ...reviews, ...news];
    const organizations = [...new Set([...items, ...(sent ?? []), ...tasks].map((item) => item.organization_id))];
    const members = await Promise.all(organizations.map((id) => found.members(id)));
    const channels = (await Promise.all([...new Set(tasks.map((task) => task.organization_id))].map((id) => found.channels(id)))).flat();
    return { items, sent, offers: [...offers], reviews: [...reviews], news: [...news], channels: Object.fromEntries(channels.map((channel) => [channel.id, channel.name])), members: Object.fromEntries(organizations.map((id, index) => [id, members[index]!])) };
    // Asked while the window is covered or minimised too: that is when an alert matters.
  }, true);
}

/** Whether @Plural answers in this organization's chat: turned on, with a model key. */
export function usePluralOn(organization: string | null): boolean {
  const polled = usePolled("plural", organization, async () => {
    const found = await hub().orgAssistant(organization!);
    return found.enabled !== false && found.has_key;
  });
  return polled.data === true;
}

export interface Organized {
  channels: HubChannel[];
  members: OrgMember[];
  /** The shared rooms of each channel, archived ones left out. */
  rooms: Record<string, SharedRoom[]>;
}

async function loadOrganization(id: string): Promise<Organized> {
  const found = hub();
  const [channels, members] = await Promise.all([found.channels(id), found.members(id)]);
  const open = channels.filter((channel) => channel.archived_at === null);
  const rooms = await Promise.all(open.map((channel) => found.rooms(channel.id)));
  noteHomes(id, rooms.flat().map((room) => room.id));
  return { channels: open, members, rooms: Object.fromEntries(open.map((channel, index) => [channel.id, rooms[index]!.filter((room) => room.status !== "archived")])) };
}

export function useOrganization(id: string | null): Polled<Organized> {
  return usePolled("organization", id, () => loadOrganization(id!), false, true);
}

/** The plan of each organization and what is paid for. Null: the hub does not say, as it takes no payments or
 * this person does not run the organization. `undefined`: it has not answered yet. */
export const knownBillings = (organizations: readonly string[]) => organizations.map((id) => billings.get(id));

/** Asks for all of them, and fails when one had no answer: what was last said of that one stays, and the others are read. */
export async function loadBillings(found: { billing(organization: string): Promise<OrgBilling> }, organizations: readonly string[]): Promise<void> {
  const asked = await Promise.allSettled(
    organizations.map(async (id) => {
      const billing = await found.billing(id).catch((error: { status?: number }) => {
        if (error.status === 403 || error.status === 404) return null;
        throw error;
      });
      billings.set(id, billing);
    }),
  );
  const failed = asked.find((one) => one.status === "rejected");
  if (failed !== undefined) throw failed.reason;
}

export function useBillings(organizations: readonly string[]): { data: (OrgBilling | null | undefined)[]; error: Error | null; refresh: () => void } {
  const { error, refresh } = usePolled("billings", organizations.join(",") || null, () => loadBillings(hub(), organizations));
  return { data: knownBillings(organizations), error, refresh };
}

export type MemberAction = "share" | "unshare" | "admin" | "member" | "owner" | "remove" | "leave" | "agent_writes" | "agent_proposes";

/** Whether `member` may share rooms: the hub calls that a contributor (docs/protocol.md). */
export const canShare = (member: Pick<OrgMember, "billing_role">) => member.billing_role === "contributor";

/** The plan has no place left for one more person who shares. */
export function sharingFull(organization: Organization, members: readonly OrgMember[]): boolean {
  return placesLeft(organization, members) === 0;
}

/** How many more people who share the plan has room for; null: no limit. */
export function placesLeft(organization: Organization, members: readonly OrgMember[]): number | null {
  const limit = organization.entitlements.contributor_limit;
  return limit === null ? null : Math.max(0, limit - members.filter(canShare).length);
}

export const isCode = (error: unknown, code: string): boolean => error instanceof HubError && error.code === code;

/** What the account calls this person; null until the hub said it, or while `who` is null. */
export function useAccountName(who: string | null): string | null {
  const [found, setFound] = useState<{ who: string; name: string } | null>(null);
  useEffect(() => {
    if (who === null) return;
    let live = true;
    hub()
      .profile()
      .then((profile) => live && setFound({ who, name: profile.display_name }))
      // The person joins under the next best name, which the invite shows.
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [who]);
  return found !== null && found.who === who && found.name.trim() !== "" ? found.name : null;
}

/** What `me` may do about `target` (docs/protocol.md); the hub refuses the rest anyway. */
export function memberActions(me: OrgMember, target: OrgMember): MemberAction[] {
  const self = target.account_id === me.account_id;
  // An admin says who shares among plain members and for themselves; the owner for everyone.
  const sharing: MemberAction[] = me.role === "owner" || (me.role === "admin" && (self || target.role === "member")) ? [canShare(target) ? "unshare" : "share"] : [];
  // An organization is never without its owner: they hand it on before they leave.
  if (self) return me.role === "owner" ? sharing : [...sharing, "leave"];
  if (me.role === "owner") return [...sharing, target.role === "admin" ? "member" : "admin", "owner", "remove"];
  return me.role === "admin" && target.role === "member" ? [...sharing, "remove"] : [];
}

/** Whether `target`'s agents may write the channels' context without review; who decides follows sharing. */
export function agentWriteAction(me: OrgMember, target: OrgMember): MemberAction | null {
  const self = target.account_id === me.account_id;
  const decides = me.role === "owner" || (me.role === "admin" && (self || target.role === "member"));
  return decides ? (target.agent_writes_context ? "agent_proposes" : "agent_writes") : null;
}

/** What opening a shared room does for this person on this computer. */
export type WayIn = { kind: "here"; folder: string } | { kind: "resume"; folder: string } | { kind: "join"; link: JoinLink } | { kind: "away" };

export function wayIn(room: SharedRoom, me: string, hosted: readonly Hosted[], sessions: readonly SavedSession[]): WayIn {
  const running = hosted.find((entry) => entry.room === room.id);
  if (running !== undefined) return { kind: "here", folder: running.folder };
  const reachable = room.status !== "offline" && room.status !== "archived";
  const saved = sessions.find((entry) => entry.room === room.id);
  // One's own room kept on this computer and not running here is continued here, not visited. The
  // hub's status alone cannot say the host is gone: a host that quit (the app was closed or
  // replaced) leaves the room "idle" until the hub notices, and joining it then waits for nobody.
  if (room.owner_account_id === me && saved?.workspace != null) return { kind: "resume", folder: saved.workspace };
  if (reachable && room.url !== null) {
    try {
      const link = parseLink(room.url);
      // The address must be the room it is listed as.
      if (link.room === room.id) return { kind: "join", link: { ...link, key: room.host_key ?? null } };
    } catch {
      return { kind: "away" };
    }
  }
  return { kind: "away" };
}

/** `session.hello.hub` for a room of `channel`: a pass for this browser's key, signed with it. */
export function passFor(channel: string) {
  return async (room: string, url: string) => {
    const pair = await signingKey("hub-device", "This browser is too old to join a shared room. Use a recent Chrome, Edge, Safari or Firefox over https.");
    const key = base64url(new Uint8Array(await crypto.subtle.exportKey("raw", pair.publicKey)));
    const { room_pass } = await hub().roomPass(channel, room, key);
    const sign = async (message: string) => base64url(new Uint8Array(await crypto.subtle.sign("Ed25519", pair.privateKey, new TextEncoder().encode(message))));
    return hubProof(room_pass, sign, url, room);
  };
}
