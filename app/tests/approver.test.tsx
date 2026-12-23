// What an approver the host named sees and may answer, and what the host sees while it has offered its seat.
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test, vi } from "vitest";
import type { SessionState } from "@plural/client";
import { Requests, waitingRequests } from "../src/components/chat/Requests.tsx";
import { HandoverBanner } from "../src/components/chat/HandoverBanner.tsx";

vi.mock("~/platform", () => ({ daemon: vi.fn(), shell: vi.fn() }));
vi.mock("~/i18n", () => ({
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
