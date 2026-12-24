// What opening a shared room does, and that a room remembers the channel its pass comes from.
import { beforeEach, expect, test, vi } from "vitest";

const room = (change: Record<string, unknown> = {}) => ({ id: "r_1", channel_id: "ch_1", owner_account_id: "a_them", host_machine: "m_1", title: null, repo: null, status: "idle" as const, url: "wss://relay.plrl.host/r_1", created_at: "", updated_at: "", ...change });
const hosted = { room: "r_1", folder: "/work/app", hostLink: "", guestLink: "", relayLink: null, note: null, external: false };
const saved = { room: "r_1", title: "t", workspace: "/work/app", host_name: null, created_at: "", updated_at: "", prompts: 1, people: 1 };

beforeEach(() => {
  const data = new Map<string, string>();
  vi.stubGlobal("localStorage", { getItem: (key: string) => data.get(key) ?? null, setItem: (key: string, value: string) => void data.set(key, value), removeItem: (key: string) => void data.delete(key) });
  vi.stubGlobal("navigator", { language: "en" });
  vi.stubGlobal("document", { documentElement: {}, hidden: false });
});

test("a room served here is opened, someone's reachable room is joined, the rest are away", async () => {
  const { wayIn } = await import("../src/state/hub.ts");
  expect(wayIn(room(), "a_me", [hosted], [])).toEqual({ kind: "here", folder: "/work/app" });
  expect(wayIn(room(), "a_me", [], [])).toMatchObject({ kind: "join", link: { room: "r_1", url: "wss://relay.plrl.host/r_1", token: null } });
  expect(wayIn(room({ status: "offline", owner_account_id: "a_me" }), "a_me", [], [saved])).toEqual({ kind: "resume", folder: "/work/app" });
  // One's own room kept here whose host quit while the hub still lists it as up: continued here, not joined.
  expect(wayIn(room({ status: "idle", owner_account_id: "a_me" }), "a_me", [], [saved])).toEqual({ kind: "resume", folder: "/work/app" });
  // Offline and not one's own, no address, or an address of another room: nothing to open.
  expect(wayIn(room({ status: "offline" }), "a_me", [], [saved])).toEqual({ kind: "away" });
  expect(wayIn(room({ url: null }), "a_me", [], [])).toEqual({ kind: "away" });
  expect(wayIn(room({ url: "wss://relay.plrl.host/r_2" }), "a_me", [], [])).toEqual({ kind: "away" });
  expect(wayIn(room({ url: "https://relay.example/r_1" }), "a_me", [], [])).toEqual({ kind: "away" });
});

test("the key a room's host proved is not replaced by the hub, only by a link from the host", async () => {
  const { wayIn } = await import("../src/state/hub.ts");
  const { addJoined, connectLink, joined, trustHost } = await import("../src/state/joined.ts");
  const { rememberRoom } = await import("../src/lib/saved.ts");
  const [hubs, proven, swapped, given] = ["a", "b", "c", "d"].map((letter) => letter.repeat(43));
  const fromHub = (host_key?: string) => {
    const found = wayIn(room({ host_key }), "a_me", [], []);
    if (found.kind !== "join") throw new Error("not joined");
    return connectLink(addJoined(found.link, "Alia", "ch_1"));
  };
  expect(fromHub().key).toBeNull();
  expect(fromHub(hubs).key).toBe(hubs);

  // After a handover the client was led to another key, and remembers that one.
  rememberRoom({ room: "r_1", url: "wss://relay.plrl.host/r_1", key: proven! }, "t1", "Alia");
  expect(fromHub(swapped)).toMatchObject({ key: proven, token: "t1" });
  expect(fromHub()).toMatchObject({ key: proven });

  // Another key the person vouched for: the pass signed with the old one is not sent to it.
  trustHost("r_1", swapped!);
  expect(connectLink(joined()[0]!)).toMatchObject({ key: swapped, token: null });

  const invite = { url: "wss://relay.plrl.host/r_1", room: "r_1", invite: "i", token: null, join: null, key: given! };
  expect(connectLink(addJoined(invite, "Alia"))).toMatchObject({ key: given });
  expect(fromHub(swapped)).toMatchObject({ key: given });
});

test("a room keeps its channel when it is opened again", async () => {
  const { addJoined, joined } = await import("../src/state/joined.ts");
  const link = { url: "wss://relay.plrl.host/r_1", room: "r_1", invite: null, token: null, join: null, key: null };
  addJoined(link, "Mem", "ch_1");
  addJoined(link, "Mem");
  expect(joined().map((item) => [item.room, item.channel])).toEqual([["r_1", "ch_1"]]);
  addJoined({ ...link, invite: "pasted" }, "Mem");
  expect(joined()[0]?.channel).toBeUndefined();
});

test("what a person may do about a member follows their role", async () => {
  const { memberActions } = await import("../src/state/hub.ts");
  const member = (account_id: string, role: "owner" | "admin" | "member", billing_role: "guest" | "contributor" = "guest") => ({ account_id, role, billing_role }) as Parameters<typeof memberActions>[0];
  const owner = member("a_owner", "owner", "contributor");
  const admin = member("a_admin", "admin");
  const plain = member("a_plain", "member");
  expect(memberActions(owner, owner)).toEqual(["unshare"]);
  expect(memberActions(owner, admin)).toEqual(["share", "member", "owner", "remove"]);
  expect(memberActions(owner, plain)).toEqual(["share", "admin", "owner", "remove"]);
  expect(memberActions(admin, admin)).toEqual(["share", "leave"]);
  expect(memberActions(admin, plain)).toEqual(["share", "remove"]);
  expect(memberActions(admin, member("a_sharer", "member", "contributor"))).toEqual(["unshare", "remove"]);
  expect(memberActions(admin, owner)).toEqual([]);
  expect(memberActions(admin, member("a_other", "admin"))).toEqual([]);
  expect(memberActions(plain, admin)).toEqual([]);
  expect(memberActions(plain, plain)).toEqual(["leave"]);
});

test("owners and admins decide whose agents write channel notes, as they decide sharing", async () => {
  const { agentWriteAction } = await import("../src/state/hub.ts");
  const member = (account_id: string, role: "owner" | "admin" | "member", agent_writes_context = false) => ({ account_id, role, agent_writes_context }) as Parameters<typeof agentWriteAction>[0];
  const owner = member("a_owner", "owner");
  const admin = member("a_admin", "admin");
  expect(agentWriteAction(owner, member("a_plain", "member"))).toBe("agent_writes");
  expect(agentWriteAction(owner, member("a_plain", "member", true))).toBe("agent_proposes");
  expect(agentWriteAction(admin, member("a_plain", "member"))).toBe("agent_writes");
  expect(agentWriteAction(admin, admin)).toBe("agent_writes");
  expect(agentWriteAction(admin, member("a_other", "admin"))).toBeNull();
  expect(agentWriteAction(member("a_plain", "member"), member("a_plain", "member"))).toBeNull();
});

test("a plan that counts who shares runs out of places; one that does not never does", async () => {
  const { sharingFull } = await import("../src/state/hub.ts");
  type Args = Parameters<typeof sharingFull>;
  const organization = (contributor_limit: number | null) => ({ entitlements: { contributor_limit } }) as Args[0];
  const members = [{ billing_role: "contributor" }, { billing_role: "guest" }, { billing_role: "contributor" }] as Args[1];
  expect(sharingFull(organization(3), members)).toBe(false);
  expect(sharingFull(organization(2), members)).toBe(true);
  expect(sharingFull(organization(null), members)).toBe(false);
});

test("a plan the hub did not answer for keeps what it last said and leaves the others as they are", async () => {
  const { knownBillings, loadBillings } = await import("../src/state/hub.ts");
  const refused = (status: number) => () => Promise.reject(Object.assign(new Error(String(status)), { status }));
  const answers: Record<string, () => Promise<unknown>> = { or_paid: () => Promise.resolve("paid"), or_old_hub: refused(404), or_not_mine: refused(403), or_silent: refused(502) };
  const found = { billing: (id: string) => answers[id]!() } as Parameters<typeof loadBillings>[0];
  const all = Object.keys(answers);
  await expect(loadBillings(found, all)).rejects.toThrow("502");
  expect(knownBillings(all)).toEqual(["paid", null, null, undefined]);
  answers.or_paid = refused(0);
  answers.or_silent = () => Promise.resolve("free");
  await expect(loadBillings(found, all)).rejects.toThrow("0");
  expect(knownBillings(all)).toEqual(["paid", null, null, "free"]);
});

test("what was sent is hidden for a poll when the hub fails, and for good only where the hub has no list", async () => {
  const { sentList } = await import("../src/state/hub.ts");
  const failing = { sentInbox: () => Promise.reject(new Error("502")) };
  const listing = { sentInbox: () => Promise.resolve([]) };
  const without = { sentInbox: vi.fn(() => Promise.resolve(null)) };
  expect(await sentList(failing, "a_me")).toBeNull();
  expect(await sentList(listing, "a_me")).toEqual([]);
  expect(await sentList(without, "a_old")).toBeNull();
  expect(await sentList(without, "a_old")).toBeNull();
  expect(without.sentInbox).toHaveBeenCalledTimes(1);
  // Another account may be on a hub that has it.
  expect(await sentList(listing, "a_new")).toEqual([]);
});

test("a hub without tasks offers none and is not asked again, and a failure is not taken for an answered offer", async () => {
  const { tasksOf } = await import("../src/state/hub.ts");
  const without = { taskInbox: vi.fn(() => Promise.resolve(null)) };
  const none = { offered: [], reviews: [], news: [] };
  expect(await tasksOf(without, "a_none")).toEqual(none);
  expect(await tasksOf(without, "a_none")).toEqual(none);
  expect(without.taskInbox).toHaveBeenCalledTimes(1);
  await expect(tasksOf({ taskInbox: () => Promise.reject(new Error("502")) }, "a_some")).rejects.toThrow("502");
});

test("the hub is back when all that had no answer has one, not when something else gets through", async () => {
  const { hubAnswers } = await import("../src/state/hub.ts");
  const { report, snapshot } = await import("../src/state/problems.ts");
  const told = () => snapshot().some((problem) => problem.key === "hub");
  hubAnswers("inbox:me", false);
  report("Plural Hub cannot be reached.", { key: "hub", sticky: true });
  hubAnswers("organization:o1", true);
  expect(told()).toBe(true);
  hubAnswers("inbox:me", true);
  expect(told()).toBe(false);
});
