// What an approver the host named sees and may answer, and what the host sees while it has offered its seat.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { SessionState } from "@plural/client";
import { Requests, waitingRequests } from "../src/components/chat/Requests.tsx";
import { shownCommands } from "../src/session/useRequestKeys.ts";
import { HandoverBanner } from "../src/components/chat/HandoverBanner.tsx";

vi.mock("~/platform", () => ({ daemon: vi.fn(), shell: vi.fn() }));
vi.mock("~/i18n", () => ({
  lang: () => "en",
  t: (text: string, values: Record<string, string> = {}) => text.replace(/\{(\w+)\}/g, (_, key: string) => values[key] ?? ""),
  // English with its marked-up parts in place, as the real one gives for a sentence with a bold name.
  tx: (text: string, values: Record<string, unknown>) => text.split(/(\{\w+\})/g).map((part) => (/^\{\w+\}$/.test(part) ? values[part.slice(1, -1)] : part)),
}));

const approval = (id: string, initiator: string, folder = false) => ({
  id,
  call: { name: "bash", subject: "npm test", args: {}, risk: "exec" },
  folder: folder ? { folder: "/etc", write: false, broad: false } : null,
  suggested_patterns: ["npm test*"], warnings: [],
  timeout_at: new Date(Date.now() + 60_000).toISOString(),
  provenance: { initiator_id: initiator, initiator_role: "participant" },
});

const state = {
  participants: { p_me: { id: "p_me", name: "Me", role: "participant" }, p_bob: { id: "p_bob", name: "Bob", role: "participant" } },
  approvers: ["p_me"],
  approvals: { a1: approval("a1", "p_bob"), a2: approval("a2", "p_me"), a3: approval("a3", "p_bob", true) },
  questions: {},
  join_requests: {},
  access_requests: {},
  briefing_requests: {},
  proposals: {},
} as unknown as SessionState;

const render = (over: { isHost?: boolean; approver?: boolean }) =>
  renderToStaticMarkup(<Requests state={state} requests={waitingRequests(state, over.isHost ?? false, over.approver ?? false, "p_me")} approver={over.approver ?? false} meId="p_me" asks={[]} send={() => undefined} answer={() => undefined} />);

test("an approver may allow once or refuse somebody else's call, and nothing that lasts", () => {
  const html = render({ approver: true });
  expect(html).toContain("Allow once");
  expect(html).toContain("Reject");
  expect(html).not.toContain("For the session");
  expect(html).not.toContain("Block");
  expect(html).toContain("you approve for the host");
});

test("an approver is not asked about their own prompt or about a folder outside the session", () => {
  const html = render({ approver: true });
  expect(html.match(/The agent wants to run/g)).toHaveLength(1);
  expect(html).not.toContain("outside the session");
});

test("a guest nobody named sees no calls to answer, and the host sees them one at a time", () => {
  expect(render({})).not.toContain("The agent wants to run");
  const host = render({ isHost: true });
  expect(host.match(/The agent wants to run/g)).toHaveLength(1);
  // The rest wait behind it, counted: two calls and the other request in this state.
  expect(host).toContain("1 of 3");
});

test("the host sees who it waits for, and may take the offer back until they say yes", () => {
  const waiting = renderToStaticMarkup(<HandoverBanner offer={{ participant_id: "p_bob", name: "Bob", accepted: false }} send={() => undefined} />);
  expect(waiting).toContain("Waiting for Bob to take the host over");
  expect(waiting).toContain("Cancel the offer");
  const moving = renderToStaticMarkup(<HandoverBanner offer={{ participant_id: "p_bob", name: "Bob", accepted: true }} send={() => undefined} />);
  expect(moving).toContain("Bob is taking the host over");
  expect(moving).not.toContain("Cancel the offer");
});

const page = (id: string, url: string, over: object = {}) => ({
  ...approval(id, "p_bob"),
  call: { name: "web_fetch", subject: url, args: { url }, risk: "read" },
  suggested_patterns: [`${new URL(url).origin}/*`],
  ...over,
});
const reading = (...pages: ReturnType<typeof page>[]) => ({ ...state, approvals: Object.fromEntries(pages.map((one) => [one.id, one])) }) as unknown as SessionState;
const three = reading(page("w1", "https://a.dev/1"), page("w2", "https://a.dev/2"), page("w3", "https://b.dev/1"));
const show = (room: SessionState, approver: boolean) =>
  renderToStaticMarkup(<Requests state={room} requests={waitingRequests(room, !approver, approver, "p_me")} approver={approver} meId="p_me" asks={[]} send={() => undefined} answer={() => undefined} />);

test("web pages asked for at once stand on one card, and only the host answers for the sites", () => {
  const host = show(three, false);
  for (const text of ["https://a.dev/1", "https://a.dev/2", "https://b.dev/1", "open 3 web pages", "Allow all", "Reject all", "These sites for the session"]) expect(host).toContain(text);
  expect(host).not.toContain("1 of");
  const approver = show(three, true);
  expect(approver).toContain("Allow all");
  expect(approver).not.toContain("for the session");
});

test("one key answers every page on the card, and a site is remembered once", () => {
  const requests = waitingRequests(three, true, false, "p_host");
  const answers = (key: string, approver = false) => shownCommands(requests, key, approver).map((command) => (command.type === "approval.respond" ? `${command.approval_id} ${command.decision}` : command.type));
  expect(answers("y")).toEqual(["w1 once", "w2 once", "w3 once"]);
  expect(answers("n", true)).toEqual(["w1 reject", "w2 reject", "w3 reject"]);
  expect(answers("a")).toEqual(["w1 always", "w3 always"]);
  expect(answers("a", true)).toEqual([]);
  expect(answers("b")).toEqual([]);
});

test("one page, and a page a plugin warns about, are asked by themselves", () => {
  const one = show(reading(page("w1", "https://a.dev/1")), false);
  expect(one).toContain("This site for the session");
  expect(one).toContain("The agent wants to open a web page");
  expect(one).not.toContain("web_fetch");
  expect(one).not.toContain("&quot;url&quot;");
  const warned = show(reading(page("w1", "https://a.dev/1", { warnings: ["guard plugin: careful"] }), page("w2", "https://a.dev/2")), false);
  expect(warned).toContain("guard plugin: careful");
  expect(warned).not.toContain("Allow all");
});
