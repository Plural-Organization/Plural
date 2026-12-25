// Dev only, for `?tour`: a signed-in account and two organizations, so the workspace and its tour can be looked at
// in a browser with no engine and no hub behind it. Nothing here is sent anywhere; picking a demo organization
// asks the hub, which does not know it, and shows that organization empty.
import type { OrganizationView } from "@plural/client";
import type { Account } from "~/platform";
import type { Polled } from "~/state/hub";

export const DEMO_ACCOUNT: Account = { linked: true, email: "demo@plural.dev", expiresAt: null };

function org(id: string, name: string, color: string): OrganizationView {
  return {
    me: { about: null, account_id: "demo", agent_writes_context: false, avatar: null, billing_role: "owner", invite_id: null, joined_at: "2026-12-01T00:00:00Z", name: "Demo", organization_id: id, pronouns: null, role: "owner", seat_status: "active" },
    organization: { banner_color: color, banner_image: null, created_at: "2026-12-01T00:00:00Z", description: null, entitlements: {}, id, logo: null, name, plan: "free", trial_ends_at: null, trial_started_at: null },
  } as unknown as OrganizationView;
}

export const DEMO_ORGANIZATIONS: Polled<OrganizationView[]> = {
  data: [org("demo-acme", "Acme", "#7c5cff"), org("demo-orbit", "Orbit Labs", "#20b486")],
  error: null,
  refresh: () => {},
};

// Dev only, for `?demo`: a busy account, to look at the workspace under load. Six organizations, their channels,
// people and rooms, and the mission cards of the rooms this computer would be in. Built the same on every load.
import type { HubChannel as Channel, OrgMember, SharedRoom } from "@plural/client";
import type { Card, Status } from "~/state/mission";
import type { Organized } from "~/state/hub";

export const demoPreview = import.meta.env.DEV && new URLSearchParams(location.search).has("demo");

const ME = "demo";
const NAMES = ["Aida Sultanova", "Ben Carter", "Chen Wei", "Dana Novak", "Erlan Abenov", "Fil Goffer", "Grace Lee", "Hiro Tanaka", "Ivan Petrov", "Julia Roberts", "Kairat Omarov", "Lena Smirnova", "Marco Rossi", "Nina Kozlova", "Omar Haddad", "Priya Shah", "Quinn Murphy", "Rustam Aliev", "Sara Kim", "Timur Bekov", "Uma Patel", "Victor Hugo", "Wen Zhao", "Xenia Orlova", "Yusuf Demir", "Zara Ahmed", "Alikhan Nurlan", "Bella Stone", "Carlos Diaz", "Darya Volkova", "Elif Kaya", "Felix Wagner", "Gulnara Sadykova", "Hannah Berg", "Ilya Morozov", "Jonas Weber"];
const TITLES = ["Fix flaky login test", "Migrate billing to Stripe webhooks", "Refactor the sync engine", "Add dark mode to settings", "Investigate memory leak in worker", "Write ADR for caching", "Speed up CI on main", "Port the CLI to Rust", "Review onboarding copy", "Upgrade React to 20", "Rate limit the public API", "Add retries to the importer", "Clean up feature flags", "Design the audit log", "Split the monolith: orders", "Add e2e tests for checkout", "Profile the search query", "Rewrite the email templates", "Add SSO for enterprise", "Fix timezone bug in reports", "Build the usage dashboard", "Translate the app to Kazakh", "Bump dependencies", "Draft Q1 roadmap", "Prototype voice notes", "Hunt the 502s on staging", "Add webhooks retries", "Move images to R2", "Shrink the Docker image", "Explain the auth flow"];
const DOING = ["Editing {thing}", "Running {thing}", "Reading {thing}", "Searching {thing}"];
const THINGS = ["src/api/billing.ts", "npm test", "README.md", "migrations/0042.sql", "\"retry\" in src", "app/routes.tsx", "pytest -k sync", "docker build ."];
const STATUSES: SharedRoom["status"][] = ["running", "running", "waiting", "idle", "idle", "idle", "offline"];

const ORGS: { id: string; name: string; color: string; channels: string[]; people: number }[] = [
  { id: "demo-acme", name: "Acme", color: "#7c5cff", channels: ["backend", "frontend", "infra", "billing", "mobile", "design", "data", "support", "random"], people: 28 },
  { id: "demo-orbit", name: "Orbit Labs", color: "#20b486", channels: ["core", "research", "evals", "ops"], people: 14 },
  { id: "demo-north", name: "Northwind", color: "#e5484d", channels: ["platform", "web", "growth", "security", "qa"], people: 18 },
  { id: "demo-helix", name: "Helix Bio", color: "#3e63dd", channels: ["pipeline", "lab-tools", "ml"], people: 9 },
  { id: "demo-kestrel", name: "Kestrel", color: "#f5a524", channels: ["game", "server", "art"], people: 7 },
  { id: "demo-solo", name: "Side project", color: "#8e8c99", channels: ["general"], people: 2 },
];

// A small seeded random, so the demo is the same on every load.
let seed = 7;
const rand = () => ((seed = (seed * 16807) % 2147483647) - 1) / 2147483646;
const pick = <T,>(list: readonly T[]): T => list[Math.floor(rand() * list.length)]!;
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

function member(organization: string, account: string, name: string, index: number): OrgMember {
  return { about: null, account_id: account, agent_writes_context: false, avatar: null, billing_role: "contributor", invite_id: null, joined_at: ago(60 * 24 * (30 + index)), name, organization_id: organization, pronouns: null, role: index === 0 ? "owner" : "member", seat_status: "active" } as OrgMember;
}

interface Busy {
  organized: Record<string, Organized>;
  cards: Card[];
  joined: Set<string>;
}

// Built on the first `?demo` load only: an ordinary start never pays for it.
function build(): Busy {
  const organized: Record<string, Organized> = {};
  const cards: Card[] = [];
  const joined = new Set<string>();
  let roomCount = 0;

  for (const org of ORGS) {
    const members = [member(org.id, ME, "Demo", 0), ...Array.from({ length: org.people - 1 }, (_, index) => member(org.id, `${org.id}-p${index}`, NAMES[(index + org.id.length * 3) % NAMES.length]!, index + 1))];
    const channels: Channel[] = org.channels.map((name, index) => ({ archived_at: null, created_at: ago(60 * 24 * 90), created_by: ME, description: null, goal: null, repos: [], id: `${org.id}-c${index}`, name, organization_id: org.id }));
    const rooms: Record<string, SharedRoom[]> = {};
    for (const channel of channels) {
      const count = Math.floor(rand() * (org.people > 10 ? 9 : 4));
      rooms[channel.id] = Array.from({ length: count }, (): SharedRoom => {
        roomCount += 1;
        const owner = rand() < 0.22 ? ME : pick(members.slice(1)).account_id;
        const status = pick(STATUSES);
        return { activity: status === "running" ? t9(pick(DOING), pick(THINGS)) : null, allowed: [], channel_id: channel.id, created_at: ago(60 * 24 * 3), entry: owner === ME ? "owner" : rand() < 0.8 ? "allowed" : "none", host_key: null, host_machine: "demo", id: `demo-room-${roomCount}`, owner_account_id: owner, people: 1 + Math.floor(rand() * 4), repo: pick(["acme/api", "acme/web", null, "orbit/core"]), status, title: pick(TITLES), updated_at: ago(Math.floor(rand() * 600)), url: null, visibility: rand() < 0.85 ? "open" : "private" };
      });
    }
    organized[org.id] = { channels, members, rooms };
    // The rooms this computer is in: all of mine, and about a third of the others' that are not offline.
    for (const room of Object.values(rooms).flat()) {
      const mine = room.owner_account_id === ME;
      if (!mine && (room.status === "offline" || rand() > 0.33)) continue;
      if (!mine) joined.add(room.id);
      cards.push(cardOf(room, mine, members.find((item) => item.account_id === room.owner_account_id)?.name ?? ""));
    }
  }
  return { organized, cards, joined };
}

let busy: Busy | null = null;
const busyDemo = (): Busy => (busy ??= build());

function t9(text: string, thing: string) {
  return text.replace("{thing}", thing);
}

function cardOf(room: SharedRoom, mine: boolean, owner: string): Card {
  const roll = rand();
  // Some rooms wait for you: an approval or a question as host, someone knocking.
  const status: Status = room.status === "offline" ? "offline" : roll < 0.16 ? "approval" : roll < 0.24 ? "question" : roll < 0.28 && mine ? "join" : room.status === "running" ? "running" : "idle";
  const when = room.updated_at;
  return {
    room: room.id,
    kind: mine ? "hosted" : "joined",
    title: room.title ?? "",
    place: mine ? (room.repo ?? "project").split("/").pop()! : owner,
    status,
    doing: status === "running" ? { text: pick(DOING), thing: pick(THINGS) } : null,
    people: [],
    approvals: status === "approval" ? [{ id: `${room.id}-a`, folder: null, provenance: "agent", askedBy: null, suggested_patterns: [], timeout_at: ago(-30), warnings: [], call: { id: `${room.id}-c`, name: pick(["Bash", "Edit", "Write"]), args: {}, protected: false, risk: "write", subject: pick(["npm run migrate", "src/api/billing.ts", "rm -rf dist", "git push origin main"]) } } as never] : [],
    waitingOnHost: 0,
    questions: status === "question" ? [{ id: `${room.id}-q`, asked_at: when, asked_of: "", items: [{ header: "Choice", multi_select: false, question: pick(["Keep the old endpoint for a release, or remove it now?", "Which region should the bucket live in?", "Should I split this PR into two?"]), options: [{ label: "Yes", description: "" }, { label: "No", description: "" }] }] } as never] : [],
    joins: status === "join" ? [{ id: `${room.id}-j`, client: "c", name: pick(NAMES), requested_at: when }] : [],
    isHost: mine,
    lastActivity: new Date(when).getTime(),
    context: rand(),
    lastPrompt: status === "idle" ? "Make the tests pass" : null,
    run: status === "running" || status === "approval" || status === "question" ? { id: `${room.id}-run`, mine: mine } : null,
  };
}

export const DEMO_BUSY_ORGANIZATIONS: Polled<OrganizationView[]> = { data: ORGS.map((item) => org(item.id, item.name, item.color)), error: null, refresh: () => {} };
const polled = new Map<string | null, Polled<Organized>>();
/** The same object for the same organization, so it reads as unchanged between renders. */
export function demoOrganization(id: string | null): Polled<Organized> {
  if (!polled.has(id)) polled.set(id, { data: id === null ? null : (busyDemo().organized[id] ?? null), error: null, refresh: () => {} });
  return polled.get(id)!;
}
export const demoCards = (): Card[] => busyDemo().cards;
export const demoJoined = (): ReadonlySet<string> => busyDemo().joined;
export const demoHomes = (): [string, string[]][] => Object.entries(busyDemo().organized).map(([id, found]) => [id, Object.values(found.rooms).flat().map((room) => room.id)]);
